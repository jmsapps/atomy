import {
  admit,
  createAdmissionState,
  forgetDocument,
  newUuid,
  parseStripCommand,
  reduceEvents,
  type RecordedBoundary,
  type AdmissionState,
  type EventSource,
  instructionFor,
  isSensitive,
  CredentialRefused,
  type CredentialRole,
  type BlockBinding,
  type RecorderEvent,
  type RecordingKind,
  type SetupBoundary,
  type ReducedStep,
  type RejectionReason,
} from "@atomy/core";
import type { Frame, Page } from "playwright";
import { join } from "node:path";
import {
  defaultCheckpoint,
  type Landmark,
  type ScreenshotCheckpoint,
} from "@atomy/core";
import { captureViewport, CaptureSuppressed } from "./capture.js";
import { instrumentationSource } from "./instrumentation.js";
import type { CredentialPair } from "./step-execution.js";

export type RecorderMode = "idle" | "recording" | "paused" | "stopped";

export interface RecorderSnapshot {
  readonly sessionId: string;
  readonly mode: RecorderMode;
  readonly steps: readonly ReducedStep[];
  readonly acknowledged: number;
  readonly rejected: readonly RejectionReason[];
  /** GUI-06: set when events were produced while capture was paused. */
  readonly gapFlagged: boolean;
  readonly pauseReason: string | null;
  /**
   * REC-04 / PROJ-05: capture is suspended while a block or a position's setup runs
   * at the live page. The session is in a recording, but nothing is being captured.
   */
  readonly preparing: boolean;
}

/** FORM-02: the kinds of ordinary control the editor can offer to edit. */
export type FieldKind = "text" | "number" | "textarea" | "select" | "checkbox" | "radio" | "unsupported";

export interface FieldCandidate {
  readonly selector: string;
  readonly label: string;
  readonly inputType: string;
  readonly kind: FieldKind;
  readonly formName: string;
  readonly groupName: string;
  readonly disabled: boolean;
  readonly readOnly: boolean;
  readonly hidden: boolean;
  /** Only a visible, enabled, writable control of a supported kind can be edited. */
  readonly editable: boolean;
  readonly options: readonly string[];
  readonly checked: boolean;
  /** FORM-02: a password control is always bound to the session password. */
  readonly proposed: "qa.username" | "qa.password" | null;
}

/** FORM-04: one confirmed edit to an ordinary control. */
export interface FieldEdit {
  readonly selector: string;
  readonly kind: FieldKind;
  readonly value?: string;
  readonly checked?: boolean;
}

export interface FillMapping {
  readonly selector: string;
  readonly credential: "qa.username" | "qa.password";
}

/**
 * Owns recording state for one target session (GUI-06, REC-05).
 *
 * Credentials live here, in memory, and are applied only through Playwright on a
 * confirmed origin. They are never sent through the page binding (FORM-03).
 */
/**
 * CRED-01: what the page proposed — where the analyst asked for a saved value.
 * It carries no value and authorizes nothing; the prompt lives in the manager.
 */
export interface PendingCredential {
  readonly mode: "use" | "create";
  readonly selector: string;
  readonly site: string;
  readonly field: string;
  readonly role: CredentialRole;
  readonly inputType: string;
}

/**
 * REC-04 / MVP-14: the edit a recording belongs to. Checkpointing it keeps both
 * sides — the position and the operations it would replace — so an interrupted
 * replacement can be reviewed, dropped or prepared again.
 */
export interface RecordingEdit {
  readonly caseUuid: string;
  readonly boundary: SetupBoundary;
  readonly stepId: string | null;
  readonly replacing: readonly string[];
  readonly occurrence?: string;
}

/** REC-05: the confirmed shape of a recording, written at each boundary. */
export interface RecordingCheckpoint {
  readonly sessionId: string;
  readonly kind: RecordingKind;
  readonly startPath: string | null;
  readonly boundaries: readonly RecordedBoundary[];
  readonly steps: readonly ReducedStep[];
  readonly edit: RecordingEdit | null;
}

/** MVP-26: an insertion that stopped, named by its action and the page it is on. */
export interface InsertionFailure {
  readonly blockName: string;
  readonly operationNumber: number;
  readonly instruction: string;
  readonly reason: string;
  readonly url: string;
}

/** PROJ-05: one block the controller ran at the live page, bound as it ran. */
export interface RecordedInsertion {
  readonly binding: BlockBinding;
  readonly bindings: Readonly<Record<string, string>>;
  readonly occurrenceId: string;
  readonly wording?: string;
  /** NAV-01: this block opens its own absolute page, so it supplies the start. */
  readonly selfStarting: boolean;
}

/** REC-03: what Save Step shows for confirmation, before anything is recorded. */
export interface PendingStepReview {
  readonly number: number;
  readonly operations: readonly { kind: string; action?: string; instruction: string }[];
  /** REC-02: ordinary values captured by typing, each awaiting its own decision. */
  readonly values: readonly { sequence: number; field: string; value: string }[];
  readonly checkpoints: readonly { id: string; caption: string }[];
  /** PROJ-05: the wording an inserted block saved, offered for this step. */
  readonly suggestion?: string;
}

/** NAV-01: how long after a navigation its redirects are still the same action. */
const REDIRECT_WINDOW_MS = 1000;

interface ValueGroup {
  readonly sequence: number;
  readonly sequences: number[];
  readonly field: string;
  readonly value: string;
}

/** REC-02: the ordinary values a step proposes, one entry per control. */
function groupValues(events: readonly RecorderEvent[]): Map<string, ValueGroup> {
  const groups = new Map<string, ValueGroup>();
  for (const event of events) {
    if (event.value === undefined || event.value === "") continue;
    if (event.sensitive === true || event.credential !== undefined) continue;
    if (event.type !== "input-commit" && event.type !== "change") continue;

    const field = event.target?.label ?? event.target?.name ?? "this control";
    const key = `${field}|${event.target?.tag ?? ""}|${event.target?.inputType ?? ""}`;
    const existing = groups.get(key);
    groups.set(key, {
      sequence: event.sequence,
      sequences: [...(existing?.sequences ?? []), event.sequence],
      field,
      value: event.value,
    });
  }
  return groups;
}

