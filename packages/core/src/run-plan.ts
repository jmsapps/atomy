import type { Step } from "./case-draft.js";
import type { CaseDefinition } from "./definition.js";
import { instructionFor } from "./case-draft.js";
import { validateAssertion } from "./assertions.js";
import { expandCase, type BlockResolver } from "./blocks.js";
import { applyRow, type DatasetRow } from "./datasets.js";

export interface PlannedStep {
  readonly occurrence: string;
  readonly sectionId: string;
  readonly stepId: string;
  readonly step: Step;
  readonly instruction: string;
  readonly required: boolean;
}

/** RUN-01: the frozen plan a run executes. Nothing here can change mid-run. */
/** EDIT-04: run everything, run through one step, or replay one section. */
export interface RunRange {
  readonly throughStepId?: string;
  readonly sectionId?: string;
}

export interface RunPlan {
  readonly caseUuid: string;
  /** BLK-04: the dataset row this plan was frozen against, if any. */
  readonly datasetRowId: string | null;
  readonly tcid: string;
  readonly caseName: string;
  readonly revisionId: string;
  readonly baseUrl: string;
  readonly environmentLabel: string;
  readonly steps: readonly PlannedStep[];
  readonly requiredCredentials: readonly string[];
  /** EDIT-04: a partial range is diagnostic and can never be a full pass. */
  readonly diagnostic: boolean;
  /** Steps that run only to reach the range, in the order they will run. */
  readonly setupStepIds: readonly string[];
  /** EDIT-04: setup actions whose replay repeats something the application did. */
  readonly repeatedSubmissions: readonly { stepId: string; instruction: string }[];
  /** NAV-01: the origins this run may reach, frozen with everything else. */
  readonly approvedOrigins: readonly string[];
}

/**
 * NAV-01: the origins a plan resolves to — the destination it runs against and
 * every absolute destination it navigates to on purpose, plus whatever the
 * project has approved. Anything else reached during execution is unexpected.
 */
export function planOrigins(
  baseUrl: string,
  steps: readonly PlannedStep[],
  approved: readonly string[] = [],
): readonly string[] {
  const origins = new Set<string>();
  const add = (value: string): void => {
    try {
      const parsed = new URL(value);
      if (parsed.protocol === "http:" || parsed.protocol === "https:") origins.add(parsed.origin);
    } catch {
      /* not an absolute destination */
    }
  };

  add(baseUrl);
  for (const value of approved) add(value);
  for (const planned of steps) {
    const step = planned.step;
    if (step.kind === "action" && step.action === "goto" && step.value !== undefined) {
      add(step.value);
    }
  }
  return [...origins];
}

const CREDENTIAL_REFERENCE = /\{credential:\s*([^}]+)\}/g;

export const RUNNABLE_ACTIONS = new Set([
  "goto",
  "fill",
  "click",
  "select",
  "check",
  "uncheck",
  "press",
  "scrollUntil",
]);

function credentialsIn(steps: readonly Step[]): readonly string[] {
  const found = new Set<string>();
  for (const step of steps) {
    for (const match of (step.value ?? "").matchAll(CREDENTIAL_REFERENCE)) {
      const alias = match[1]?.trim();
      if (alias !== undefined && alias !== "") found.add(alias);
    }
  }
  return [...found].sort();
}

/**
 * RUN-01: freeze the selected revision into a plan. Disabled steps are dropped here,
 * so an edit made after this point cannot change what the run does.
 */
const SUBMIT_LIKE = /sign in|log ?in|submit|save|create|delete|confirm|pay|send/i;

