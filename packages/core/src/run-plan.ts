import type { Step } from "./case-draft.js";
import type { CaseDefinition } from "./definition.js";
import { instructionFor } from "./case-draft.js";
import { validateAssertion } from "./assertions.js";
import { credentialsInBlocks, expandCase, type BlockResolver } from "./blocks.js";
import { applyRow, type DatasetRow } from "./datasets.js";
import { holdsAddress, resolveAddress } from "./addresses.js";
import { isLegacyAlias, referencesIn, siteOf } from "./credentials.js";
import { resolveSite } from "./environments.js";

export interface PlannedStep {
  readonly occurrence: string;
  readonly sectionId: string;
  readonly stepId: string;
  readonly step: Step;
  readonly instruction: string;
  readonly required: boolean;
  readonly blockRevisionIds?: readonly string[];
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
  readonly environmentId: string;
  readonly baseUrl: string;
  readonly environmentLabel: string;
  readonly steps: readonly PlannedStep[];
  readonly requiredCredentials: readonly string[];
  readonly credentialSites: Readonly<Record<string, string>>;
  /** EDIT-04: a partial range is diagnostic and can never be a full pass. */
  readonly diagnostic: boolean;
  readonly disabledChecks?: number;
  /** Steps that run only to reach the range, in the order they will run. */
  readonly setupStepIds: readonly string[];
  /** EDIT-04: setup actions whose replay repeats something the application did. */
  readonly repeatedSubmissions: readonly { stepId: string; instruction: string }[];
  /** NAV-01: the origins this run may reach, frozen with everything else. */
  readonly approvedOrigins: readonly string[];
}

function resolvedStep(step: Step, baseUrl: string): Step {
  if (!holdsAddress(step)) return step;
  const resolved = resolveAddress((step.kind === "action" ? step.value : step.expected) ?? "", baseUrl);
  if (!resolved.ok) return step;
  return step.kind === "action" ? { ...step, value: resolved.url } : { ...step, expected: resolved.url };
}