function pendingCredentialFrom(event: RecorderEvent): PendingCredential | null {
  const selector = event.selector;
  const mode = event.requestMode;
  if (selector === undefined || mode === undefined) return null;
  let site: string;
  try {
    site = new URL(event.frameUrl).origin;
  } catch {
    return null;
  }

  const inputType = event.target?.inputType ?? "text";
  const label = event.target?.label ?? event.target?.name ?? "";
  // CRED-01: the role is a proposal the analyst confirms in the prompt.
  const role: CredentialRole =
    inputType === "password"
      ? "password"
      : /pin|otp|code/i.test(label)
        ? "pin"
        : /user|email|login/i.test(label)
          ? "username"
          : "other";

  return { mode, selector, site, field: label, role, inputType };
}

export class RecorderSession {
  readonly sessionId = newUuid();
  #mode: RecorderMode = "idle";
  #kind: RecordingKind = "case";
  readonly #now: () => number;
  #maskedValues: readonly string[] = [];
  #pendingCredential: PendingCredential | null = null;
  #causeAvailable = false;
  #navigatedAt: number | null = null;
  #chainKind: "caused" | "deliberate" = "caused";
  #events: RecorderEvent[] = [];
  #admission: AdmissionState;
  #approvedOrigins: readonly string[] = [];
  #rejected: RejectionReason[] = [];
  #gapFlagged = false;
  #pauseReason: string | null = null;
  #acknowledged = 0;
  /** Arrival order across page events and observed navigations alike. */
  #ordinal = 0;
  #startPath: string | undefined;
  #recorded = false;
  #credentials: CredentialPair | null = null;
  #sawInitialNavigation = false;
  /** REC-03: the confirmed step boundaries, in order, over this recording. */
  #boundaries: RecordedBoundary[] = [];
  #confirmedThrough = 0;
  #review: PendingStepReview | null = null;
  /** PROJ-05: capture is suspended while a block runs, so its actions are not recorded. */
  #executing = false;
  /** MVP-26: this pause exists so the analyst can correct the page by hand. */
  #correcting = false;
  #insertion: InsertionFailure | null = null;
  #insertRequests = 0;
  #edit: RecordingEdit | null = null;
  #valueGroups: ReturnType<typeof groupValues> = new Map();
  readonly #listeners = new Set<(snapshot: RecorderSnapshot) => void>();
  /** SHOT-01: previews stay local and never enter a definition. */
  readonly #previews = new Map<string, string>();
  #artifactsRoot = join(process.cwd(), "artifacts", "previews");

  constructor(options: { now?: () => number } = {}) {
    this.#now = options.now ?? Date.now;
    this.#admission = createAdmissionState(this.sessionId, []);
  }

