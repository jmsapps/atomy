import type { ActionName, NewStep, StepTarget } from "./case-draft.js";
import type { ScreenshotCheckpoint } from "./screenshots.js";

export type RecorderEventType =
  | "click"
  | "input-commit"
  | "change"
  | "key-commit"
  | "navigate"
  | "pick"
  /** Interaction observed while capture is paused: identity only, never content. */
  | "gap"
  /** REC-03: a reviewed gap that becomes a manual step in the case. */
  | "manual-gap"
  /** SHOT-01: a one-click evidence checkpoint. */
  | "screenshot";

export interface SerializedTarget {
  readonly role?: string;
  readonly name?: string;
  readonly label?: string;
  readonly tag: string;
  readonly inputType?: string;
  /** How many elements the proposed locator matches right now (REC-02). */
  readonly matchCount: number;
  readonly fragile?: boolean;
}

/**
 * GUI-07 / REC-05: every event carries session, document, frame and sequence
 * identity so stale and duplicate deliveries can be rejected on arrival.
 */
export interface RecorderEvent {
  readonly sessionId: string;
  readonly documentId: string;
  readonly frameUrl: string;
  readonly sequence: number;
  readonly type: RecorderEventType;
  readonly target?: SerializedTarget;
  /** Absent whenever the source is sensitive — never redacted after the fact. */
  readonly value?: string;
  readonly checked?: boolean;
  readonly key?: string;
  readonly url?: string;
  /** True when the source control holds a credential; no value is ever attached. */
  readonly sensitive?: boolean;
  /** The confirmed FORM-05 alias this fill binds to, when the controller applied it. */
  readonly credential?: "qa.username" | "qa.password";
  /** True when the controller applied this edit, so its value is already confirmed. */
  readonly confirmed?: boolean;
  /**
   * REC-05. "initial" is the navigation that opened the recording, "caused" is a
   * navigation that resulted from a recorded gesture, "deliberate" is a URL the QA
   * analyst typed. Only the last of those becomes a step of its own.
   */
  readonly navigationKind?: "initial" | "caused" | "deliberate";
  /** Present on a screenshot event. */
  readonly checkpoint?: ScreenshotCheckpoint;
}

export type RejectionReason =
  | "malformed"
  | "stale-session"
  | "stale-document"
  | "duplicate"
  | "out-of-order"
  | "unapproved-origin";

export interface Accepted {
  readonly ok: true;
  readonly event: RecorderEvent;
}

export interface Rejected {
  readonly ok: false;
  readonly reason: RejectionReason;
}

export type Admission = Accepted | Rejected;

const EVENT_TYPES = new Set<string>([
  "click",
  "input-commit",
  "change",
  "key-commit",
  "navigate",
  "pick",
  "gap",
  "manual-gap",
  "screenshot",
]);

function isTarget(raw: unknown): raw is SerializedTarget {
  if (typeof raw !== "object" || raw === null) return false;
  const record = raw as Record<string, unknown>;
  return typeof record["tag"] === "string" && typeof record["matchCount"] === "number";
}

/** Validates the narrow binding payload before anything else sees it (GUI-07). */
export function parseRecorderEvent(raw: unknown): RecorderEvent | null {
  if (typeof raw !== "object" || raw === null) return null;
  const record = raw as Record<string, unknown>;

  const sessionId = record["sessionId"];
  const documentId = record["documentId"];
  const frameUrl = record["frameUrl"];
  const sequence = record["sequence"];
  const type = record["type"];

  if (typeof sessionId !== "string" || sessionId === "") return null;
  if (typeof documentId !== "string" || documentId === "") return null;
  if (typeof frameUrl !== "string" || frameUrl === "") return null;
  if (typeof sequence !== "number" || !Number.isInteger(sequence) || sequence < 0) return null;
  if (typeof type !== "string" || !EVENT_TYPES.has(type)) return null;
  if (record["target"] !== undefined && !isTarget(record["target"])) return null;

  const sensitive = record["sensitive"] === true;
  const value = record["value"];

  const event: RecorderEvent = {
    sessionId,
    documentId,
    frameUrl,
    sequence,
    type: type as RecorderEventType,
    ...(record["target"] === undefined ? {} : { target: record["target"] as SerializedTarget }),
    // A sensitive source never carries a value, whatever the page claimed to send.
    ...(sensitive || typeof value !== "string" ? {} : { value }),
    ...(typeof record["checked"] === "boolean" ? { checked: record["checked"] } : {}),
    ...(typeof record["key"] === "string" ? { key: record["key"] } : {}),
    ...(typeof record["url"] === "string" ? { url: record["url"] } : {}),
    ...(sensitive ? { sensitive: true } : {}),
    ...(record["confirmed"] === true ? { confirmed: true } : {}),
    ...(typeof record["checkpoint"] === "object" && record["checkpoint"] !== null
      ? { checkpoint: record["checkpoint"] as ScreenshotCheckpoint }
      : {}),
    ...(record["credential"] === "qa.username" || record["credential"] === "qa.password"
      ? { credential: record["credential"] }
      : {}),
    ...(record["navigationKind"] === "initial" ||
    record["navigationKind"] === "caused" ||
    record["navigationKind"] === "deliberate"
      ? { navigationKind: record["navigationKind"] }
      : {}),
  };
  return event;
}

