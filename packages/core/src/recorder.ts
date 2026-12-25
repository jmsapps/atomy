import type { ActionName, AssertOperator, NewStep, StepTarget } from "./case-draft.js";
import type { BlockBinding } from "./blocks.js";
import { ASSERT_PROPERTIES, OPERATORS_BY_PROPERTY, type AssertProperty } from "./assertions.js";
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
  | "screenshot"
  /** CRED-01: the analyst asked for a saved value at a control. */
  | "credential-request"
  /** CHECK-01: a check the analyst confirmed in the element menu. */
  | "check"
  /** PROJ-05: a block the controller executed at the live page and recorded once. */
  | "block-insert";

export interface SerializedTarget {
  readonly role?: string;
  readonly name?: string;
  readonly label?: string;
  readonly tag: string;
  readonly inputType?: string;
  /** How many elements the proposed locator matches right now (REC-02). */
  readonly matchCount: number;
  readonly fragile?: boolean;
  readonly within?: readonly StepTarget[];
}

export interface PickObservation {
  readonly text: string;
  readonly selector?: string;
  readonly fillable: boolean;
  readonly sensitive: boolean;
  readonly options?: readonly string[];
  readonly state?: "checked" | "unchecked" | "enabled" | "disabled";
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
  /** The confirmed reference this fill binds to, when the controller applied it. */
  readonly credential?: string;
  /**
   * CRED-01: the analyst asked for a saved value at this control. It is a selection,
   * never a binding: the page proposes where, and the prompt that follows lives in
   * the manager, outside the target document.
   */
  readonly requestMode?: "use" | "create";
  readonly selector?: string;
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
  /** CHECK-01: present on a confirmed check. */
  readonly operator?: AssertOperator;
  readonly property?: AssertProperty;
  readonly expected?: string;
  /** CHECK-01: compare a dropdown's options in the order they are offered. */
  readonly requireOrder?: boolean;
  readonly scope?: StepTarget;
  readonly timeoutMs?: number;
  readonly observed?: PickObservation;
  /**
   * PROJ-05: the block this operation stands for. Only the controller writes it,
   * after the block ran at the live page, so a document can never claim one.
   */
  readonly block?: BlockBinding;
  readonly bindings?: Readonly<Record<string, string>>;
  readonly occurrenceId?: string;
  /** PROJ-05: the wording saved with the block, offered at Save Step. */
  readonly wording?: string;
}

export type RejectionReason =
  | "malformed"
  | "stale-session"
  | "stale-document"
  | "duplicate"
  | "out-of-order"
  | "unapproved-origin"
  | "forged-frame"
  | "privileged-field";

/**
 * CRED-02: what the controller observed about the delivery itself. These facts come
 * from Playwright, never from the payload, so a page cannot describe itself.
 */
export interface EventSource {
  readonly frameUrl: string;
  readonly mainFrame: boolean;
  /** False once the controller has moved on from the page that sent this. */
  readonly current: boolean;
}

export interface Accepted {
  readonly ok: true;
  readonly event: RecorderEvent;
}

export interface Rejected {
  readonly ok: false;
  readonly reason: RejectionReason;
}

export type Admission = Accepted | Rejected;

const CHECK_OPERATORS = new Set<string>(Object.values(OPERATORS_BY_PROPERTY).flat());
const CHECK_PROPERTIES = new Set<string>(ASSERT_PROPERTIES);

const EVENT_TYPES = new Set<string>([
  "check",
  "click",
  "input-commit",
  "change",
  "key-commit",
  "navigate",
  "pick",
  "credential-request",
  "gap",
  "manual-gap",
  "screenshot",
]);

function isTarget(raw: unknown): raw is SerializedTarget {
  if (typeof raw !== "object" || raw === null) return false;
  const record = raw as Record<string, unknown>;
  return typeof record["tag"] === "string" && typeof record["matchCount"] === "number";
}

