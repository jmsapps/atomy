import {
  CREDENTIAL_ROLES,
  parseConnectionSource,
  type ConnectionSource,
  type CredentialRole,
  type ValueRequest,
  type VaultState,
} from "./credentials.js";

export const DOCK_EDGES = ["top", "right", "bottom", "left"] as const;
export type DockEdge = (typeof DOCK_EDGES)[number];

export const PICK_MODIFIERS = ["ctrlKey", "altKey", "metaKey"] as const;
export type PickModifier = (typeof PICK_MODIFIERS)[number];

export type RecorderActivity = "idle" | "recording" | "paused" | "preparing";

export interface Choice {
  readonly value: string;
  readonly label: string;
}

export interface StripView {
  readonly surface: "strip";
  readonly kind: "case" | "block";
  readonly kindLocked: boolean;
  readonly activity: RecorderActivity;
  readonly canSaveStep: boolean;
  readonly picking: "check" | "screenshot" | null;
  readonly dock: DockEdge;
  readonly attention: string | null;
  readonly notice: string | null;
}

export type ToastContent =
  | { readonly kind: "captured"; readonly caption: string; readonly thumbnail: string | null; readonly problem: string | null }
  | { readonly kind: "saved"; readonly title: string; readonly blocks: readonly string[]; readonly viewable: boolean }
  | { readonly kind: "offer"; readonly fields: readonly string[] }
  | { readonly kind: "stored"; readonly title: string; readonly detail: string }
  | { readonly kind: "failed"; readonly text: string };

export interface ToastView {
  readonly surface: "toast";
  readonly toast: ToastContent | null;
}

export interface OperationView {
  readonly key: number;
  readonly kind: "action" | "check" | "block" | "manual";
  readonly text: string;
  readonly screenshot: boolean;
  readonly issue: string | null;
  readonly refinements: readonly Choice[];
  readonly source: ValueSource | null;
}

export type ValueSource =
  | { readonly kind: "test-data"; readonly value: string }
  | { readonly kind: "vault"; readonly name: string }
  | { readonly kind: "unsaved" };

export interface StepSummaryView {
  readonly index: number;
  readonly text: string;
  readonly expected: string;
  readonly evidence: string;
  readonly block: string | null;
  readonly operations: readonly OperationView[];
}

export interface InsertionStopView {
  readonly name: string;
  readonly operationNumber: number;
  readonly instruction: string;
  readonly reason: string;
  readonly path: string;
}

export interface TimelineScreen {
  readonly id: "timeline";
  readonly steps: readonly StepSummaryView[];
  readonly currentNumber: number;
  readonly operations: readonly OperationView[];
  readonly reason: string | null;
  readonly gap: boolean;
  readonly picking: boolean;
  readonly confirmingCancel: boolean;
  readonly canInsert: boolean;
}

export interface RecoverableView {
  readonly sessionId: string;
  readonly label: string;
  readonly detail: string;
}

export interface CheckScreen {
  readonly id: "check";
  readonly targetName: string;
  readonly targetTitle: string;
  readonly matchCount: number;
  readonly properties: readonly Choice[];
  readonly property: string;
  readonly operators: readonly Choice[];
  readonly operator: string;
  readonly expectedLabel: string | null;
  readonly expected: string;
  readonly options: readonly { readonly label: string; readonly checked: boolean }[] | null;
  readonly requireOrder: boolean;
  readonly instruction: string;
  readonly screenshot: { readonly on: boolean; readonly fullPage: boolean; readonly note: string };
  readonly timeoutSeconds: string;
  readonly refinements: readonly Choice[];
  readonly within: string;
  readonly problem: string | null;
  readonly canAdd: boolean;
  readonly savedValues: boolean;
}

export interface InsertScreen {
  readonly id: "insert";
  readonly query: string;
  readonly blocks: readonly { readonly uuid: string; readonly name: string; readonly steps: string }[];
  readonly selected: string | null;
  readonly inputs: readonly {
    readonly name: string;
    readonly label: string;
    readonly required: boolean;
    readonly value: string;
    readonly choices: readonly Choice[] | null;
  }[];
}

export interface CredentialScreen {
  readonly id: "credential";
  readonly mode: "use" | "create";
  readonly purpose: "fill" | "link" | "restore";
  readonly neededBy: string | null;
  readonly project: string;
  readonly site: string;
  readonly field: string;
  readonly role: CredentialRole;
  readonly name: string;
  readonly typed: string;
  readonly choices: readonly Choice[];
  readonly vault: { readonly state: VaultState; readonly reason: string | null };
  readonly busy: boolean;
}

export interface ConnectScreen {
  readonly id: "connect";
  readonly note: string;
  readonly requests: readonly ValueRequest[];
  readonly vault: { readonly state: VaultState; readonly reason: string | null };
  readonly busy: boolean;
}

export interface ConnectionAnswer {
  readonly key: string;
  readonly source: ConnectionSource;
}

export interface StepScreen {
  readonly id: "step";
  readonly number: number;
  readonly editing: boolean;
  readonly counts: string;
  readonly details: readonly string[];
  readonly text: string;
  readonly expected: string;
  readonly actions: readonly OperationView[];
  readonly checks: readonly OperationView[];
  readonly captions: readonly { readonly key: number; readonly text: string }[];
  readonly block: {
    readonly on: boolean;
    readonly name: string;
    readonly remedy: string | null;
  } | null;
}