export function freezePlan(
  definition: CaseDefinition,
  options: {
    baseUrl: string;
    environmentLabel?: string;
    range?: RunRange;
    /** DATA-04: supplied when the case references shared blocks. */
    resolveBlock?: BlockResolver;
    /** RUN-01: the row this plan is frozen against. */
    row?: DatasetRow;
    /** NAV-01: origins this project has approved beyond the ones the case names. */
    approvedOrigins?: readonly string[];
  },
): RunPlan {
  const row = options.row;
  const enabledSections = new Set(
    definition.sections.filter((section) => section.enabled !== false).map((section) => section.id),
  );

  // DATA-04: references expand here, so everything downstream sees one flat list.
  const all: PlannedStep[] = expandCase(definition, options.resolveBlock ?? (() => null))
    .filter((entry) => enabledSections.has(entry.sectionId) && entry.step.enabled !== false)
    .map((entry) => {
      // RUN-01: the row's values are folded in here, once, before anything runs.
      const step = row === undefined ? entry.step : applyRow(entry.step, row);
      return {
      occurrence: row === undefined ? entry.occurrence : `${entry.occurrence}#${row.id}`,
      sectionId: entry.sectionId,
      stepId: entry.occurrenceId === null ? entry.step.id : `${entry.occurrenceId}/${entry.step.id}`,
      step,
      instruction: instructionFor(step),
      // Manual steps are gaps, not required executable work (RUN-05).
      required: entry.step.kind !== "manual",
      };
    });

  const range = options.range;
  let steps = all;
  let setup: readonly PlannedStep[] = [];
  let diagnostic = false;

  if (range?.throughStepId !== undefined) {
    const end = all.findIndex((planned) => planned.stepId === range.throughStepId);
    steps = end === -1 ? all : all.slice(0, end + 1);
    diagnostic = steps.length !== all.length;
    // Everything before the chosen step runs only to reach it.
    setup = steps.slice(0, Math.max(steps.length - 1, 0));
  } else if (range?.sectionId !== undefined) {
    const first = all.findIndex((planned) => planned.sectionId === range.sectionId);
    const chosen = all.filter((planned) => planned.sectionId === range.sectionId);
    // EDIT-04: a section replays with its preceding setup.
    setup = first === -1 ? [] : all.slice(0, first);
    steps = [...setup, ...chosen];
    diagnostic = steps.length !== all.length || chosen.length !== all.length;
  }

  const repeatedSubmissions = setup
    .filter(
      (planned) =>
        planned.step.kind === "action" &&
        planned.step.action === "click" &&
        SUBMIT_LIKE.test(planned.step.target?.name ?? planned.step.target?.label ?? ""),
    )
    .map((planned) => ({ stepId: planned.stepId, instruction: planned.instruction }));

  return {
    diagnostic,
    datasetRowId: row?.id ?? null,
    setupStepIds: setup.map((planned) => planned.stepId),
    repeatedSubmissions,
    caseUuid: definition.uuid,
    tcid: definition.id,
    caseName: definition.name,
    revisionId: definition.revisionId,
    baseUrl: options.baseUrl,
    environmentLabel: options.environmentLabel ?? "Local",
    steps,
    requiredCredentials: credentialsIn(steps.map((planned) => planned.step)),
    approvedOrigins: planOrigins(options.baseUrl, steps, options.approvedOrigins ?? []),
  };
}

/**
 * NAV-01: the destination a saved case carries itself, read before anything is
 * frozen. A case that opens an absolute page owns where it runs, so it needs no
 * open browser window to supply one.
 */
export function startingOrigin(definition: CaseDefinition): string | null {
  for (const section of definition.sections) {
    if (section.enabled === false) continue;
    for (const step of section.steps) {
      if (step.enabled === false) continue;
      if (step.kind !== "action" || step.action !== "goto") continue;
      const value = (step.value ?? "").trim();
      if (value === "") continue;
      try {
        const parsed = new URL(value);
        if (parsed.protocol === "http:" || parsed.protocol === "https:") return parsed.origin;
      } catch {
        return null;
      }
      return null;
    }
  }
  return null;
}

export type BlockerKind =
  | "missing-credential"
  | "unsupported-action"
  | "unsupported-kind"
  | "invalid-base-url"
  | "invalid-check"
  | "ambiguous-target"
  | "needs-destination"
  | "no-steps";

export interface RunBlocker {
  readonly kind: BlockerKind;
  readonly detail: string;
  readonly stepId?: string;
}

/** NAV-01: an operation that needs a page open in front of it. */
const BROWSER_KINDS = new Set(["action", "assert", "screenshot"]);

