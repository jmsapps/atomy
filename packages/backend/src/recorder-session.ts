import {
  admit,
  createAdmissionState,
  forgetDocument,
  newUuid,
  operationKey,
  reduceEvents,
  reviseOperations,
  type OperationRevision,
  type NewStep,
  type StepTarget,
  type RecordedBoundary,
  type AdmissionState,
  type EventSource,
  isSensitive,
  CredentialRefused,
  roleForField,
  type CredentialRole,
  type BlockBinding,
  type RecorderEvent,
  type RecordingKind,
  type SetupBoundary,
  type ReducedStep,
  type RejectionReason,
  type SerializedTarget,
  suggestedInstruction,
} from "@atomy/core";
import type { Frame, Page } from "playwright";
import { join } from "node:path";
import {
  defaultCheckpoint,
  type Landmark,
  type ScreenshotCheckpoint,
} from "@atomy/core";
import { captureViewport, CaptureSuppressed } from "./capture.js";
import { bridgeFor } from "./page-bridge.js";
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
 * It carries no value and authorizes nothing; the prompt lives in the side panel.
 */
export interface PendingCredential {
  readonly mode: "use" | "create";
  readonly selector: string;
  readonly site: string;
  readonly field: string;
  readonly role: CredentialRole;
  readonly inputType: string;
  readonly documentId: string;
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

export interface TypedValue {
  readonly key: number;
  readonly field: string;
  readonly site: string;
  readonly role: CredentialRole;
  readonly value: string;
}

export interface StepDetails {
  readonly text: string;
  readonly expectedResult?: string;
  readonly actions?: ReadonlyMap<number, string>;
  readonly captions?: ReadonlyMap<number, string>;
  readonly block?: NonNullable<RecordedBoundary["block"]>;
  readonly pauseAfter?: string;
}

export interface RecordedOperation {
  readonly key: number;
  readonly step: NewStep;
  readonly within: readonly StepTarget[];
  readonly typed: boolean;
  readonly wording?: string;
}

interface EditState {
  readonly boundaries: readonly RecordedBoundary[];
  readonly revisions: ReadonlyMap<number, OperationRevision>;
}

/** NAV-01: how long after a navigation its redirects are still the same action. */
const REDIRECT_WINDOW_MS = 1000;

function proposedRole(target: SerializedTarget | undefined): CredentialRole {
  if (target?.inputType === "password") return "password";
  return roleForField(target?.label ?? target?.name ?? "");
}

function isTyped(event: RecorderEvent): boolean {
  return event.type === "input-commit" && event.credential === undefined;
}

function sameControl(left: RecorderEvent, right: RecorderEvent): boolean {
  return (
    left.target?.tag === right.target?.tag &&
    left.target?.label === right.target?.label &&
    left.target?.inputType === right.target?.inputType
  );
}

function pageOf(address: string): string {
  try {
    const { origin, pathname } = new URL(address);
    return `${origin}${pathname}`;
  } catch {
    return address;
  }
}

function pendingCredentialFrom(event: RecorderEvent, mode: "use" | "create"): PendingCredential | null {
  const selector = event.observed?.selector;
  if (selector === undefined) return null;
  let site: string;
  try {
    site = new URL(event.frameUrl).origin;
  } catch {
    return null;
  }

  const inputType = event.target?.inputType ?? "text";
  const label = event.target?.label ?? event.target?.name ?? "";
  const role = proposedRole(event.target);

  return { mode, selector, site, field: label, role, inputType, documentId: event.documentId };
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
  #reviewing = false;
  #restored: readonly ReducedStep[] = [];
  #recoveredFrom: string | null = null;
  #revisions = new Map<number, OperationRevision>();
  #undoable: EditState[] = [];
  #redoable: EditState[] = [];
  #insertionCancelled = false;
  /** PROJ-05: capture is suspended while a block runs, so its actions are not recorded. */
  #executing = false;
  /** MVP-26: this pause exists so the analyst can correct the page by hand. */
  #correcting = false;
  #insertion: InsertionFailure | null = null;
  #edit: RecordingEdit | null = null;
  readonly #listeners = new Set<(snapshot: RecorderSnapshot) => void>();
  readonly #pickListeners = new Set<(event: RecorderEvent) => void>();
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

  get approvedOrigins(): readonly string[] {
    return [...this.#approvedOrigins];
  }

  onPick(listener: (event: RecorderEvent) => void): () => void {
    this.#pickListeners.add(listener);
    return () => {
      this.#pickListeners.delete(listener);
    };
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
    return this.#reduce(this.#events);
  }

  #reduce(events: readonly RecorderEvent[]): readonly ReducedStep[] {
    const seeded = this.#restored.length === 0 && this.#startPath !== undefined;
    return reviseOperations(
      [...this.#restored, ...reduceEvents(events, seeded ? { seedStartPath: this.#startPath! } : {})],
      this.#revisions,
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
    options: {
      caption?: string;
      checkpointId?: string;
      preserve?: ScreenshotCheckpoint;
      insert?: boolean;
    } = {},
  ): Promise<ScreenshotCheckpoint> {
    await this.flushPendingEdits(page);
    const resumeTo = this.#mode;
    // SHOT-01: a recapture refreshes the same checkpoint and keeps its ID.
    const id = options.preserve?.id ?? options.checkpointId ?? `shot-${this.#previews.size + 1}`;
    // REC-03: the checkpoint's position is reserved when the analyst asks for it.
    // Capture is asynchronous, so anything the page does while it runs must land
    // after this screenshot, not before it.
    const reserved = this.#mode === "recording" && options.insert !== false ? ++this.#ordinal : null;
    const path = join(this.#artifactsRoot, `${id}.png`);

    // CRED-02: every bound value is masked in evidence, not only the session pair.
    const echoes = [
      this.#credentials?.username ?? "",
      this.#credentials?.password ?? "",
      ...this.#maskedValues,
    ].filter((value) => value !== "");

    try {
      const result = await captureViewport(page, {
        path,
        echoes,
        ...(options.preserve?.scope === "fullPage" ? { fullPage: true } : {}),
      });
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
      this.#publish();
      return checkpoint;
    } finally {
      // GUI-05: restore the prior inspection mode after success or failure.
      this.#mode = resumeTo;
      await this.#applyMode(page).catch(() => undefined);
    }

  }

  recapture(page: Page, preserve: ScreenshotCheckpoint): Promise<ScreenshotCheckpoint> {
    return this.captureCheckpoint(page, { preserve, insert: false });
  }

  approves(url: string): boolean {
    try {
      return this.#approvedOrigins.includes(new URL(url).origin);
    } catch {
      return false;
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
   * events are dropped. A recording that becomes its own case opens the page it
   * began on; one that joins an open draft opens it only the first time. A block holds
   * only what the analyst did, so it opens nothing.
   */
  async start(
    page: Page,
    options: { seedStart?: boolean; standalone?: boolean; preparing?: boolean } = {},
  ): Promise<void> {
    // Recording resumes from inspection or a pause; it begins afresh only after a
    // recording was finished.
    if (this.#mode === "stopped" || this.#mode === "idle") {
      this.#events = [];
      this.#acknowledged = 0;
      this.#forgetEdits();
      if (this.#kind === "block") this.#startPath = undefined;
      else if (options.standalone === true && this.approves(page.url())) this.#startPath = page.url();
      else if (this.#recorded) this.#startPath = undefined;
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
    this.#executing = options.preparing === true;
    this.#insertionCancelled = false;
    this.#insertion = null;
    this.#causeAvailable = false;
    this.#navigatedAt = null;
    await this.#applyMode(page);
    this.#publish();
  }

  #forgetEdits(): void {
    this.#boundaries = [];
    this.#confirmedThrough = 0;
    this.#ordinal = 0;
    this.#restored = [];
    this.#recoveredFrom = null;
    this.#revisions = new Map();
    this.#undoable = [];
    this.#redoable = [];
    this.#reviewing = false;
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
    this.#insertionCancelled = false;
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

  cancelInsertion(): void {
    if (this.#executing) this.#insertionCancelled = true;
  }

  get insertionCancelled(): boolean {
    return this.#insertionCancelled;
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
    this.#pauseReason = null;
    this.#gapFlagged = false;
    this.#forgetEdits();
    if (page !== null) await this.#teardown(page);
    this.#publish();
  }

  /**
   * GUI-06: reconnect each new document. A full-document navigation gives the page
   * a fresh instrumentation instance that starts idle, so the current mode has to
   * be reapplied against the new DOM.
   */
  async reattach(page: Page): Promise<void> {
    await this.#applyMode(page);
  }

  async inspect(page: Page): Promise<void> {
    await bridgeFor(page)?.call("__atomySetMode", "inspect");
  }

  async #applyMode(page: Page): Promise<void> {
    const wanted =
      this.#executing || this.#mode !== "recording"
        ? this.#mode === "paused" && !this.#correcting
          ? "paused"
          : "idle"
        : "record";
    await bridgeFor(page)?.callEverywhere("__atomySetMode", wanted);
  }

  /** GUI-06: detach observers, invalidate the session and prevent further capture. */
  async #teardown(page: Page): Promise<void> {
    await bridgeFor(page)?.callEverywhere("__atomyTeardown");
  }

  // ------------------------------------------------------------------ events

  async requestSaveStep(page: Page | null): Promise<boolean> {
    if (this.#mode === "idle" || this.#mode === "stopped" || this.#executing) return false;
    if (this.#mode === "recording") await this.flushPendingEdits(page);
    if (this.pendingOperations === 0) return false;
    this.#reviewing = true;
    this.#mode = "paused";
    this.#pauseReason = "Capture is paused while you review this step.";
    if (page !== null) await this.#applyMode(page);
    this.#publish();
    return true;
  }

  get reviewing(): boolean {
    return this.#reviewing;
  }

  async cancelSaveStep(page: Page | null): Promise<void> {
    if (this.#reviewing) await this.#returnToCapture(page);
  }

  async #returnToCapture(page: Page | null, paused: string | null = null): Promise<void> {
    this.#reviewing = false;
    this.#mode = paused === null ? "recording" : "paused";
    this.#pauseReason = paused;
    if (page !== null) await this.#applyMode(page);
    this.#publish();
  }

  async confirmSaveStep(page: Page | null, details: StepDetails): Promise<RecordedBoundary | null> {
    if (!this.#reviewing) return null;
    const text = details.text.trim();
    if (text === "") throw new Error("A step needs a readable instruction.");
    this.#confirmValues();
    this.#reword(details);

    const boundary: RecordedBoundary = {
      from: this.#confirmedThrough + 1,
      to: this.#ordinal,
      text,
      ...(details.expectedResult === undefined ? {} : { expectedResult: details.expectedResult.trim() }),
      ...(details.block === undefined ? {} : { block: details.block }),
    };
    this.#boundaries.push(boundary);
    this.#confirmedThrough = boundary.to;
    this.#undoable = [];
    this.#redoable = [];
    await this.#returnToCapture(page, details.pauseAfter ?? null);
    return boundary;
  }

  #confirmValues(): void {
    this.#events = this.#events.map((event) =>
      (event.type === "change" || event.type === "input-commit") && event.value !== undefined ? { ...event, confirmed: true } : event,
    );
  }

  #revise(key: number, revision: OperationRevision): void {
    this.#revisions.set(key, { ...this.#revisions.get(key), ...revision });
  }

  #reword(details: Pick<StepDetails, "actions" | "captions">): void {
    const recorded = new Map(this.steps().map((entry) => [operationKey(entry), entry.step]));
    for (const [key, text] of details.actions ?? []) {
      const step = recorded.get(key);
      const showsCredentialAlias =
        step?.value?.startsWith("{credential:") === true &&
        step.description === undefined &&
        text.trim() === suggestedInstruction(step);
      if (text.trim() !== "" && !showsCredentialAlias) this.#revise(key, { description: text.trim() });
    }
    for (const [key, caption] of details.captions ?? []) {
      const checkpoint = recorded.get(key)?.checkpoint;
      const trimmed = caption.trim();
      if (trimmed === "") continue;
      this.#revise(key, {
        caption: trimmed,
        ...(checkpoint === undefined ? {} : { checkpoint: { ...checkpoint, caption: trimmed } }),
      });
    }
  }

  unsavedSignIn(): readonly TypedValue[] {
    const typed = this.steps().flatMap((entry) => {
      const event = this.#typedEvent(operationKey(entry));
      return event === undefined ? [] : [event];
    });
    const signInPages = new Set(typed.filter((event) => event.sensitive === true).map((event) => pageOf(event.frameUrl)));
    const latest = new Map<string, TypedValue>();
    for (const event of typed) {
      if (!signInPages.has(pageOf(event.frameUrl))) continue;
      if (event.sensitive !== true && proposedRole(event.target) !== "username") continue;
      const value = this.typedValue(event.sequence)!;
      latest.set(`${value.site}|${value.field}`, value);
    }
    return [...latest.values()];
  }

  typedValue(key: number): TypedValue | null {
    const event = this.#typedEvent(key);
    if (event === undefined) return null;
    return {
      key,
      field: event.target?.label ?? event.target?.name ?? "this field",
      site: new URL(event.frameUrl).origin,
      role: event.sensitive === true && proposedRole(event.target) === "other" ? "password" : proposedRole(event.target),
      value: event.value ?? "",
    };
  }

  typedInto(picked: RecorderEvent): string {
    return this.#events.findLast((event) => isTyped(event) && sameControl(event, picked))?.value ?? "";
  }

  bindTyped(key: number, referenceId: string): void {
    const chosen = this.#typedEvent(key);
    if (chosen === undefined) throw new Error("That typed value is no longer part of this recording.");
    this.#events = this.#events.map((event) => {
      const matches =
        isTyped(event) &&
        sameControl(event, chosen) &&
        pageOf(event.frameUrl) === pageOf(chosen.frameUrl) &&
        event.value === chosen.value;
      if (!matches) return event;
      const { value: _typed, ...rest } = event;
      return { ...rest, sensitive: true, credential: referenceId };
    });
    this.#publish();
  }

  #typedEvent(key: number): RecorderEvent | undefined {
    return this.#events.find((event) => event.sequence === key && isTyped(event));
  }

  addCheck(
    page: Page,
    target: SerializedTarget | undefined,
    check: Pick<RecorderEvent, "property" | "operator" | "expected" | "requireOrder" | "scope" | "timeoutMs"> & {
      readonly instruction?: string;
    },
  ): void {
    if (this.#mode !== "recording") throw new Error("Resume recording before adding a check.");
    const { instruction, ...details } = check;
    this.#ordinal += 1;
    this.#events.push({
      sessionId: this.sessionId,
      documentId: "check",
      frameUrl: page.url(),
      sequence: this.#ordinal,
      type: "check",
      ...(target === undefined ? {} : { target }),
      ...details,
    });
    if (instruction !== undefined && instruction.trim() !== "") {
      this.#revise(this.#ordinal, { description: instruction.trim() });
    }
    this.#publish();
  }

  requestCredential(event: RecorderEvent, mode: "use" | "create"): boolean {
    const proposed = pendingCredentialFrom(event, mode);
    if (proposed === null) return false;
    this.#pendingCredential = proposed;
    this.#publish();
    return true;
  }

  operations(position: number | "pending"): readonly RecordedOperation[] {
    const boundary = position === "pending" ? undefined : this.#boundaries[position];
    const from = position === "pending" ? this.#confirmedThrough + 1 : (boundary?.from ?? 0);
    const to = position === "pending" ? Number.POSITIVE_INFINITY : (boundary?.to ?? 0);
    const first = position === "pending" ? this.#boundaries.length === 0 : position === 0;
    return this.steps()
      .filter((entry) => {
        const key = operationKey(entry);
        return key === 0 ? first : key >= from && key <= to;
      })
      .map((entry) => {
        const key = operationKey(entry);
        const event = this.#events.find((candidate) => candidate.sequence === key);
        return {
          key,
          step: entry.step,
          within: event?.target?.within ?? [],
          typed: event !== undefined && isTyped(event),
          ...(event?.wording === undefined ? {} : { wording: event.wording }),
        };
      });
  }

  discardOperation(key: number): void {
    this.#revise(key, { removed: true });
    this.#publish();
  }

  refineOperation(key: number, scope: StepTarget | undefined): void {
    if (scope !== undefined) this.#revise(key, { scope });
    this.#publish();
  }

  replaceCheckpoint(key: number, checkpoint: ScreenshotCheckpoint): void {
    this.#revise(key, { checkpoint, caption: checkpoint.caption });
    this.#publish();
  }

  editStep(index: number, details: Omit<StepDetails, "block">): void {
    const boundary = this.#boundaries[index];
    if (boundary === undefined) return;
    if (details.text.trim() === "") throw new Error("A step needs a readable instruction.");
    this.#undoable.push(this.#editState());
    this.#redoable = [];
    this.#reword(details);
    this.#boundaries = this.#boundaries.map((entry, position) =>
      position === index
        ? { ...entry, text: details.text.trim(), expectedResult: (details.expectedResult ?? "").trim() }
        : entry,
    );
    this.#publish();
  }

