import type { CaseDraft, Step } from "./case-draft.js";
import { allSteps, instructionFor } from "./case-draft.js";

export type RunState = "idle" | "running" | "passed" | "failed" | "cancelled";
export type StepOutcome = "pending" | "passed" | "failed" | "skipped" | "unexecuted";

export interface StepResult {
  readonly stepId: string;
  readonly outcome: StepOutcome;
  readonly observed?: string;
  readonly reason?: string;
}

export interface RunResult {
  readonly state: RunState;
  readonly steps: readonly StepResult[];
}

export const EMPTY_RUN: RunResult = { state: "idle", steps: [] };

/**
 * RUN-05: a pass needs every required step to succeed and at least one behavioural
 * check. Evidence alone can never earn a pass.
 */
export function summarize(draft: CaseDraft, run: RunResult): RunState {
  if (run.state === "idle" || run.state === "running" || run.state === "cancelled") return run.state;

  const enabled = allSteps(draft).filter((step) => step.enabled);
  const byId = new Map(run.steps.map((result) => [result.stepId, result]));

  if (enabled.some((step) => (byId.get(step.id)?.outcome ?? "unexecuted") === "failed")) return "failed";
  if (enabled.some((step) => ["unexecuted", "pending", "skipped"].includes(byId.get(step.id)?.outcome ?? "unexecuted"))) {
    return "failed";
  }
  const behavioural = enabled.some(
    (step) => step.kind === "assert" && byId.get(step.id)?.outcome === "passed",
  );
  return behavioural ? "passed" : "failed";
}

export function firstFailure(run: RunResult): StepResult | undefined {
  return run.steps.find((result) => result.outcome === "failed");
}

export const VERDICTS = [
  "failed",
  "cancelled",
  "blocked",
  "needs-review",
  "not-executed",
  "incomplete",
  "passed",
] as const;

export type Verdict = (typeof VERDICTS)[number];

export const VERDICT_WORDING: Record<Verdict, string> = {
  failed: "Failed",
  cancelled: "Cancelled",
  blocked: "Blocked",
  "needs-review": "Needs review",
  "not-executed": "Not executed",
  incomplete: "Incomplete",
  passed: "Passed",
};

export function verdictWording(outcome: string): string {
  return VERDICT_WORDING[outcome as Verdict] ?? outcome;
}

const STEP_STATUS_WORDING: Readonly<Record<string, string>> = {
  passed: "Passed",
  failed: "Failed",
  skipped: "Skipped",
  unexecuted: "Not executed",
  "manual-gap": "Manual gap",
};

export function stepStatusWording(status: string): string {
  return STEP_STATUS_WORDING[status] ?? status;
}

export const INCOMPLETE_REASONS = {
  partialRun: "this was a diagnostic range, not a full run",
  disabledCheck: "a required check is disabled",
  noChecks: "no behavioural check was executed",
} as const;

export interface ExplainableRun {
  readonly outcome: string;
  readonly reason: string | null;
  readonly steps: readonly {
    readonly status: string;
    readonly instruction: string;
    readonly reason?: string;
    readonly number?: string;
  }[];
}

export function explainOutcome({ outcome, reason, steps }: ExplainableRun): string | null {
  if (outcome === "failed") return explainFailure(steps);
  if (outcome === "incomplete") return explainIncomplete(reason, steps);
  return null;
}

function explainFailure(steps: ExplainableRun["steps"]): string | null {
  const at = steps.findIndex((step) => step.status === "failed");
  const failed = steps[at];
  if (failed === undefined) return null;
  return [`Failed at step ${failed.number ?? at + 1}: ${failed.instruction}`, failed.reason ?? ""].filter((line) => line !== "").join("\n");
}

function explainIncomplete(reason: string | null, steps: ExplainableRun["steps"]): string | null {
  if (reason === INCOMPLETE_REASONS.partialRun) {
    return "You ran only some of the steps, so this doesn’t count as a full run.";
  }
  if (reason === INCOMPLETE_REASONS.disabledCheck) {
    return "A required check is turned off, so this case can’t pass.";
  }
  if (reason === INCOMPLETE_REASONS.noChecks) {
    const ran = steps.length === 1 ? "The step ran" : `All ${steps.length} steps ran`;
    return `${ran}, but this case doesn’t check anything yet. Add a check, such as “the Dashboard heading is visible”, so it can pass.`;
  }
  const count = (...statuses: readonly string[]): number =>
    steps.filter((step) => statuses.includes(step.status)).length;
  const missed = count("skipped", "unexecuted");
  if (missed > 0) return `${missed} of ${steps.length} steps did not run, so this case can’t pass.`;
  const manual = count("manual-gap");
  if (manual > 0) {
    return `${manual} ${manual === 1 ? "step has" : "steps have"} to be done by hand, so this case can’t pass on its own.`;
  }
  return reason;
}

export function rollUpVerdicts(
  outcomes: readonly string[],
  options: { readonly cancelledDispatch?: boolean } = {},
): Verdict {
  const present = new Set(outcomes);
  if (options.cancelledDispatch === true) present.add("cancelled");
  return VERDICTS.find((verdict) => present.has(verdict)) ?? "not-executed";
}

export function countVerdicts(outcomes: readonly string[]): Record<Verdict, number> {
  return Object.fromEntries(
    VERDICTS.map((verdict) => [verdict, outcomes.filter((outcome) => outcome === verdict).length]),
  ) as Record<Verdict, number>;
}

export function describeVerdictCounts(outcomes: readonly string[]): string {
  const counts = countVerdicts(outcomes);
  return VERDICTS.map((verdict) => `${VERDICT_WORDING[verdict]} ${counts[verdict]}`).join(", ");
}
