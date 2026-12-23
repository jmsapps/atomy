import {
  AtomyError,
  originApproved,
  profileForTarget,
  type EventSource,
  type LaunchPlan,
  type TargetProfile,
  type TargetState,
} from "@atomy/core";
import { type Browser, type BrowserContext, type Frame, type Page } from "playwright";
import { BrowserService } from "./browser-service.js";
import { instrumentationSource } from "./instrumentation.js";
import type { RecorderSession } from "./recorder-session.js";

export interface TargetSnapshot {
  readonly state: TargetState;
  readonly url: string | null;
  readonly environmentLabel: string | null;
  readonly detail?: string;
}

export interface TargetControllerOptions {
  /** Headless is only for automated verification; QA always sees a real window. */
  readonly headless?: boolean;
  readonly navigationTimeoutMs?: number;
  readonly browsers?: BrowserService;
  /** When supplied, every opened context carries the recording instrumentation. */
  readonly recorder?: RecorderSession;
}

function openingProblem(cause: unknown): string {
  const message = cause instanceof Error ? cause.message.split("\n")[0] ?? "" : String(cause);
  return message.includes("net::ERR_CONNECTION_REFUSED")
    ? "The connection was refused. Check the address, and start the application if it is not running. Then choose Open browser again."
    : message;
}

/**
 * Owns the separate target window (GUI-03). It opens a page and nothing more:
 * opening a destination never starts recording (GUI-02).
 */
export class TargetController {
  #browser: Browser | null = null;
  #context: BrowserContext | null = null;
  #page: Page | null = null;
  #profile: TargetProfile | null = null;
  #state: TargetState = "closed";
  #detail: string | undefined;
  readonly #browsers: BrowserService;
  #launched: LaunchPlan | null = null;
  readonly #navigationTimeoutMs: number;
  #editorOrigin: string | null = null;
  readonly #recorder: RecorderSession | undefined;
  readonly #listeners = new Set<(snapshot: TargetSnapshot) => void>();

  constructor(options: TargetControllerOptions = {}) {
    this.#browsers =
      options.browsers ??
      new BrowserService({ settings: { authoring: options.headless === true ? "headless" : "headed" } });
    this.#navigationTimeoutMs = options.navigationTimeoutMs ?? 15_000;
    this.#recorder = options.recorder;
  }

  onChange(listener: (snapshot: TargetSnapshot) => void): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  snapshot(): TargetSnapshot {
    const base = {
      state: this.#state,
      url: this.#profile?.startUrl ?? null,
      environmentLabel: this.#profile?.environmentLabel ?? null,
    };
    return this.#detail === undefined ? base : { ...base, detail: this.#detail };
  }

  get profile(): TargetProfile | null {
    return this.#profile;
  }

  /** The editor's own origin is never a recording destination. */
  set editorOrigin(origin: string) {
    this.#editorOrigin = origin;
  }

  get page(): Page | null {
    return this.#page;
  }

  #publish(state: TargetState, detail?: string): void {
    this.#state = state;
    this.#detail = detail;
    const snapshot = this.snapshot();
    for (const listener of this.#listeners) listener(snapshot);
  }