export interface ReviewScreen {
  readonly id: "review";
  readonly kind: "case" | "block";
  readonly name: string;
  readonly tcid: string;
  readonly group: string;
  readonly groups: readonly Choice[];
  readonly newGroup: string;
  readonly remedy: string | null;
  readonly steps: readonly StepSummaryView[];
  readonly blockers: readonly { readonly step: number; readonly text: string }[];
  readonly ready: string | null;
  readonly missing: string | null;
  readonly saving: boolean;
  readonly canResume: boolean;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly confirmingDiscard: boolean;
}

export type PanelScreen =
  | { readonly id: "idle"; readonly recordings: readonly RecoverableView[] }
  | TimelineScreen
  | CheckScreen
  | InsertScreen
  | { readonly id: "stopped"; readonly insertion: InsertionStopView }
  | { readonly id: "preparing"; readonly label: string }
  | CredentialScreen
  | ConnectScreen
  | StepScreen
  | { readonly id: "unfinished"; readonly number: number; readonly summary: string; readonly earlier: string }
  | { readonly id: "empty" }
  | ReviewScreen;

export interface PanelView {
  readonly surface: "panel";
  readonly token: string;
  readonly acknowledged: number;
  readonly title: string;
  readonly badge: string;
  readonly kind: "case" | "block";
  readonly activity: RecorderActivity;
  readonly dock: DockEdge;
  readonly pickModifier: PickModifier;
  readonly error: string | null;
  readonly screen: PanelScreen;
}

export type RecorderView = StripView | ToastView | PanelView;

const PLAIN_CONTROLS = [
  "ready",
  "expand",
  "collapse",
  "record",
  "stop",
  "pause",
  "resume",
  "screenshot",
  "save-step",
  "escape",
  "cancel-pick",
  "dismiss-toast",
  "view-saved",
  "save-typed",
  "dismiss-offer",
] as const;

export type RecorderControl =
  | { readonly type: (typeof PLAIN_CONTROLS)[number] }
  | { readonly type: "set-kind"; readonly kind: "case" | "block" }
  | { readonly type: "resize"; readonly width: number; readonly height: number }
  | { readonly type: "visible-area"; readonly width: number; readonly height: number }
  | { readonly type: "drag"; readonly dx: number; readonly dy: number; readonly done: boolean }
  | { readonly type: "dock"; readonly edge: DockEdge }
  | { readonly type: "pick-modifier"; readonly modifier: PickModifier }
  | { readonly type: "change"; readonly token: string; readonly seq: number; readonly field: string; readonly value: string | boolean }
  | { readonly type: "act"; readonly token: string; readonly action: string; readonly key: string }
  | {
      readonly type: "save-value";
      readonly token: string;
      readonly role: CredentialRole;
      readonly name: string;
      readonly value: string;
    }
  | { readonly type: "connect-values"; readonly token: string; readonly answers: readonly ConnectionAnswer[] };

function parseAnswer(raw: unknown): ConnectionAnswer | null {
  if (typeof raw !== "object" || raw === null) return null;
  const { key, source } = raw as Record<string, unknown>;
  const parsed = parseConnectionSource(source);
  return typeof key === "string" && parsed !== null ? { key, source: parsed } : null;
}

export function parseRecorderControl(raw: string): RecorderControl | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const record = parsed as Record<string, unknown>;
  const type = record["type"];
  const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

  if ((PLAIN_CONTROLS as readonly unknown[]).includes(type)) {
    return { type: type as (typeof PLAIN_CONTROLS)[number] };
  }
  switch (type) {
    case "set-kind":
      return record["kind"] === "case" || record["kind"] === "block" ? { type, kind: record["kind"] } : null;
    case "resize":
    case "visible-area":
      return finite(record["width"]) && finite(record["height"])
        ? { type, width: record["width"], height: record["height"] }
        : null;
    case "drag":
      return finite(record["dx"]) && finite(record["dy"])
        ? { type, dx: record["dx"], dy: record["dy"], done: record["done"] === true }
        : null;
    case "dock": {
      const edge = DOCK_EDGES.find((entry) => entry === record["edge"]);
      return edge === undefined ? null : { type, edge };
    }
    case "pick-modifier": {
      const modifier = PICK_MODIFIERS.find((entry) => entry === record["modifier"]);
      return modifier === undefined ? null : { type, modifier };
    }
    case "change": {
      const { token, seq, field, value } = record;
      return typeof token === "string" && typeof field === "string" && finite(seq) &&
        (typeof value === "string" || typeof value === "boolean")
        ? { type, token, seq, field, value }
        : null;
    }
    case "act": {
      const { token, action, key } = record;
      return typeof token === "string" && typeof action === "string"
        ? { type, token, action, key: typeof key === "string" ? key : "" }
        : null;
    }
    case "save-value": {
      const { token, name, value } = record;
      const role = CREDENTIAL_ROLES.find((entry) => entry === record["role"]);
      return typeof token === "string" && typeof name === "string" && typeof value === "string" && role !== undefined
        ? { type, token, role, name, value }
        : null;
    }
    case "connect-values": {
      const { token, answers } = record;
      if (typeof token !== "string" || !Array.isArray(answers)) return null;
      const parsedAnswers = answers.map(parseAnswer);
      return parsedAnswers.includes(null) ? null : { type, token, answers: parsedAnswers as ConnectionAnswer[] };
    }
    default:
      return null;
  }
}
