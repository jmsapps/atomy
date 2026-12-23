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

export interface InstructionRow {
  readonly stepId: string;
  readonly number: number;
  readonly section: string;
  readonly instruction: string;
  readonly expected: string;
  readonly evidence: string;
  readonly enabled: boolean;
}

/** DOC-01: flatten exactly the draft the runner would use, in the same order. */
export function instructionRows(draft: CaseDraft): readonly InstructionRow[] {
  const rows: InstructionRow[] = [];
  const evidenceByStep = new Map<string, string>();
  for (const section of draft.sections) {
    for (const step of section.steps) {
      // DOC-01: link a checkpoint to the check it follows, by stable ID.
      if (step.kind === "screenshot" && step.after !== undefined && step.after !== "") {
        evidenceByStep.set(step.after, step.caption ?? "Captured view");
      }
    }
  }

  let number = 0;
  for (const section of draft.sections) {
    for (const step of section.steps) {
      number += 1;
      rows.push({
        stepId: step.id,
        number,
        section: section.name,
        instruction: instructionFor(step),
        expected: expectedText(step),
        evidence:
          step.kind === "screenshot"
            ? (step.caption ?? "Captured view")
            : (evidenceByStep.get(step.id) ?? ""),
        // A step in a disabled section is disabled too.
        enabled: step.enabled && section.enabled !== false,
      });
    }
  }
  return rows;
}

function expectedText(step: Step): string {
  if (step.kind !== "assert") return "";
  switch (step.operator) {
    case "visible":
      return "The element is visible.";
    case "hidden":
      return "The element is hidden.";
    case "equals":
      return `The value is “${step.expected ?? ""}”.`;
    case "contains":
      return `The value contains “${step.expected ?? ""}”.`;
    case "enabled":
      return "The element is enabled.";
    case "disabled":
      return "The element is disabled.";
    case "checked":
      return "The element is ticked.";
    default:
      return "";
  }
}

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