  onChange(listener: (snapshot: RecorderSnapshot) => void): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  snapshot(): RecorderSnapshot {
    return {
      sessionId: this.sessionId,
      mode: this.#mode,
      steps: this.steps(),
      acknowledged: this.#acknowledged,
      rejected: [...this.#rejected],
      gapFlagged: this.#gapFlagged,
      pauseReason: this.#pauseReason,
      preparing: this.#executing,
    };
  }

  get mode(): RecorderMode {
    return this.#mode;
  }

  /** REC-04: true while setup or a block runs with capture suspended. */
  get preparing(): boolean {
    return this.#executing;
  }

  /** REC-04: the edit this recording belongs to, if it was prepared at a position. */
  get edit(): RecordingEdit | null {
    return this.#edit;
  }

  setEdit(edit: RecordingEdit | null): void {
    this.#edit = edit;
    this.#publish();
  }

  /** MVP-26: the insertion that stopped, until it is retried or capture resumes. */
  get insertion(): InsertionFailure | null {
    return this.#insertion;
  }

  get insertRequests(): number {
    return this.#insertRequests;
  }

  get approvedOrigins(): readonly string[] {
    return [...this.#approvedOrigins];
  }

  /** PROJ-05: the strip asks for the block list; the manager offers the choice. */
  requestInsert(): void {
    this.#insertRequests += 1;
    this.#publish();
  }

  /**
   * CRED-02: the values that must be masked wherever this recording is shown. The
   * recorder never learns where they came from, only that they must not appear.
   */
  setMaskedValues(values: readonly string[]): void {
    this.#maskedValues = values.filter((value) => value !== "");
  }

  get pendingCredential(): PendingCredential | null {
    return this.#pendingCredential;
  }

  /** CRED-01: cancelling the prompt creates no operation. */
  cancelCredentialRequest(): void {
    this.#pendingCredential = null;
    this.#publish();
  }

  /** REC-01: what this recording becomes. Locked from Record until save or discard. */
  get kind(): RecordingKind {
    return this.#kind;
  }

  get kindLocked(): boolean {
    return this.#mode !== "idle";
  }

  setKind(kind: RecordingKind): boolean {
    if (this.kindLocked) return false;
    this.#kind = kind;
    this.#publish();
    return true;
  }

  get hasCredentials(): boolean {
    return this.#credentials !== null;
  }

  /** In-memory only; handed to a run at execution and never persisted (FORM-01). */
  get credentials(): CredentialPair | undefined {
    return this.#credentials ?? undefined;
  }

  steps(): readonly ReducedStep[] {
    return reduceEvents(
      this.#events,
      this.#startPath === undefined ? {} : { seedStartPath: this.#startPath },
    );
  }

  #publish(): void {
    const snapshot = this.snapshot();
    for (const listener of this.#listeners) listener(snapshot);
  }

  setArtifactsRoot(root: string): void {
    this.#artifactsRoot = root;
  }

  previewFor(checkpointId: string): string | undefined {
    return this.#previews.get(checkpointId);
  }

  /**
   * SHOT-01: one click captures the current view once, without moving the page, and
   * inserts one evidence checkpoint. Recording continues in whatever mode it was in.
   */
  async captureCheckpoint(
    page: Page,
    options: { caption?: string; checkpointId?: string; preserve?: ScreenshotCheckpoint } = {},
  ): Promise<ScreenshotCheckpoint> {
    const resumeTo = this.#mode;
    // SHOT-01: a recapture refreshes the same checkpoint and keeps its ID.
    const id = options.preserve?.id ?? options.checkpointId ?? `shot-${this.#previews.size + 1}`;
    // REC-03: the checkpoint's position is reserved when the analyst asks for it.
    // Capture is asynchronous, so anything the page does while it runs must land
    // after this screenshot, not before it.
    const reserved = this.#mode === "recording" ? ++this.#ordinal : null;
    const path = join(this.#artifactsRoot, `${id}.png`);

    // CRED-02: every bound value is masked in evidence, not only the session pair.
    const echoes = [
      this.#credentials?.username ?? "",
      this.#credentials?.password ?? "",
      ...this.#maskedValues,
    ].filter((value) => value !== "");

    try {
      const result = await captureViewport(page, { path, echoes });
      const previous = options.preserve;
      // A recapture keeps the analyst's required and removed choices, matched by name.
      const choices = new Map(
        (previous?.landmarks ?? []).map((landmark) => [
          landmark.target.name ?? "",
          { required: landmark.required, removed: landmark.removed },
        ]),
      );
      const landmarks = (result.survey.landmarks as readonly Landmark[]).map((landmark) => {
        const choice = choices.get(landmark.target.name ?? "");
        return choice === undefined ? landmark : { ...landmark, ...choice };
      });

      const checkpoint: ScreenshotCheckpoint = {
        ...defaultCheckpoint(id, options.caption ?? previous?.caption ?? "the current view"),
        ...(previous === undefined
          ? {}
          : {
              purpose: previous.purpose,
              framing: previous.framing,
              scope: previous.scope,
              profile: previous.profile,
              required: previous.required,
              masks: previous.masks,
              onFailure: previous.onFailure,
              mustAlreadyBeInFrame: previous.mustAlreadyBeInFrame,
              timeoutMs: previous.timeoutMs,
            }),
        viewport: result.survey.viewport,
        landmarks,
        // Diagnostics only: never replayed as a fixed offset (SHOT-03).
        recordedScroll: result.survey.scroll,
      };
      this.#previews.set(id, result.path);

      if (reserved !== null) {
        this.#events.push({
          sessionId: this.sessionId,
          documentId: `shot:${id}`,
          frameUrl: page.url(),
          sequence: reserved,
          type: "screenshot",
          checkpoint,
        });
      }
      await page
        .mainFrame()
        .evaluate((caption) => window.__atomyCaptureFeedback?.(caption), checkpoint.caption)
        .catch(() => undefined);
      this.#publish();
      return checkpoint;
    } finally {
      // GUI-05: restore the prior inspection mode after success or failure.
      this.#mode = resumeTo;
      await this.#applyMode(page).catch(() => undefined);
    }

  }

  configure(approvedOrigins: readonly string[], startPath: string): void {
    this.#approvedOrigins = approvedOrigins;
    this.#startPath = startPath;
    this.#admission = createAdmissionState(this.sessionId, approvedOrigins);
  }

  // ------------------------------------------------------------------- modes

  /**
   * REC-01: a recording that follows a finished one starts clean. Finishing tore the
   * instrumentation down, so it is installed again here, the finished recording's
   * events are dropped, and only the first recording opens the case by navigating to
   * the start path.
   */
  async start(page: Page, options: { seedStart?: boolean } = {}): Promise<void> {
    // Recording resumes from inspection or a pause; it begins afresh only after a
    // recording was finished.
    if (this.#mode === "stopped" || this.#mode === "idle") {
      this.#events = [];
      this.#acknowledged = 0;
      this.#boundaries = [];
      this.#confirmedThrough = 0;
      this.#ordinal = 0;
      if (this.#recorded) this.#startPath = undefined;
      this.#recorded = true;
      // REC-04: a new recording belongs to no edit until one is prepared for it.
      this.#edit = null;
    }
    this.#mode = "recording";
    // REC-04: a recording prepared at a position inside a case opens nothing of its
    // own; the case already carries the start the setup replayed.
    if (options.seedStart === false) this.#startPath = undefined;
    this.#pauseReason = null;
    this.#gapFlagged = false;
    this.#correcting = false;
    this.#executing = false;
    this.#insertion = null;
    this.#causeAvailable = false;
    this.#navigatedAt = null;
    this.#chainKind = "caused";
    await this.#install(page);
    await this.#applyMode(page);
    this.#publish();
  }

  async #install(page: Page): Promise<void> {
    const source = instrumentationSource(this.sessionId);
    for (const frame of page.frames()) {
      await frame.evaluate(source).catch(() => undefined);
    }
  }

  async pause(
    page: Page | null,
    reason: string,
    options: { correcting?: boolean } = {},
  ): Promise<void> {
    if (this.#mode !== "recording") return;
    this.#mode = "paused";
    this.#pauseReason = reason;
    // MVP-26: putting the page right after a failed insertion is setup, not a
    // recorded gesture, so it leaves no gap behind it.
    this.#correcting = options.correcting === true;
    if (page !== null) await this.#applyMode(page);
    this.#publish();
  }

  async resume(page: Page): Promise<void> {
    if (this.#mode !== "paused") return;
    // REC-03: the gap becomes a visible manual step carrying its reason, so replay
    // cannot quietly depend on whatever happened while capture was paused.
    if (this.#gapFlagged) this.#recordGap(page, this.#pauseReason ?? "Capture was paused.");
    this.#mode = "recording";
    this.#pauseReason = null;
    this.#correcting = false;
    this.#insertion = null;
    this.#gapFlagged = false;
    await this.#applyMode(page);
    this.#publish();
  }

  /**
   * PROJ-05: a block runs at the live page with capture suspended, so none of its
   * actions becomes an operation of the recording. Only its single reference does.
   */
  async beginInsertion(page: Page): Promise<void> {
    if (this.#mode !== "recording") throw new Error("Recording is not in progress.");
    if (this.#executing) throw new Error("A block is already running.");
    this.#executing = true;
    this.#insertion = null;
    await this.#applyMode(page);
    this.#publish();
  }

  /**
   * PROJ-05 / NAV-01: the block succeeded, so one reference joins the stream. A
   * self-starting block inserted first supplies the case's opening navigation, so
   * the one suggested when recording began gives way to it.
   */
  async completeInsertion(page: Page, insertion: RecordedInsertion): Promise<void> {
    this.#executing = false;
    if (insertion.selfStarting && this.#capturedOperations === 0) this.#startPath = undefined;
    this.#ordinal += 1;
    this.#events.push({
      sessionId: this.sessionId,
      documentId: "insertion",
      frameUrl: page.url(),
      sequence: this.#ordinal,
      type: "block-insert",
      block: insertion.binding,
      bindings: insertion.bindings,
      occurrenceId: insertion.occurrenceId,
      ...(insertion.wording === undefined ? {} : { wording: insertion.wording }),
    });
    await this.#applyMode(page);
    this.#publish();
  }

  /**
   * MVP-26: the insertion stopped. Nothing it did becomes an operation, the
   * recording is exactly as it was, and capture waits for the analyst.
   */
  async failInsertion(page: Page | null, failure: InsertionFailure): Promise<void> {
    this.#executing = false;
    if (this.#mode !== "recording") {
      this.#publish();
      return;
    }
    this.#insertion = failure;
    await this.pause(
      page,
      `${failure.blockName} stopped at action ${failure.operationNumber} · ${failure.instruction}`,
      { correcting: true },
    );
    this.#publish();
  }

  /** The insertion ended without a verdict, so capture simply goes back on. */
  async abandonInsertion(page: Page): Promise<void> {
    if (!this.#executing) return;
    this.#executing = false;
    await this.#applyMode(page);
    this.#publish();
  }

  /** Operations captured from the page, not counting the suggested opening start. */
  get #capturedOperations(): number {
    return this.steps().filter((entry) => entry.sequences.length > 0).length;
  }

  #recordGap(page: Page, reason: string): void {
    this.#ordinal += 1;
    this.#events.push({
      sessionId: this.sessionId,
      documentId: "gap",
      frameUrl: page.url(),
      sequence: this.#ordinal,
      type: "manual-gap",
      value: reason,
    });
  }

  async finish(page: Page | null): Promise<void> {
    this.#mode = "stopped";
    this.#pendingCredential = null;
    this.#pauseReason = null;
    this.#correcting = false;
    this.#executing = false;
    this.#insertion = null;
    if (page !== null) await this.#teardown(page);
    this.#publish();
  }

  /** OPS-02: a cancelled recording keeps nothing, so there is nothing to review. */
  async cancel(page: Page | null): Promise<void> {
    this.#mode = "idle";
    this.#pendingCredential = null;
    this.#edit = null;
    this.#correcting = false;
    this.#executing = false;
    this.#insertion = null;
    this.#events = [];
    this.#acknowledged = 0;
    if (page !== null) await this.#teardown(page);
    this.#publish();
  }

  /**
   * GUI-06: reconnect each new document. A full-document navigation gives the page
   * a fresh instrumentation instance that starts idle, so the current mode has to
   * be reapplied against the new DOM.
   */
  /** REC-01: the strip belongs on an approved page, and only on the main frame. */
  async mountChrome(page: Page): Promise<void> {
    const url = page.url();
    let origin: string;
    try {
      origin = new URL(url).origin;
    } catch {
      return;
    }
    const approved = this.#approvedOrigins.includes(origin);
    await page
      .mainFrame()
      .evaluate((visible) => window.__atomyMountChrome?.(visible), approved)
      .catch(() => undefined);
    if (approved) await this.#applyMode(page).catch(() => undefined);
  }

  async reattach(page: Page): Promise<void> {
    await this.#applyMode(page);
  }

  async inspect(page: Page): Promise<void> {
    await page.evaluate(() => window.__atomySetMode?.("inspect")).catch(() => undefined);
  }

  async #applyMode(page: Page): Promise<void> {
    const wanted =
      this.#executing || this.#mode !== "recording"
        ? this.#mode === "paused" && !this.#correcting
          ? "paused"
          : "idle"
        : "record";
    for (const frame of page.frames()) {
      await frame.evaluate((next) => window.__atomySetMode?.(next), wanted).catch(() => undefined);
    }
  }

  /** GUI-06: detach observers, invalidate the session and prevent further capture. */
  async #teardown(page: Page): Promise<void> {
    for (const frame of page.frames()) {
      await frame.evaluate(() => window.__atomyTeardown?.()).catch(() => undefined);
    }
  }