function parseObservation(raw: unknown): PickObservation | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const record = raw as Record<string, unknown>;
  const sensitive = record["sensitive"] === true;
  const options = record["options"];
  const state = record["state"];
  return {
    text: sensitive || typeof record["text"] !== "string" ? "" : record["text"].slice(0, 500),
    fillable: record["fillable"] === true,
    sensitive,
    ...(typeof record["selector"] === "string" ? { selector: record["selector"] } : {}),
    ...(Array.isArray(options)
      ? { options: options.filter((option): option is string => typeof option === "string").slice(0, 500) }
      : {}),
    ...(state === "checked" || state === "unchecked" || state === "enabled" || state === "disabled"
      ? { state }
      : {}),
  };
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
  const operator = record["operator"];
  const property = record["property"];

  if (operator !== undefined && !CHECK_OPERATORS.has(operator as string)) return null;
  if (property !== undefined && !CHECK_PROPERTIES.has(property as string)) return null;

  const requestMode = record["requestMode"];
  const selector = record["selector"];
  if (requestMode !== undefined && requestMode !== "use" && requestMode !== "create") return null;
  if (selector !== undefined && typeof selector !== "string") return null;
  if (type === "credential-request" && (requestMode === undefined || selector === undefined)) {
    return null;
  }

  // CRED-02: a binding, a confirmation and a checkpoint are the controller's to
  // record. A page claiming any of them is proposing a privileged edit, not an
  // interaction, so the whole delivery is refused rather than quietly stripped.
  if (
    record["credential"] !== undefined ||
    record["confirmed"] !== undefined ||
    record["checkpoint"] !== undefined
  ) {
    return null;
  }

  const observed = type === "pick" ? parseObservation(record["observed"]) : undefined;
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
    ...(requestMode === undefined ? {} : { requestMode }),
    ...(selector === undefined ? {} : { selector: selector as string }),
    ...(typeof record["key"] === "string" ? { key: record["key"] } : {}),
    ...(typeof record["url"] === "string" ? { url: record["url"] } : {}),
    ...(operator === undefined ? {} : { operator: operator as AssertOperator }),
    ...(property === undefined ? {} : { property: property as AssertProperty }),
    ...(typeof record["expected"] === "string" ? { expected: record["expected"] } : {}),
    ...(record["requireOrder"] === true ? { requireOrder: true } : {}),
    ...(sensitive ? { sensitive: true } : {}),
    ...(observed === undefined ? {} : { observed }),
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

function originOf(url: string): string | null {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

/**
 * GUI-07 / CRED-02: deduplicate on reconnect and reject stale or unapproved
 * deliveries. When the controller supplies what it actually observed, that is what
 * decides: the payload's own account of its frame has to agree with it.
 */
export function admit(state: AdmissionState, raw: unknown, source?: EventSource): Admission {
  const privileged =
    typeof raw === "object" &&
    raw !== null &&
    ((raw as Record<string, unknown>)["credential"] !== undefined ||
      (raw as Record<string, unknown>)["confirmed"] !== undefined ||
      (raw as Record<string, unknown>)["checkpoint"] !== undefined);

  const event = parseRecorderEvent(raw);
  if (event === null) return { ok: false, reason: privileged ? "privileged-field" : "malformed" };
  if (event.sessionId !== state.sessionId) return { ok: false, reason: "stale-session" };

  if (source !== undefined && !source.current) return { ok: false, reason: "stale-document" };

  const claimed = originOf(event.frameUrl);
  if (claimed === null) return { ok: false, reason: "malformed" };

  const origin = source === undefined ? claimed : originOf(source.frameUrl);
  if (origin === null) return { ok: false, reason: "malformed" };
  if (!state.approvedOrigins.includes(origin)) return { ok: false, reason: "unapproved-origin" };
  if (source !== undefined && (claimed !== origin || !source.mainFrame)) {
    return { ok: false, reason: "forged-frame" };
  }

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
    // CHECK-01: a check the analyst confirmed in the element menu. It names a
    // target, an operator and an expectation, and carries nothing privileged.
    case "check":
      return {
        kind: "assert",
        ...(target === undefined ? {} : { target }),
        ...(event.target !== undefined && event.target.matchCount > 1 && event.property !== "count"
          ? { ambiguous: true }
          : {}),
        ...(event.scope === undefined ? {} : { scope: event.scope }),
        ...(event.timeoutMs === undefined ? {} : { timeoutMs: event.timeoutMs }),
        operator: event.operator ?? "visible",
        property: event.property ?? "visibility",
        ...(event.expected === undefined ? {} : { expected: event.expected }),
        ...(event.requireOrder === true ? { requireOrder: true } : {}),
      };
    // PROJ-05: one reference stands for everything the block did, bound as it ran.
    case "block-insert":
      return event.block === undefined
        ? null
        : {
            kind: "block",
            blockRef: event.block,
            ...(event.bindings === undefined ? {} : { bindings: event.bindings }),
            ...(event.occurrenceId === undefined ? {} : { occurrenceId: event.occurrenceId }),
          };
    case "pick":
    case "gap":
      return null;
    default:
      return null;
  }
}

export { ACTION_FOR };