export interface AdmissionState {
  readonly sessionId: string;
  readonly approvedOrigins: readonly string[];
  /** Highest accepted sequence per document, for deduplication across reconnects. */
  readonly seen: Map<string, number>;
}

export function createAdmissionState(
  sessionId: string,
  approvedOrigins: readonly string[],
): AdmissionState {
  return { sessionId, approvedOrigins, seen: new Map() };
}

/** GUI-07: deduplicate on reconnect, and reject stale or unapproved deliveries. */
export function admit(state: AdmissionState, raw: unknown): Admission {
  const event = parseRecorderEvent(raw);
  if (event === null) return { ok: false, reason: "malformed" };
  if (event.sessionId !== state.sessionId) return { ok: false, reason: "stale-session" };

  let origin: string;
  try {
    origin = new URL(event.frameUrl).origin;
  } catch {
    return { ok: false, reason: "malformed" };
  }
  if (!state.approvedOrigins.includes(origin)) return { ok: false, reason: "unapproved-origin" };

  const highest = state.seen.get(event.documentId);
  if (highest !== undefined && event.sequence <= highest) {
    return { ok: false, reason: event.sequence === highest ? "duplicate" : "out-of-order" };
  }
  state.seen.set(event.documentId, event.sequence);
  return { ok: true, event };
}

export function forgetDocument(state: AdmissionState, documentId: string): void {
  state.seen.delete(documentId);
}

const ACTION_FOR: Partial<Record<RecorderEventType, ActionName>> = {
  click: "click",
  "input-commit": "fill",
  navigate: "goto",
};

export function targetOf(event: RecorderEvent): StepTarget | undefined {
  const target = event.target;
  if (target === undefined) return undefined;
  return {
    ...(target.role === undefined ? {} : { role: target.role }),
    ...(target.name === undefined ? {} : { name: target.name }),
    ...(target.label === undefined ? {} : { label: target.label }),
  };
}

/** Turns one admitted event into the step it proposes, or nothing. */
export function stepForEvent(event: RecorderEvent): NewStep | null {
  const target = targetOf(event);

  switch (event.type) {
    case "navigate":
      return { kind: "action", action: "goto", value: event.url ?? "/" };
    case "click":
      return {
        kind: "action",
        action: "click",
        ...(target === undefined ? {} : { target }),
        ...(event.target !== undefined && event.target.matchCount > 1 ? { ambiguous: true } : {}),
      };
    case "input-commit":
      return {
        kind: "action",
        action: "fill",
        ...(target === undefined ? {} : { target }),
        ...(event.target !== undefined && event.target.matchCount > 1 ? { ambiguous: true } : {}),
        // A credential binds by alias; its text never reaches the draft (DATA-03).
        value:
          event.credential !== undefined
            ? `{credential: ${event.credential}}`
            : event.sensitive === true
              ? "{credential: qa.password}"
              : (event.value ?? ""),
        // FORM-04: text typed straight into the page is captured unconfirmed.
        ...(event.credential === undefined && event.sensitive !== true && event.confirmed !== true
          ? { unresolved: true }
          : {}),
      };
    case "change": {
      if (event.target?.inputType === "checkbox" || event.target?.inputType === "radio") {
        return {
          kind: "action",
          action: event.checked === false ? "uncheck" : "check",
          ...(target === undefined ? {} : { target }),
        };
      }
      return {
        kind: "action",
        action: "select",
        ...(target === undefined ? {} : { target }),
        value: event.value ?? "",
      };
    }
    case "key-commit":
      return { kind: "action", action: "press", value: event.key ?? "Enter" };
    case "screenshot":
      return {
        kind: "screenshot",
        caption: event.checkpoint?.caption ?? "the current view",
        ...(event.checkpoint === undefined ? {} : { checkpoint: event.checkpoint }),
      };
    case "manual-gap":
      return {
        kind: "manual",
        description: `Performed by hand: ${event.value ?? "capture was paused"}`,
      };
    case "pick":
    case "gap":
      return null;
    default:
      return null;
  }
}

export { ACTION_FOR };