  // ------------------------------------------------------------------ events

  /**
   * CRED-02: a strip command is accepted on its name alone, from the approved main
   * frame of the page the controller currently owns. The page never holds a token:
   * the authority is where the call physically came from, which only the controller
   * can attest. Anything that binds a value or publishes an edit stays on the
   * manager's authenticated channel and is not reachable from here.
   */
  /**
   * REC-03: Save Step collects every operation since the last confirmed boundary
   * into one numbered instruction and keeps the recording going on the same page.
   * Nothing is published here: the boundary travels with the draft to final Save.
   */
  /**
   * REC-03: Save Step pauses capture and opens the review. Nothing is confirmed
   * here — the operations stay exactly as they are until the analyst answers.
   */
  async requestSaveStep(page: Page | null): Promise<PendingStepReview | null> {
    if (this.#mode !== "recording") return null;
    if (this.pendingOperations === 0) return null;
    await this.#flushPendingEdits(page);
    const grouped = groupValues(this.#events.filter((event) => event.sequence > this.#confirmedThrough));
    this.#valueGroups = grouped;
    this.#review = this.#reviewOf();
    this.#mode = "paused";
    this.#pauseReason = "Capture is paused while you review this step.";
    if (page !== null) await this.#applyMode(page);
    this.#publish();
    return this.#review;
  }

  get review(): PendingStepReview | null {
    return this.#review;
  }

  /** REC-03: Cancel keeps every operation, and recording carries on. */
  async cancelSaveStep(page: Page | null): Promise<void> {
    if (this.#review === null) return;
    this.#review = null;
    this.#mode = "recording";
    this.#pauseReason = null;
    if (page !== null) await this.#applyMode(page);
    this.#publish();
  }

  /**
   * REC-02 / REC-03: confirming records the boundary and applies the data
   * decisions. A value the analyst did not confirm keeps its unresolved marker
   * and loses its text, so nothing unreviewed is persisted with the draft.
   */
  async confirmSaveStep(
    page: Page | null,
    details: {
      text: string;
      expectedResult?: string;
      captions?: Readonly<Record<string, string>>;
      confirmedValues?: readonly number[];
      block?: { uuid: string; id: string; name: string; start: "recorded" | "current" };
    },
  ): Promise<RecordedBoundary | null> {
    if (this.#review === null) return null;
    if (details.text.trim() === "") throw new Error("A step needs a readable instruction.");

    // REC-02: a confirmed value becomes the case's test data. One left unconfirmed
    // stays in the draft for review, carrying its unresolved marker, and never
    // reaches storage.
    const keep = new Set(details.confirmedValues ?? []);
    for (const group of this.#valueGroups.values()) {
      if (!keep.has(group.sequence)) continue;
      for (const sequence of group.sequences) this.#confirmValue(sequence);
    }
    for (const [id, caption] of Object.entries(details.captions ?? {})) {
      this.#recaption(id, caption);
    }

    this.#review = null;
    this.#mode = "recording";
    this.#pauseReason = null;
    if (page !== null) await this.#applyMode(page);

    return this.saveStep({
      text: details.text.trim(),
      ...(details.expectedResult === undefined ? {} : { expectedResult: details.expectedResult }),
      ...(details.block === undefined ? {} : { block: details.block }),
    });
  }

  /** REC-02: the analyst confirmed this value as the case's test data. */
  #confirmValue(sequence: number): void {
    this.#events = this.#events.map((event) =>
      event.sequence === sequence ? { ...event, confirmed: true } : event,
    );
  }

  #recaption(checkpointId: string, caption: string): void {
    const trimmed = caption.trim();
    if (trimmed === "") return;
    this.#events = this.#events.map((event) =>
      event.type === "screenshot" && event.checkpoint?.id === checkpointId
        ? { ...event, checkpoint: { ...event.checkpoint, caption: trimmed } }
        : event,
    );
  }