/**
 * NAV-01: once blocks and the chosen row are resolved, the first operation that
 * needs a browser has to reach an absolute http(s) destination. A new recording
 * carries its own; §8.2 lets a legacy relative start resolve against the
 * destination saved for the run. A case that can reach neither is flagged Needs
 * destination before any browser is launched, and stays editable and documentable.
 * A manual-only case needs no destination at all.
 */
function destinationBlockers(plan: RunPlan): readonly RunBlocker[] {
  const first = plan.steps.find((planned) => BROWSER_KINDS.has(planned.step.kind));
  if (first === undefined) return [];

  const step = first.step;
  const opens = step.kind === "action" && step.action === "goto";
  if (!opens) {
    return [
      {
        kind: "needs-destination",
        detail: "Needs destination: this case starts without opening a page",
        stepId: step.id,
      },
    ];
  }

  const value = (step.value ?? "").trim();
  if (value === "") {
    return [
      { kind: "needs-destination", detail: "Needs destination: no start page", stepId: step.id },
    ];
  }

  const relative = value.startsWith("/");
  if (relative) {
    // §8.2: a saved destination supplies the origin a legacy relative start needs.
    // An unusable one is already reported as an invalid destination.
    return [];
  }

  if (!/^https?:\/\//i.test(value)) {
    return [
      {
        kind: "needs-destination",
        detail: `Needs destination: ${value} is not an absolute http(s) destination`,
        stepId: step.id,
      },
    ];
  }

  try {
    const parsed = new URL(value);
    if (parsed.username !== "" || parsed.password !== "") {
      return [
        {
          kind: "needs-destination",
          detail: "Needs destination: the start page carries embedded credentials",
          stepId: step.id,
        },
      ];
    }
  } catch {
    return [
      {
        kind: "needs-destination",
        detail: `Needs destination: ${value} could not be understood`,
        stepId: step.id,
      },
    ];
  }

  return [];
}

/**
 * RUN-01: validate capabilities, destination and required aliases before a browser is
 * launched. A blocked plan never starts.
 */
export function preflight(
  plan: RunPlan,
  available: { credentials: readonly string[] },
): readonly RunBlocker[] {
  const blockers: RunBlocker[] = [];

  try {
    const parsed = new URL(plan.baseUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      blockers.push({ kind: "invalid-base-url", detail: `${plan.baseUrl} is not an http(s) destination` });
    }
  } catch {
    blockers.push({ kind: "invalid-base-url", detail: `${plan.baseUrl} is not a valid URL` });
  }

  if (plan.steps.length === 0) {
    blockers.push({ kind: "no-steps", detail: "the case has no enabled steps to run" });
  }

  blockers.push(...destinationBlockers(plan));

  for (const alias of plan.requiredCredentials) {
    if (!available.credentials.includes(alias)) {
      blockers.push({ kind: "missing-credential", detail: `${alias} is required but not set` });
    }
  }

  for (const planned of plan.steps) {
    const { step } = planned;
    if (step.kind === "action" && (step.action === undefined || !RUNNABLE_ACTIONS.has(step.action))) {
      blockers.push({
        kind: "unsupported-action",
        detail: `${String(step.action)} cannot be executed`,
        stepId: step.id,
      });
    }
    // REC-02: an ambiguous target must be scoped before a run can start.
    if (step.ambiguous === true && (step.scope?.name ?? "") === "") {
      blockers.push({
        kind: "ambiguous-target",
        detail: `${step.id} matched more than one element and must be scoped`,
        stepId: step.id,
      });
    }

    // AT-06: an incompatible operator or unusable pattern is caught before launch.
    if (step.kind === "assert") {
      for (const problem of validateAssertion(step)) {
        blockers.push({ kind: "invalid-check", detail: problem.message, stepId: step.id });
      }
    }
    if (step.kind === "screenshot" && step.checkpoint === undefined) {
      blockers.push({
        kind: "unsupported-kind",
        detail: "a screenshot step needs saved framing before it can run",
        stepId: step.id,
      });
    }
    if (
      step.kind !== "action" &&
      step.kind !== "assert" &&
      step.kind !== "manual" &&
      step.kind !== "screenshot"
    ) {
      blockers.push({
        kind: "unsupported-kind",
        detail: `${step.kind} steps are not executable yet`,
        stepId: step.id,
      });
    }
  }

  return blockers;
}