  /**
   * NAV-01: Open browser with nothing chosen yet. The start page is Atomy's own,
   * so it approves no origin: the strip stays off it and nothing can be captured
   * there. Whatever the analyst navigates to next becomes the suggested start.
   */
  async openStartPage(url: string): Promise<void> {
    await this.#open(url, {
      startUrl: url,
      baseUrl: url,
      approvedOrigins: [],
      environmentLabel: "Start page",
    });
  }

  /** Opens, or relaunches, the target window on an already validated absolute URL. */
  async openTarget(url: string): Promise<void> {
    await this.#open(url, profileForTarget(url));
  }

  async #open(url: string, profile: TargetProfile): Promise<void> {
    this.#profile = profile;
    this.#publish("opening");

    try {
      await this.#closeWindow();
      const { browser, viewport } = await this.#selectedBrowser();
      // A fresh isolated context every time: no editor token, storage or profile
      // is ever shared with the application under test (OPS-01).
      this.#context = await browser.newContext({ viewport });
      await this.#installInstrumentation(this.#context, profile.approvedOrigins);
      this.#page = await this.#context.newPage();
      this.#watchNavigation(this.#page);
      this.#page.once("close", () => {
        if (this.#state === "open") this.#publish("closed", "The target window was closed.");
      });
      await this.#page.goto(url, { timeout: this.#navigationTimeoutMs, waitUntil: "domcontentloaded" });
      await this.#recorder?.mountChrome(this.#page);
      this.#publish("open");
    } catch (cause) {
      const interrupted = this.#recorder?.mode === "recording" || this.#recorder?.mode === "paused";
      if (interrupted) await this.#recorder?.finish(null);
      await this.#closeWindow();
      this.#publish("failed", `Could not open ${url}. ${openingProblem(cause)}`);
      throw new AtomyError("environment", `Could not open ${url}`, "open-target");
    }
  }

  async #selectedBrowser(): Promise<{ browser: Browser; viewport: LaunchPlan["viewport"] }> {
    const wanted = this.#browsers.resolve("recording");
    const reusable =
      this.#browser?.isConnected() === true &&
      wanted.ok &&
      wanted.plan.channel === this.#launched?.channel &&
      wanted.plan.headless === this.#launched.headless;
    if (this.#browser !== null && reusable) return { browser: this.#browser, viewport: wanted.plan.viewport };

    await this.#closeBrowser();
    const { browser, plan } = await this.#browsers.launch("recording");
    this.#browser = browser;
    this.#launched = plan;
    return { browser, viewport: plan.viewport };
  }

  async closeTarget(): Promise<void> {
    await this.#closeWindow();
    this.#publish("closed");
  }

  async #installInstrumentation(
    context: BrowserContext,
    approvedOrigins: readonly string[],
  ): Promise<void> {
    const recorder = this.#recorder;
    if (recorder === undefined) return;

    // NAV-01: the case owns where it starts, so the seeded opening navigation is
    // the absolute page recording began on, not a path resolved against a profile.
    recorder.configure(approvedOrigins, this.#profile?.startUrl ?? "/");
    // GUI-04: one init script, installed once per context, guarded inside the page.
    await context.addInitScript(instrumentationSource(recorder.sessionId));
    // GUI-07 / CRED-02: the page reaches the controller through these two bindings
    // and nothing else. What the delivery is allowed to mean is decided from what
    // Playwright reports about the frame it came from, never from the payload.
    await context.exposeBinding("__atomyEmit", (source, payload: unknown) => {
      recorder.handleRawEvent(payload, this.#observed(source));
    });
    await context.exposeBinding("__atomyCommand", async (source, payload: unknown) => {
      const page = this.#page;
      if (page === null) return false;
      return recorder.handleStripCommand(payload, this.#observed(source), page);
    });
  }

  #observed(source: { page: Page; frame: Frame }): EventSource {
    return {
      frameUrl: source.frame.url(),
      mainFrame: source.frame === source.page.mainFrame(),
      current: source.page === this.#page && !source.page.isClosed(),
    };
  }

  #watchNavigation(page: Page): void {
    page.on("framenavigated", (frame) => {
      if (frame !== page.mainFrame()) return;
      const url = frame.url();
      const recorder = this.#recorder;
      if (recorder === undefined || recorder.mode === "idle" || recorder.mode === "stopped") {
        this.#adopt(url);
      }
      if (recorder === undefined) return;
      recorder.noteNavigation(url, url);
      void recorder
        .checkOrigin(page, url)
        .then(() => recorder.reattach(page))
        .then(() => recorder.mountChrome(page));
    });
  }

  /**
   * NAV-01: exploring before recording is free, and every page it reaches becomes
   * the destination a recording would start from. Nothing is captured by moving:
   * this only changes what Record would suggest.
   */
  #adopt(url: string): void {
    const parsed = (() => {
      try {
        return new URL(url);
      } catch {
        return null;
      }
    })();
    if (parsed === null) return;
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return;
    if (parsed.origin === this.#editorOrigin) return;
    if (this.#profile?.startUrl === parsed.toString()) return;

    this.#profile = profileForTarget(parsed.toString());
    this.#recorder?.configure(this.#profile.approvedOrigins, this.#profile.startUrl);
    if (this.#state === "open") this.#publish("open");
  }

  /** Capture must pause outside the approved origins (GUI-02). */
  isApproved(url: string): boolean {
    return this.#profile !== null && originApproved(this.#profile, url);
  }

  async #closeWindow(): Promise<void> {
    const context = this.#context;
    this.#context = null;
    this.#page = null;
    if (context !== null) await context.close().catch(() => undefined);
  }

  async #closeBrowser(): Promise<void> {
    const browser = this.#browser;
    this.#browser = null;
    this.#launched = null;
    if (browser !== null) await browser.close().catch(() => undefined);
  }

  async dispose(): Promise<void> {
    await this.#closeWindow();
    await this.#closeBrowser();
    this.#state = "closed";
    this.#profile = null;
  }
}