function sitesForCredentials(
  definition: CaseDefinition,
  steps: readonly Step[],
  baseUrl: string,
  resolveBlock: BlockResolver,
): Readonly<Record<string, string>> {
  const inBlocks = credentialsInBlocks(definition.sections.flatMap((section) => section.steps), resolveBlock);
  const declared = new Map([...inBlocks, ...(definition.credentials ?? [])].map(({ id, site }) => [id, resolveSite(site, baseUrl)]));
  const inferred = new Map(
    referencesIn(steps, baseUrl).flatMap(({ id, site }) => (isLegacyAlias(id) ? [] : [[id, site] as const])),
  );
  return Object.fromEntries(
    credentialsIn(steps).map((id) => [id, declared.get(id) ?? inferred.get(id) ?? siteOf(baseUrl)]),
  );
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
    environmentId?: string;
    environmentLabel?: string;
    range?: RunRange;
    /** DATA-04: supplied when the case references shared blocks. */
    resolveBlock?: BlockResolver;
    /** RUN-01: the row this plan is frozen against. */
    row?: DatasetRow;
    /** NAV-01: every site the environment allows. A step naming another site grants nothing. */
    approvedOrigins?: readonly string[];
  },
): RunPlan {
  const row = options.row;
  const enabledSections = new Set(
    definition.sections.filter((section) => section.enabled !== false).map((section) => section.id),
  );

  const resolveBlock = options.resolveBlock ?? (() => null);
  const expanded = expandCase(definition, resolveBlock);
  const disabledChecks = expanded.filter(
    (entry) =>
      entry.step.kind === "assert" &&
      (!enabledSections.has(entry.sectionId) || entry.step.enabled === false),
  ).length;

  // DATA-04: references expand here, so everything downstream sees one flat list.
  const all: PlannedStep[] = expanded
    .filter((entry) => enabledSections.has(entry.sectionId) && entry.step.enabled !== false)
    .map((entry) => {
      // RUN-01: the row's values are folded in here, once, before anything runs.
      const authored = row === undefined ? entry.step : applyRow(entry.step, row);
      return {
      occurrence: row === undefined ? entry.occurrence : `${entry.occurrence}#${row.id}`,
      sectionId: entry.sectionId,
      stepId: entry.occurrenceId === null ? entry.step.id : `${entry.occurrenceId}/${entry.step.id}`,
      step: resolvedStep(authored, options.baseUrl),
      instruction: instructionFor(authored),
      // Manual steps are gaps, not required executable work (RUN-05).
      required: entry.step.kind !== "manual",
      ...(entry.blockRevisionIds.length === 0 ? {} : { blockRevisionIds: entry.blockRevisionIds }),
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

  const requiredCredentials = credentialsIn(steps.map((planned) => planned.step));

  return {
    diagnostic,
    ...(disabledChecks === 0 ? {} : { disabledChecks }),
    datasetRowId: row?.id ?? null,
    setupStepIds: setup.map((planned) => planned.stepId),
    repeatedSubmissions,
    caseUuid: definition.uuid,
    tcid: definition.id,
    caseName: definition.name,
    revisionId: definition.revisionId,
    environmentId: options.environmentId ?? "",
    baseUrl: options.baseUrl,
    environmentLabel: options.environmentLabel ?? "",
    steps,
    requiredCredentials,
    credentialSites: sitesForCredentials(definition, all.map((planned) => planned.step), options.baseUrl, resolveBlock),
    approvedOrigins: [...new Set([options.baseUrl, ...(options.approvedOrigins ?? [])].map(siteOf))],
  };
}

export type BlockerKind =
  | "missing-credential"
  | "unsupported-action"
  | "unsupported-kind"
  | "invalid-base-url"
  | "invalid-check"
  | "ambiguous-target"
  | "needs-start-page"
  | "invalid-address"
  | "unapproved-site"
  | "invalid-position"
  | "no-steps";

export interface RunBlocker {
  readonly kind: BlockerKind;
  readonly detail: string;
  readonly stepId?: string;
}

/** NAV-01: an operation that needs a page open in front of it. */
const BROWSER_KINDS = new Set(["action", "assert"]);

function destinationBlockers(plan: RunPlan): readonly RunBlocker[] {
  const first = plan.steps.find((planned) => BROWSER_KINDS.has(planned.step.kind))?.step;
  if (first === undefined) return [];
  const opens = first.kind === "action" && first.action === "goto";
  if (opens && (first.value ?? "").trim() !== "") return [];
  return [
    {
      kind: "needs-start-page",
      detail: opens
        ? "Needs a start page: its first address is empty"
        : "Needs a start page: this case starts without opening a page",
      stepId: first.id,
    },
  ];
}

export function lacksStartPage(plan: RunPlan): boolean {
  return destinationBlockers(plan).length > 0;
}

function addressBlockers(plan: RunPlan): readonly RunBlocker[] {
  return plan.steps.flatMap(({ step }): readonly RunBlocker[] => {
    if (!holdsAddress(step)) return [];
    const opens = step.kind === "action";
    const address = ((opens ? step.value : step.expected) ?? "").trim();
    if (address === "") return [];
    const resolved = resolveAddress(address, plan.baseUrl);
    if (!resolved.ok) return [{ kind: "invalid-address", detail: `${step.id}: ${resolved.message}`, stepId: step.id }];
    if (!opens || plan.approvedOrigins.includes(resolved.origin)) return [];
    const where = plan.environmentLabel === "" ? "this environment" : plan.environmentLabel;
    return [
      {
        kind: "unapproved-site",
        detail: `${resolved.origin} is not one of the sites ${where} allows. Add it under Manage environments first.`,
        stepId: step.id,
      },
    ];
  });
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

  blockers.push(...destinationBlockers(plan), ...addressBlockers(plan));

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
    if (step.kind !== "action" && step.kind !== "assert" && step.kind !== "manual") {
      blockers.push({
        kind: "unsupported-kind",
        detail: `${step.kind} steps are not executable yet`,
        stepId: step.id,
      });
    }
  }

  return blockers;
}

/**
 * EDIT-02 / REC-04: where an authoring edit lands in the expanded case. A run range
 * is inclusive of the step it names; an edit boundary is not, so the two are
 * resolved separately and neither changes the other.
 */
export type SetupBoundary = "before" | "after" | "replace" | "append";

export interface EditPosition {
  readonly boundary: SetupBoundary;
  /** The step the edit is anchored to. Omitted only for "append". */
  readonly stepId?: string;
  /** DATA-04: the occurrence key, when a repeated reference makes stepId ambiguous. */
  readonly occurrence?: string;
}

/**
 * EDIT-02: the operations that run only to put the live page where an edit will be
 * made, resolved from the same expansion a run would freeze.
 */
export interface SetupPlan {
  readonly position: EditPosition;
  readonly caseUuid: string;
  readonly revisionId: string;
  readonly datasetRowId: string | null;
  readonly environmentId: string;
  readonly environmentLabel: string;
  readonly baseUrl: string;
  readonly approvedOrigins: readonly string[];
  readonly credentialSites: Readonly<Record<string, string>>;
  /** The operations that run, in order, before the analyst takes over. */
  readonly setup: readonly PlannedStep[];
  /** REC-04: the operations this edit replaces, in order. Empty unless replacing. */
  readonly replaced: readonly PlannedStep[];
  /** EDIT-04: setup actions whose replay repeats something the application did. */
  readonly repeatedSubmissions: readonly { stepId: string; instruction: string }[];
  readonly requiredCredentials: readonly string[];
  readonly blockers: readonly RunBlocker[];
}

/** The chain of occurrence IDs and the leaf step id, without the case and section. */
function pathOf(planned: PlannedStep): readonly string[] {
  const occurrence = planned.occurrence.split("#")[0] ?? planned.occurrence;
  return occurrence.split("/").slice(2);
}

type Anchor =
  | { readonly kind: "found"; readonly first: number; readonly last: number }
  | { readonly kind: "missing" }
  | { readonly kind: "ambiguous"; readonly matches: number };

/**
 * DATA-04: find the selected step's whole expansion. A reference resolves to every
 * operation it expands to, so a boundary either clears all of them or none. The same
 * block used twice is two anchors, and naming one by step alone is ambiguous.
 */
function anchorOf(
  all: readonly PlannedStep[],
  definition: CaseDefinition,
  position: EditPosition,
): Anchor {
  if (position.occurrence !== undefined) {
    const wanted = position.occurrence;
    const indices = all
      .map((planned, index) => ({ planned, index }))
      .filter(({ planned }) => {
        const occurrence = planned.occurrence.split("#")[0] ?? planned.occurrence;
        return occurrence === wanted || occurrence.startsWith(`${wanted}/`);
      })
      .map(({ index }) => index);
    if (indices.length === 0) return { kind: "missing" };
    return { kind: "found", first: indices[0]!, last: indices.at(-1)! };
  }

  const stepId = position.stepId;
  if (stepId === undefined) return { kind: "missing" };

  // A reference is selected by its own row, but expands under its occurrence ID.
  const written = definition.sections
    .flatMap((section) => section.steps)
    .find((step) => step.id === stepId);
  const keys = new Set([stepId]);
  if (written?.kind === "block") keys.add(written.occurrenceId ?? written.id);

  const prefixes = new Map<string, number[]>();
  for (const [index, planned] of all.entries()) {
    const path = pathOf(planned);
    const at = path.findIndex((segment) => keys.has(segment));
    if (at === -1) continue;
    const prefix = path.slice(0, at + 1).join("/");
    prefixes.set(prefix, [...(prefixes.get(prefix) ?? []), index]);
  }

  if (prefixes.size === 0) return { kind: "missing" };
  if (prefixes.size > 1) return { kind: "ambiguous", matches: prefixes.size };
  const indices = [...prefixes.values()][0]!;
  return { kind: "found", first: indices[0]!, last: indices.at(-1)! };
}

function submissionsIn(setup: readonly PlannedStep[]): readonly { stepId: string; instruction: string }[] {
  return setup
    .filter(
      (planned) =>
        planned.step.kind === "action" &&
        planned.step.action === "click" &&
        SUBMIT_LIKE.test(planned.step.target?.name ?? planned.step.target?.label ?? ""),
    )
    .map((planned) => ({ stepId: planned.stepId, instruction: planned.instruction }));
}

/**
 * EDIT-02 / REC-04: resolve the exact setup an edit position needs. "Before" and
 * "replace" stop short of the selected expansion; "after" includes all of it;
 * "append" runs the whole case. A position that cannot be resolved returns no setup
 * at all, so nothing can be executed for it.
 */
export function resolveSetup(
  definition: CaseDefinition,
  options: {
    position: EditPosition;
    baseUrl: string;
    environmentId?: string;
    environmentLabel?: string;
    resolveBlock?: BlockResolver;
    row?: DatasetRow;
    approvedOrigins?: readonly string[];
    available?: { credentials: readonly string[] };
  },
): SetupPlan {
  const { position } = options;
  const full = freezePlan(definition, {
    baseUrl: options.baseUrl,
    ...(options.environmentId === undefined ? {} : { environmentId: options.environmentId }),
    ...(options.environmentLabel === undefined ? {} : { environmentLabel: options.environmentLabel }),
    ...(options.resolveBlock === undefined ? {} : { resolveBlock: options.resolveBlock }),
    ...(options.row === undefined ? {} : { row: options.row }),
    ...(options.approvedOrigins === undefined ? {} : { approvedOrigins: options.approvedOrigins }),
  });

  const nothing = (blocker: RunBlocker): SetupPlan => ({
    position,
    caseUuid: full.caseUuid,
    revisionId: full.revisionId,
    datasetRowId: full.datasetRowId,
    environmentId: full.environmentId,
    environmentLabel: full.environmentLabel,
    baseUrl: full.baseUrl,
    approvedOrigins: full.approvedOrigins,
    credentialSites: full.credentialSites,
    setup: [],
    replaced: [],
    repeatedSubmissions: [],
    requiredCredentials: [],
    blockers: [blocker],
  });

  let setup: readonly PlannedStep[];
  let replaced: readonly PlannedStep[] = [];

  if (position.boundary === "append") {
    setup = full.steps;
  } else {
    const anchor = anchorOf(full.steps, definition, position);
    if (anchor.kind === "missing") {
      return nothing({
        kind: "invalid-position",
        detail: `${position.stepId ?? position.occurrence ?? "that position"} is not a step this case runs`,
        ...(position.stepId === undefined ? {} : { stepId: position.stepId }),
      });
    }
    if (anchor.kind === "ambiguous") {
      return nothing({
        kind: "invalid-position",
        detail: `${position.stepId} is used ${anchor.matches} times; name the occurrence to edit`,
        ...(position.stepId === undefined ? {} : { stepId: position.stepId }),
      });
    }
    setup = position.boundary === "after" ? full.steps.slice(0, anchor.last + 1) : full.steps.slice(0, anchor.first);
    if (position.boundary === "replace") {
      replaced = full.steps.slice(anchor.first, anchor.last + 1);
    }
  }

  // CRED-01 / NAV-01: only what the setup itself needs is required here. The rest of
  // the case is not run, so nothing it would need can block preparing the page.
  const requiredCredentials = credentialsIn(setup.map((planned) => planned.step));
  const asPlan: RunPlan = {
    ...full,
    steps: setup,
    diagnostic: true,
    requiredCredentials,
    setupStepIds: setup.map((planned) => planned.stepId),
  };
  const blockers = preflight(asPlan, options.available ?? { credentials: [] }).filter(
    (blocker) => blocker.kind !== "no-steps" || setup.length > 0,
  );

  return {
    position,
    caseUuid: full.caseUuid,
    revisionId: full.revisionId,
    datasetRowId: full.datasetRowId,
    environmentId: full.environmentId,
    environmentLabel: full.environmentLabel,
    baseUrl: full.baseUrl,
    approvedOrigins: full.approvedOrigins,
    credentialSites: full.credentialSites,
    setup,
    replaced,
    repeatedSubmissions: submissionsIn(setup),
    requiredCredentials,
    blockers,
  };
}