  /** REC-02: a completed edit is flushed before the boundary it belongs to. */
  async #flushPendingEdits(page: Page | null): Promise<void> {
    if (page === null) return;
    await page
      .evaluate(() => {
        const active = document.activeElement as HTMLElement | null;
        if (active !== null && typeof active.blur === "function") active.blur();
      })
      .catch(() => undefined);
    // The commit arrives through the binding, so give it the turn it needs.
    await page.waitForTimeout(50).catch(() => undefined);
  }

  /** REC-03: the operations, data proposals and captions this step would carry. */
  #reviewOf(): PendingStepReview {
    const from = this.#confirmedThrough + 1;
    const pending = this.#events.filter((event) => event.sequence >= from);
    const reduced = reduceEvents(pending);

    return {
      number: this.#boundaries.length + 1,
      operations: reduced.map((entry) => ({
        kind: entry.step.kind,
        ...(entry.step.action === undefined ? {} : { action: entry.step.action }),
        instruction: instructionFor({ id: "", enabled: true, ...entry.step }),
      })),
      // REC-02: one proposal per control, however many events the page emitted
      // while it was edited. The latest value is the one under review.
      values: [...groupValues(pending).values()].map((group) => ({
        sequence: group.sequence,
        field: group.field,
        value: group.value,
      })),
      checkpoints: pending
        .filter((event) => event.type === "screenshot" && event.checkpoint !== undefined)
        .map((event) => ({
          id: event.checkpoint!.id,
          caption: event.checkpoint!.caption,
        })),
      // PROJ-05: a step that is one inserted block offers the block's own wording.
      ...(() => {
        const inserted = pending.filter((event) => event.type === "block-insert");
        const only = reduced.length === 1 && inserted.length === 1 ? inserted[0] : undefined;
        return only?.wording === undefined ? {} : { suggestion: only.wording };
      })(),
    };
  }

  saveStep(
    details: {
      text?: string;
      expectedResult?: string;
      block?: { uuid: string; id: string; name: string; start: "recorded" | "current" };
    } = {},
  ): RecordedBoundary | null {
    if (this.#mode !== "recording") return null;
    const from = this.#confirmedThrough + 1;
    const to = this.#ordinal;
    if (to < from) return null;

    const boundary: RecordedBoundary = {
      from,
      to,
      ...(details.text === undefined ? {} : { text: details.text }),
      ...(details.expectedResult === undefined ? {} : { expectedResult: details.expectedResult }),
      ...(details.block === undefined ? {} : { block: details.block }),
    };
    this.#boundaries.push(boundary);
    this.#confirmedThrough = to;
    this.#publish();
    return boundary;
  }

  /**
   * REC-05: what has been confirmed so far, and nothing else. Operations after
   * the last boundary, and any value the analyst has not confirmed, stay out.
   */
  confirmedCheckpoint(): RecordingCheckpoint {
    // REC-05: unconfirmed values stay out of storage; their markers do not.
    const confirmed = this.#events
      .filter((event) => event.sequence <= this.#confirmedThrough)
      .map((event) =>
        event.value !== undefined && event.confirmed !== true && event.credential === undefined
          ? { ...event, value: "" }
          : event,
      );
    return {
      sessionId: this.sessionId,
      kind: this.#kind,
      startPath: this.#startPath ?? null,
      boundaries: this.#boundaries.map((boundary) => ({ ...boundary })),
      steps: reduceEvents(confirmed),
      edit: this.#edit === null ? null : { ...this.#edit },
    };
  }

  /**
   * REC-03: drop the operations captured since the last confirmed step. Earlier
   * steps are untouched, and no final step is created for them.
   */
  discardPending(): void {
    this.#events = this.#events.filter((event) => event.sequence <= this.#confirmedThrough);
    this.#ordinal = this.#confirmedThrough;
    this.#review = null;
    this.#publish();
  }

  /** REC-03: operations captured since the last confirmed boundary. */
  get pendingOperations(): number {
    return Math.max(0, this.#ordinal - this.#confirmedThrough);
  }

  get boundaries(): readonly RecordedBoundary[] {
    return [...this.#boundaries];
  }

  async handleStripCommand(raw: unknown, source: EventSource, page: Page): Promise<boolean> {
    if (!source.current || !source.mainFrame) return false;
    const origin = (() => {
      try {
        return new URL(source.frameUrl).origin;
      } catch {
        return null;
      }
    })();
    if (origin === null || !this.#approvedOrigins.includes(origin)) return false;

    const command = parseStripCommand(raw);
    if (command === null) return false;

    switch (command.type) {
      case "start-recording":
        await this.start(page);
        return true;
      case "save-step":
        // REC-03: the strip asks; the review opens in the manager.
        return (await this.requestSaveStep(page)) !== null;
      case "stop-recording":
        await this.finish(page);
        return true;
      case "pause-recording":
        await this.pause(page, "Capture paused from the recorder controls.");
        return true;
      case "resume-recording":
        await this.resume(page);
        return true;
      case "take-screenshot":
        await this.captureCheckpoint(page, { caption: "the current view" });
        return true;
      case "cancel-recording":
        await this.cancel(page);
        return true;
      case "kind-case":
        return this.setKind("case");
      case "kind-block":
        return this.setKind("block");
      case "insert-block":
        // PROJ-05: the strip asks; the block is chosen in the manager.
        if (this.#mode !== "recording") return false;
        this.requestInsert();
        return true;
    }
  }

  handleRawEvent(raw: unknown, source?: EventSource): void {
    const result = admit(this.#admission, raw, source);
    if (!result.ok) {
      this.#rejected.push(result.reason);
      this.#publish();
      return;
    }

    if (this.#mode !== "recording" || this.#executing || result.event.type === "gap") {
      // Capture is paused: the gesture is not recorded, but the gap is flagged.
      // MVP-26: a correction pause expects manual work, so it flags nothing.
      if (!this.#correcting) this.#gapFlagged = true;
      this.#publish();
      return;
    }

    // CRED-01: a request for a saved value is a selection, not an operation. It
    // opens the manager's prompt and never joins the recorded stream.
    if (result.event.type === "credential-request") {
      const proposed = pendingCredentialFrom(result.event);
      if (proposed === null) return;
      this.#pendingCredential = proposed;
      this.#acknowledged = result.event.sequence;
      this.#publish();
      return;
    }

    this.#ordinal += 1;
    this.#events.push({ ...result.event, sequence: this.#ordinal });
    this.#acknowledged = result.event.sequence;
    // NAV-01: this gesture is what any navigation that follows it is caused by.
    this.#causeAvailable = true;
    this.#navigatedAt = null;
    this.#publish();
  }

  /**
   * Navigation is observed by the controller, not reported by the page.
   *
   * NAV-01: a click or submission and the redirects it causes are one action, so
   * they are not operations of their own. A navigation with no gesture behind it
   * was entered deliberately, and that is a step the case has to carry.
   */
  noteNavigation(url: string, documentId: string): void {
    const kind = this.#sawInitialNavigation ? this.#navigationKind() : "initial";
    this.#sawInitialNavigation = true;
    this.#navigatedAt = this.#now();
    forgetDocument(this.#admission, documentId);
    this.#pushNavigation(url, documentId, kind);
  }

  #navigationKind(): "caused" | "deliberate" {
    const since = this.#navigatedAt;
    // Redirects arrive immediately after the navigation they continue, and belong
    // to the same gesture as the one that started the chain.
    if (since !== null && this.#now() - since <= REDIRECT_WINDOW_MS) return this.#chainKind;
    const kind = this.#causeAvailable ? "caused" : "deliberate";
    this.#causeAvailable = false;
    this.#chainKind = kind;
    return kind;
  }

  noteDeliberateNavigation(url: string, documentId: string): void {
    this.#sawInitialNavigation = true;
    forgetDocument(this.#admission, documentId);
    this.#pushNavigation(url, documentId, "deliberate");
  }

  #pushNavigation(url: string, documentId: string, kind: "initial" | "caused" | "deliberate"): void {
    // PROJ-05: a block's own navigation belongs to the block, not to the recording.
    if (this.#mode !== "recording" || this.#executing) return;
    this.#ordinal += 1;
    this.#events.push({
      sessionId: this.sessionId,
      documentId,
      frameUrl: url,
      sequence: this.#ordinal,
      type: "navigate",
      url,
      navigationKind: kind,
    });
    this.#publish();
  }

  /** GUI-02: capture pauses outside the approved origins. */
  async checkOrigin(page: Page, url: string): Promise<void> {
    let origin: string;
    try {
      origin = new URL(url).origin;
    } catch {
      return;
    }
    if (this.#approvedOrigins.includes(origin)) return;
    await this.pause(page, `Capture paused: ${origin} is outside the approved origins.`);
  }

  // ------------------------------------------------------------- credentials

  setCredentials(pair: CredentialPair | null): void {
    this.#credentials = pair;
  }

  /** FORM-05: clearing cancels credential-dependent activity. */
  clearCredentials(): void {
    this.#credentials = null;
  }

  requiredCredentials(): readonly string[] {
    return this.#credentials === null ? ["qa.username", "qa.password"] : [];
  }

  /** FORM-02: describe the controls, never their prefilled values. */
  async discoverFields(frame: Frame | Page): Promise<readonly FieldCandidate[]> {
    return await frame.evaluate(() => {
      const sensitive = /pass|secret|otp|token/i;

      const labelFor = (element: HTMLElement): string => {
        const aria = element.getAttribute("aria-label");
        if (aria !== null && aria !== "") return aria;
        if (element.id !== "") {
          const label = document.querySelector(`label[for="${CSS.escape(element.id)}"]`);
          if (label !== null) return (label.textContent ?? "").trim();
        }
        const wrapping = element.closest("label");
        return wrapping === null ? "" : (wrapping.textContent ?? "").trim();
      };

      const kindOf = (element: HTMLInputElement): string => {
        if (element.tagName === "TEXTAREA") return "textarea";
        if (element.tagName === "SELECT") return element.multiple ? "unsupported" : "select";
        const type = (element.type || "text").toLowerCase();
        if (type === "checkbox" || type === "radio") return type;
        if (type === "number" || type === "range") return "number";
        if (["text", "email", "search", "tel", "url", "password"].includes(type)) return "text";
        // File uploads and custom widgets are a manual gap, not an edit (FORM-02).
        return "unsupported";
      };

      const inputs = [...document.querySelectorAll("input, textarea, select")];

      // A form is a sign-in form when it also carries a password control. Only there
      // is a lone email field a sensible session-username suggestion (FORM-02).
      const loginForms = new Set(
        inputs
          .filter((node) => (node as HTMLInputElement).type === "password")
          .map((node) => (node as HTMLInputElement).form)
          .filter((form): form is HTMLFormElement => form !== null),
      );

      return inputs.map((node) => {
        const element = node as HTMLInputElement;
        const type = (element.type || "text").toLowerCase();
        const label = labelFor(element);
        const hints = `${element.name} ${element.id} ${label}`;
        const hidden = type === "hidden" || element.offsetParent === null;
        const readOnly = element.readOnly === true;
        const kind = kindOf(element);

        const inLoginForm = element.form !== null && loginForms.has(element.form);
        let proposed: "qa.username" | "qa.password" | null = null;
        if (type === "password" || sensitive.test(hints)) proposed = "qa.password";
        else if (/username|login/i.test(hints) || (inLoginForm && /user|email/i.test(hints))) {
          proposed = "qa.username";
        }

        const blocked = hidden || element.disabled || readOnly || kind === "unsupported";

        return {
          selector: element.id !== "" ? `#${element.id}` : `[name="${element.name}"]`,
          label,
          inputType: type,
          kind,
          formName: element.form?.getAttribute("name") ?? element.form?.id ?? "",
          groupName: element.name ?? "",
          disabled: element.disabled,
          readOnly,
          hidden,
          editable: !blocked,
          options:
            element.tagName === "SELECT"
              ? [...(element as unknown as HTMLSelectElement).options].map((option) => option.value)
              : [],
          checked: element.checked === true,
          // A hidden, disabled, read-only or unsupported control is never a candidate.
          proposed: blocked ? null : proposed,
        };
      });
    }) as readonly FieldCandidate[];
  }

  /**
   * FORM-04: apply confirmed edits to ordinary controls, rechecking the live target
   * before each one. Nothing is applied that the page does not currently allow.
   */
  async applyFieldEdits(page: Page, edits: readonly FieldEdit[]): Promise<void> {
    for (const edit of edits) {
      const locator = page.locator(edit.selector);
      const count = await locator.count();
      if (count !== 1) throw new Error(`${edit.selector} matched ${count} elements.`);

      const state = await locator.evaluate((node) => {
        const element = node as HTMLInputElement;
        const aria = element.getAttribute("aria-label");
        const forLabel =
          element.id !== ""
            ? (document.querySelector(`label[for="${CSS.escape(element.id)}"]`)?.textContent ?? "")
            : "";
        const wrapping = element.closest("label")?.textContent ?? "";
        return {
          disabled: element.disabled,
          readOnly: element.readOnly === true,
          hidden: element.offsetParent === null,
          type: (element.type || "text").toLowerCase(),
          label: (aria !== null && aria !== "" ? aria : forLabel !== "" ? forLabel : wrapping).trim(),
        };
      });
      if (state.hidden) throw new Error(`${edit.selector} is hidden and cannot be edited.`);
      if (state.disabled) throw new Error(`${edit.selector} is disabled and cannot be edited.`);
      if (state.readOnly) throw new Error(`${edit.selector} is read-only and cannot be edited.`);

      await this.#applyWithoutCapture(page, edit.selector, async () => {
        switch (edit.kind) {
          case "checkbox":
            if (edit.checked === true) await locator.check();
            else await locator.uncheck();
            break;
          case "radio":
            // Selecting one radio releases the others in its group natively.
            await locator.check();
            break;
          case "select":
            await locator.selectOption(edit.value ?? "");
            break;
          case "text":
          case "number":
          case "textarea":
            await locator.fill(edit.value ?? "");
            break;
          default:
            throw new Error(`${edit.selector} is not a supported control.`);
        }
      });

      this.#recordFieldEdit(page, edit, state.type, state.label);
    }
    this.#publish();
  }

  /**
   * The controller records its own applied edits, so the page must not record them
   * again — neither while the edit is applied nor on the commit that follows when
   * focus later leaves the control.
   */
  async #applyWithoutCapture(page: Page, selector: string, apply: () => Promise<void>): Promise<void> {
    await page.evaluate(() => window.__atomyControllerFill?.(true)).catch(() => undefined);
    try {
      await apply();
    } finally {
      await page
        .evaluate((target) => {
          window.__atomyControllerFilled?.(target);
          window.__atomyControllerFill?.(false);
        }, selector)
        .catch(() => undefined);
    }
  }

  #recordFieldEdit(page: Page, edit: FieldEdit, inputType: string, label: string): void {
    if (this.#mode !== "recording") return;
    this.#ordinal += 1;
    const action =
      edit.kind === "checkbox" || edit.kind === "radio"
        ? edit.checked === false
          ? "uncheck"
          : "check"
        : edit.kind === "select"
          ? "select"
          : "fill";

    this.#events.push({
      sessionId: this.sessionId,
      documentId: `edit:${edit.selector}`,
      frameUrl: page.url(),
      sequence: this.#ordinal,
      type: action === "fill" ? "input-commit" : "change",
      target: {
        tag: edit.kind === "textarea" ? "textarea" : "input",
        inputType,
        matchCount: 1,
        ...(label === "" ? {} : { label }),
      },
      ...(edit.value === undefined ? {} : { value: edit.value }),
      ...(edit.checked === undefined ? {} : { checked: edit.checked }),
      confirmed: true,
    });
  }

  /**
   * FORM-03: apply only confirmed rows, in displayed order, on the correct origin,
   * through Playwright. Never submits, and never sends a credential to the page
   * binding. Records one fill step per field.
   */
  /**
   * CRED-01: fill one confirmed field from a saved value. Everything is revalidated
   * against the live page immediately before the fill — the origin the reference was
   * saved for, the frame, the locator's uniqueness and the control's compatibility.
   * The value goes through Playwright, never through the page binding, and nothing
   * is submitted. One fill reference is recorded on success.
   */
  async fillCredential(
    page: Page,
    request: { referenceId: string; selector: string; site: string; role: CredentialRole },
    value: string,
  ): Promise<void> {
    const url = page.url();
    const origin = new URL(url).origin;
    if (!this.#approvedOrigins.includes(origin)) {
      throw new CredentialRefused(`Refusing to fill on ${origin}: it is outside the approved origins.`);
    }
    if (origin !== request.site) {
      throw new CredentialRefused(
        `This saved value was saved for ${request.site}. The page is now ${origin}.`,
      );
    }

    const locator = page.mainFrame().locator(request.selector);
    const count = await locator.count();
    if (count !== 1) {
      throw new CredentialRefused(`${request.selector} matched ${count} controls, not one.`);
    }
    if (!(await locator.isEditable())) {
      throw new CredentialRefused("That control cannot be filled right now.");
    }

    const describe = await locator.evaluate((node) => {
      const element = node as HTMLInputElement;
      const label =
        element.getAttribute("aria-label") ??
        (element.id !== ""
          ? (document.querySelector(`label[for="${CSS.escape(element.id)}"]`)?.textContent ?? "")
          : "");
      return {
        tag: element.tagName.toLowerCase(),
        label: label.trim(),
        type: (element.type || "text").toLowerCase(),
      };
    });
    if (!["input", "textarea"].includes(describe.tag)) {
      throw new CredentialRefused("A saved value can only fill a text control.");
    }
    if (isSensitive(request.role) && describe.type !== "password" && describe.type !== "text") {
      throw new CredentialRefused("That control cannot hold a protected value.");
    }

    await this.#applyWithoutCapture(page, request.selector, () => locator.fill(value));
    this.#pendingCredential = null;

    if (this.#mode === "recording") {
      this.#ordinal += 1;
      this.#events.push({
        sessionId: this.sessionId,
        documentId: `fill:${request.selector}`,
        frameUrl: url,
        sequence: this.#ordinal,
        type: "input-commit",
        target: {
          tag: describe.tag,
          label: describe.label,
          inputType: describe.type,
          matchCount: 1,
        },
        sensitive: true,
        credential: request.referenceId,
      });
    }
    this.#publish();
  }

  async fillConfirmed(page: Page, mappings: readonly FillMapping[]): Promise<void> {
    if (this.#credentials === null) throw new Error("No session credentials are set.");

    const origin = new URL(page.url()).origin;
    if (!this.#approvedOrigins.includes(origin)) {
      throw new Error(`Refusing to fill on ${origin}: it is outside the approved origins.`);
    }

    for (const mapping of mappings) {
      const locator = page.locator(mapping.selector);
      const count = await locator.count();
      if (count !== 1) throw new Error(`${mapping.selector} matched ${count} elements.`);
      const editable = await locator.isEditable();
      if (!editable) throw new Error(`${mapping.selector} is not editable.`);

      const value =
        mapping.credential === "qa.username"
          ? this.#credentials.username
          : this.#credentials.password;

      await this.#applyWithoutCapture(page, mapping.selector, () => locator.fill(value));

      if (this.#mode === "recording") {
        const describe = await locator.evaluate((node) => {
          const element = node as HTMLInputElement;
          const label =
            element.getAttribute("aria-label") ??
            (element.id !== ""
              ? (document.querySelector(`label[for="${CSS.escape(element.id)}"]`)?.textContent ?? "")
              : "");
          return { tag: element.tagName.toLowerCase(), label: label.trim(), type: element.type };
        });

        this.#ordinal += 1;
        this.#events.push({
          sessionId: this.sessionId,
          documentId: `fill:${mapping.selector}`,
          frameUrl: page.url(),
          sequence: this.#ordinal,
          type: "input-commit",
          target: { tag: describe.tag, label: describe.label, inputType: describe.type, matchCount: 1 },
          sensitive: true,
          credential: mapping.credential,
        });
      }
    }
    this.#publish();
  }

  /** Credential-bound fills carry an alias, so the step is portable (FORM-05). */
  aliasFor(mapping: FillMapping): string {
    return `{credential: ${mapping.credential}}`;
  }
}