  #editState(): EditState {
    return { boundaries: [...this.#boundaries], revisions: new Map(this.#revisions) };
  }

  get canUndo(): boolean {
    return this.#undoable.length > 0;
  }

  get canRedo(): boolean {
    return this.#redoable.length > 0;
  }

  undo(): void {
    this.#exchange(this.#undoable, this.#redoable);
  }

  redo(): void {
    this.#exchange(this.#redoable, this.#undoable);
  }

  #exchange(from: EditState[], to: EditState[]): void {
    const state = from.pop();
    if (state === undefined) return;
    to.push(this.#editState());
    this.#boundaries = [...state.boundaries];
    this.#revisions = new Map(state.revisions);
    this.#publish();
  }

  get recordingId(): string {
    return this.#recoveredFrom ?? this.sessionId;
  }

  get recovered(): boolean {
    return this.#recoveredFrom !== null;
  }

  restore(checkpoint: RecordingCheckpoint): void {
    if (this.#mode === "recording" || this.#mode === "paused") {
      throw new Error("Finish or cancel the recording in progress first.");
    }
    this.#events = [];
    this.#forgetEdits();
    this.#restored = checkpoint.steps;
    this.#boundaries = [...checkpoint.boundaries];
    this.#confirmedThrough = checkpoint.boundaries.at(-1)?.to ?? 0;
    this.#ordinal = this.#confirmedThrough;
    this.#recoveredFrom = checkpoint.sessionId;
    this.#kind = checkpoint.kind;
    this.#edit = checkpoint.edit;
    this.#startPath = checkpoint.startPath ?? undefined;
    this.#recorded = true;
    this.#gapFlagged = false;
    this.#mode = "paused";
    this.#pauseReason = "This recording was recovered for review.";
    this.#publish();
  }

  async flushPendingEdits(page: Page | null): Promise<void> {
    await bridgeFor(page)?.callEverywhere("__atomyFlush");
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
      sessionId: this.recordingId,
      kind: this.#kind,
      startPath: this.#startPath ?? null,
      boundaries: this.#boundaries.map((boundary) => ({ ...boundary })),
      steps: this.#reduce(confirmed),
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
    this.#reviewing = false;
    this.#publish();
  }

  /** REC-03: operations captured since the last confirmed boundary. */
  get pendingOperations(): number {
    return this.operations("pending").filter((operation) => operation.key !== 0).length;
  }

  get boundaries(): readonly RecordedBoundary[] {
    return [...this.#boundaries];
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

    if (result.event.type === "check" || result.event.type === "credential-request" || result.event.type === "screenshot") {
      this.#rejected.push("privileged-field");
      this.#publish();
      return;
    }
    if (result.event.type === "pick") {
      this.#acknowledged = result.event.sequence;
      for (const listener of this.#pickListeners) listener(result.event);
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
    // Redirects arrive immediately after the navigation they continue, so they are
    // its result and never an operation of their own.
    if (since !== null && this.#now() - since <= REDIRECT_WINDOW_MS) return "caused";
    const kind = this.#causeAvailable ? "caused" : "deliberate";
    this.#causeAvailable = false;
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
    await bridgeFor(page)?.call("__atomyControllerFill", true);
    try {
      await apply();
    } finally {
      await bridgeFor(page)?.call("__atomyControllerFilled", selector);
      await bridgeFor(page)?.call("__atomyControllerFill", false);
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
    request: { referenceId: string; site: string; role: CredentialRole },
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

    const asked = this.#pendingCredential;
    if (asked === null) throw new CredentialRefused("No field is waiting for a saved value.");
    const fieldName = asked.field === "" ? "this field" : asked.field;
    const pickAgain = `The page changed after you chose ${fieldName}, so nothing was filled. Ctrl+click the field again.`;
    if ((await bridgeFor(page)?.call<string>("__atomyDocumentId")) !== asked.documentId) {
      this.cancelCredentialRequest();
      throw new CredentialRefused(pickAgain);
    }

    const locator = page.mainFrame().locator(asked.selector);
    const count = await locator.count();
    if (count !== 1) throw new CredentialRefused(pickAgain);
    const control = await locator.elementHandle();
    if (control === null) throw new CredentialRefused(pickAgain);
    if (!(await control.isEditable())) {
      throw new CredentialRefused(`${fieldName} cannot be filled right now.`);
    }

    const describe = await control.evaluate((node) => {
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
    if (page.mainFrame().url() !== url) throw new CredentialRefused(pickAgain);

    await this.#applyWithoutCapture(page, asked.selector, () => control.fill(value));
    this.#pendingCredential = null;

    if (this.#mode === "recording") {
      this.#dropReplacedTyping(asked, describe.tag);
      this.#ordinal += 1;
      this.#events.push({
        sessionId: this.sessionId,
        documentId: `fill:${asked.selector}`,
        frameUrl: url,
        sequence: this.#ordinal,
        type: "input-commit",
        target: {
          tag: describe.tag,
          label: describe.label === "" ? asked.field : describe.label,
          inputType: describe.type,
          matchCount: 1,
        },
        sensitive: true,
        credential: request.referenceId,
      });
    }
    this.#publish();
  }

  #dropReplacedTyping(asked: PendingCredential, tag: string): void {
    const lastOther = this.#events.findLastIndex(
      (event) => event.type !== "input-commit" && !(event.type === "click" && event.target?.tag === tag),
    );
    const replaced = (event: RecorderEvent, index: number): boolean =>
      index > lastOther &&
      event.sequence > this.#confirmedThrough &&
      (isTyped(event) || event.type === "click") &&
      event.target?.tag === tag &&
      (event.target.label ?? event.target.name ?? "") === asked.field &&
      (event.target.inputType ?? "text") === asked.inputType;
    this.#events = this.#events.filter((event, index) => !replaced(event, index));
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

      const describe = await locator.evaluate((node) => {
        const element = node as HTMLInputElement;
        const label =
          element.getAttribute("aria-label") ??
          (element.id !== ""
            ? (document.querySelector(`label[for="${CSS.escape(element.id)}"]`)?.textContent ?? "")
            : "");
        return { tag: element.tagName.toLowerCase(), label: label.trim(), type: element.type };
      });

      await this.#applyWithoutCapture(page, mapping.selector, async () => {
        await locator.fill(value);
        if (this.#mode !== "recording") return;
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
      });
    }
    this.#publish();
  }

  /** Credential-bound fills carry an alias, so the step is portable (FORM-05). */
  aliasFor(mapping: FillMapping): string {
    return `{credential: ${mapping.credential}}`;
  }
}
