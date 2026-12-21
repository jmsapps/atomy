import {
  AtomyError,
  originApproved,
  profileForTarget,
  type EventSource,
  type TargetProfile,
  type TargetState,
} from "@atomy/core";
import { chromium, type Browser, type BrowserContext, type Frame, type Page } from "playwright";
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
  /** When supplied, every opened context carries the recording instrumentation. */
  readonly recorder?: RecorderSession;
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
  readonly #headless: boolean;
  readonly #navigationTimeoutMs: number;
  readonly #recorder: RecorderSession | undefined;
  readonly #listeners = new Set<(snapshot: TargetSnapshot) => void>();

  constructor(options: TargetControllerOptions = {}) {
    this.#headless = options.headless ?? false;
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

  get page(): Page | null {
    return this.#page;
  }

  #publish(state: TargetState, detail?: string): void {
    this.#state = state;
    this.#detail = detail;
    const snapshot = this.snapshot();
    for (const listener of this.#listeners) listener(snapshot);
  }

  /** Opens, or relaunches, the target window on an already validated absolute URL. */
  async openTarget(url: string): Promise<void> {
    const profile = profileForTarget(url);
    this.#profile = profile;
    this.#publish("opening");

    try {
      await this.#closeWindow();
      if (!this.#browser?.isConnected()) {
        this.#browser = await chromium.launch(
          this.#headless ? { headless: true } : { headless: false, channel: "chrome" },
        );
      }
      // A fresh isolated context every time: no editor token, storage or profile
      // is ever shared with the application under test (OPS-01).
      this.#context = await this.#browser.newContext();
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
      await this.#closeWindow();
      const message = cause instanceof Error ? cause.message.split("\n")[0] ?? "" : String(cause);
      this.#publish("failed", `Could not open ${url}. ${message}`);
      throw new AtomyError("environment", `Could not open ${url}`, "open-target");
    }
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

    const startUrl = this.#profile?.startUrl;
    const start = startUrl === undefined ? null : new URL(startUrl);
    const startPath = start === null ? "/" : start.pathname + start.search + start.hash;
    recorder.configure(approvedOrigins, startPath.startsWith("//") ? startUrl! : startPath);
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
    const recorder = this.#recorder;
    if (recorder === undefined) return;
    page.on("framenavigated", (frame) => {
      if (frame !== page.mainFrame()) return;
      const url = frame.url();
      recorder.noteNavigation(url, url);
      void recorder
        .checkOrigin(page, url)
        .then(() => recorder.reattach(page))
        .then(() => recorder.mountChrome(page));
    });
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

  async dispose(): Promise<void> {
    await this.#closeWindow();
    const browser = this.#browser;
    this.#browser = null;
    if (browser !== null) await browser.close().catch(() => undefined);
    this.#state = "closed";
    this.#profile = null;
  }
}
