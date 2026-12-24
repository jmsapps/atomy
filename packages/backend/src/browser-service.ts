import {
  DEFAULT_BROWSER_SETTINGS,
  channelExecutables,
  detectInstallations,
  renderingProfile,
  resolveLaunch,
  browserLabel,
  viewportProblem,
  type BrowserChannel,
  type BrowserInstallation,
  type BrowserSettings,
  type BrowserUse,
  type LaunchPlan,
  type LaunchResolution,
  type Platform,
} from "@atomy/core";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Browser, type BrowserContext } from "playwright";

export interface BrowserServiceOptions {
  readonly platform?: Platform;
  readonly settings?: Partial<BrowserSettings>;
  readonly exists?: (path: string) => boolean;
  readonly bundledPath?: () => string | null;
  readonly launcher?: (plan: LaunchPlan) => Promise<Browser>;
}

export class BrowserUnavailableError extends Error {
  readonly remedy: string;

  constructor(reason: string, remedy: string) {
    super(`${reason} ${remedy}`);
    this.name = "BrowserUnavailableError";
    this.remedy = remedy;
  }
}

export interface RecordingWindow {
  readonly context: BrowserContext;
  readonly plan: LaunchPlan;
  close(): Promise<void>;
}

function currentPlatform(): Platform {
  return process.platform === "win32" ? "win32" : process.platform === "darwin" ? "darwin" : "linux";
}

function bundledChromium(): string | null {
  try {
    const path = chromium.executablePath();
    return path === "" ? null : path;
  } catch {
    return null;
  }
}

export function browserEnvironment(source: NodeJS.ProcessEnv = process.env): Record<string, string> {
  return Object.fromEntries(
    Object.entries(source).filter(
      (entry): entry is [string, string] => entry[1] !== undefined && entry[0] !== "DYLD_LIBRARY_PATH",
    ),
  );
}

export class BrowserService {
  readonly #platform: Platform;
  readonly #exists: (path: string) => boolean;
  readonly #bundledPath: () => string | null;
  readonly #launcher: (plan: LaunchPlan) => Promise<Browser>;
  #settings: BrowserSettings;
  #installations: readonly BrowserInstallation[];
  #builds = new Map<BrowserChannel, string>();

  constructor(options: BrowserServiceOptions = {}) {
    this.#platform = options.platform ?? currentPlatform();
    this.#exists = options.exists ?? existsSync;
    this.#bundledPath = options.bundledPath ?? bundledChromium;
    this.#launcher =
      options.launcher ??
      ((plan) =>
        chromium.launch({
          headless: plan.headless,
          env: browserEnvironment(),
          ...(plan.channelArg === null ? {} : { channel: plan.channelArg }),
        }));
    this.#settings = { ...DEFAULT_BROWSER_SETTINGS, ...options.settings };
    this.#installations = this.refresh();
  }

  get platform(): Platform {
    return this.#platform;
  }

  refresh(): readonly BrowserInstallation[] {
    const bundled = this.#bundledPath();
    this.#installations = detectInstallations({
      platform: this.#platform,
      bundledPath: bundled,
      bundledBuild: this.#builds.get("chromium") ?? null,
      locate: (channel) =>
        channelExecutables(this.#platform, channel).find((path) => this.#exists(path)) ?? null,
    }).map((entry) => ({ ...entry, build: this.#builds.get(entry.channel) ?? entry.build }));
    return this.#installations;
  }

  get installations(): readonly BrowserInstallation[] {
    return this.#installations;
  }

  get settings(): BrowserSettings {
    return this.#settings;
  }

  /** RUN-01: an active batch keeps its chosen browser even if the editor changes it. */
  snapshot(): BrowserService {
    return new BrowserService({
      platform: this.#platform, settings: structuredClone(this.#settings), exists: this.#exists,
      bundledPath: this.#bundledPath, launcher: this.#launcher,
    });
  }

  select(next: Partial<BrowserSettings>): { ok: true } | { ok: false; error: string } {
    const wanted: BrowserSettings = { ...this.#settings, ...next };
    const problem = viewportProblem(wanted.viewport);
    if (problem !== null) return { ok: false, error: problem };

    if (next.channel !== undefined && next.channel !== this.#settings.channel) {
      const installation = this.#installations.find((entry) => entry.channel === next.channel);
      if (installation === undefined || !installation.available) {
        const resolution = resolveLaunch(wanted, this.#installations, "recording");
        return {
          ok: false,
          error: resolution.ok ? "That browser is not available." : `${resolution.reason} ${resolution.remedy}`,
        };
      }
    }

    this.#settings = wanted;
    return { ok: true };
  }

  resolve(use: BrowserUse): LaunchResolution {
    return resolveLaunch(this.#settings, this.#installations, use);
  }

  async launch(use: BrowserUse): Promise<{ browser: Browser; plan: LaunchPlan }> {
    const resolution = this.resolve(use);
    if (!resolution.ok) throw new BrowserUnavailableError(resolution.reason, resolution.remedy);

    const browser = await this.#launcher(resolution.plan).catch((cause: unknown) =>
      this.#explainLaunch(cause, resolution.plan),
    );
    this.#recordBuild(resolution.plan, browser);
    return { browser, plan: resolution.plan };
  }

  async openWindow(): Promise<RecordingWindow> {
    const resolution = this.resolve("recording");
    if (!resolution.ok) throw new BrowserUnavailableError(resolution.reason, resolution.remedy);
    const { plan } = resolution;
    const profile = await mkdtemp(join(tmpdir(), "atomy-window-"));
    const discard = (): Promise<void> => rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });

    try {
      const context = await chromium.launchPersistentContext(profile, {
        headless: plan.headless,
        channel: plan.channelArg ?? "chromium",
        env: browserEnvironment(),
        viewport: plan.viewport,
        ignoreDefaultArgs: ["--disable-extensions"],
        args: ["--enable-unsafe-extension-debugging"],
      });
      const browser = context.browser();
      if (browser !== null) this.#recordBuild(plan, browser);
      return {
        context,
        plan,
        async close() {
          await context.close().catch(() => undefined);
          await discard().catch(() => undefined);
        },
      };
    } catch (cause) {
      await discard().catch(() => undefined);
      return this.#explainLaunch(cause, plan);
    }
  }

  #explainLaunch(cause: unknown, plan: LaunchPlan): never {
    if (!(cause instanceof Error) || !cause.message.includes("Executable doesn't exist")) throw cause;
    throw new BrowserUnavailableError(
      `${browserLabel(plan.channel)} is not available on this machine.`,
      "Run `npx playwright install chromium`, or choose an installed browser under Browser.",
    );
  }

  #recordBuild(plan: LaunchPlan, browser: Browser): void {
    this.#builds.set(plan.channel, browser.version());
    this.refresh();
  }

  profileFor(plan: LaunchPlan): string {
    return renderingProfile(plan, {
      platform: this.#platform,
      build: this.#builds.get(plan.channel) ?? null,
    });
  }
}