declare global {
  interface Window {
    __atomySetMode?: (mode: string) => string;
    __atomyTeardown?: () => void;
    __atomyDocumentId?: () => string;
    __atomyControllerFill?: (active: boolean) => boolean;
    __atomyControllerFilled?: (selector: string) => void;
    __atomyEmit?: (payload: unknown) => void;
    __atomyCommand?: (payload: unknown) => Promise<boolean>;
    __atomyMountChrome?: (visible?: boolean) => boolean;
    __atomyChromeVisible?: (visible: boolean) => boolean;
    __atomyCaptureFeedback?: (caption: string) => boolean;
    __atomyCaptureStatus?: () => string | null;
    __atomySetPickModifier?: (modifier: string) => string;
    __atomyConfirmCheck?: () => boolean;
    __atomyCancelMenu?: () => boolean;
    __atomyMenuAction?: (label: string) => boolean;
    __atomyCheckEditor?: () => {
      properties: string[];
      operators: string[];
      expected: string;
      requireOrder: boolean;
    } | null;
    __atomySelectProperty?: (name: string) => boolean;
    __atomyMenuState?: () => {
      open: boolean;
      head: string;
      target: { role?: string; name?: string; matchCount: number } | null;
      left: number;
      top: number;
      right: number;
      bottom: number;
    } | null;
    __atomyChromeState?: () => {
      mounted: boolean;
      hosts: number;
      dock: string;
      expanded: boolean;
      mode: string;
      reachable: boolean;
    };
  }
}
