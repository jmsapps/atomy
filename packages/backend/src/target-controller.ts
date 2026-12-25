import {
  AtomyError,
  originApproved,
  profileForTarget,
  type TargetProfile,
  type TargetState,
} from "@atomy/core";
import { type Page } from "playwright";
import { BrowserService, type RecordingWindow } from "./browser-service.js";
import { PageBridge } from "./page-bridge.js";
import { RecorderDesk } from "./recorder-desk.js";
import { RecorderHost, resolveRecorderExtension } from "./recorder-host.js";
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
  readonly recorderExtension?: string;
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
  #window: RecordingWindow | null = null;
  #host: RecorderHost | null = null;
  #page: Page | null = null;
  #profile: TargetProfile | null = null;
  #state: TargetState = "closed";
  #detail: string | undefined;
  readonly #browsers: BrowserService;
  readonly #navigationTimeoutMs: number;
  #editorOrigin: string | null = null;
  readonly #recorder: RecorderSession | undefined;
  readonly #recorderExtension: string;
  readonly desk: RecorderDesk | null;
  readonly #listeners = new Set<(snapshot: TargetSnapshot) => void>();

  constructor(options: TargetControllerOptions = {}) {
    this.#browsers =
      options.browsers ??
      new BrowserService({ settings: { authoring: options.headless === true ? "headless" : "headed" } });
    this.#navigationTimeoutMs = options.navigationTimeoutMs ?? 15_000;
    this.#recorder = options.recorder;
    this.#recorderExtension = options.recorderExtension ?? resolveRecorderExtension();
    this.desk = options.recorder === undefined ? null : new RecorderDesk(options.recorder, () => this.#page);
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
      const opened = await this.#browsers.openWindow();
      this.#window = opened;
      const page = opened.context.pages()[0] ?? (await opened.context.newPage());
      this.#page = page;
      const unavailable = await this.#installRecorder(opened, page, profile.approvedOrigins);
      this.#watchNavigation(page);
      page.once("close", () => {
        if (this.#page !== page || this.#state !== "open") return;
        void this.#windowClosed();
      });
      await this.#page.goto(url, { timeout: this.#navigationTimeoutMs, waitUntil: "domcontentloaded" });
      await this.desk?.pageChanged(page);
      if (page.isClosed()) return await this.#windowClosed();
      this.#publish("open", unavailable);
    } catch (cause) {
      await this.desk?.leave();
      await this.#closeWindow();
      const problem = `Could not open ${url}. ${openingProblem(cause)}`;
      this.#publish("failed", problem);
      throw new AtomyError("environment", problem, "open-target");
    }
  }

  async #windowClosed(): Promise<void> {
    if (this.#recorder?.edit === null) await this.desk?.leave();
    await this.#closeWindow();
    this.#publish("closed", "The target window was closed.");
  }

  async closeTarget(): Promise<void> {
    await this.#closeWindow();
    this.#publish("closed");
  }

  async #installRecorder(
    opened: RecordingWindow,
    page: Page,
    approvedOrigins: readonly string[],
  ): Promise<string | undefined> {
    const recorder = this.#recorder;
    const desk = this.desk;
    if (recorder === undefined || desk === null) return undefined;

    // NAV-01: the case owns where it starts, so the seeded opening navigation is
    // the absolute page recording began on, not a path resolved against a profile.
    recorder.configure(approvedOrigins, this.#profile?.startUrl ?? "/");
    await PageBridge.attach(page, recorder.sessionId, {
      onEvent: (payload, source) => recorder.handleRawEvent(payload, source),
      onControl: (control) => desk.receiveFromPage(control),
      onDocument: () => void desk.pageChanged(page).then(() => recorder.reattach(page)),
      isCurrent: (candidate) => candidate === this.#page,
    });
    try {
      this.#host = await RecorderHost.start(opened.context, this.#recorderExtension, {
        onControl: (surface, control) => desk.receive(surface, control),
        onPanelClosed: () => desk.panelClosed(),
      });
      desk.attach(this.#host);
      return undefined;
    } catch (cause) {
      const reason = cause instanceof Error ? (cause.message.split("\n")[0] ?? "") : String(cause);
      return `Recording controls could not start. ${reason} Choose Open browser to try again.`;
    }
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
        .then(() => this.desk?.pageChanged(page))
        .then(() => recorder.reattach(page));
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
    const opened = this.#window;
    const host = this.#host;
    this.#window = null;
    this.#host = null;
    this.#page = null;
    this.desk?.detach();
    await host?.dispose();
    await opened?.close();
  }

  async dispose(): Promise<void> {
    await this.#closeWindow();
    this.#state = "closed";
    this.#profile = null;
  }
}
