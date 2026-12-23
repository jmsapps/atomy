import { rollUpVerdicts, slugify, VERDICTS, verdictWording } from "@atomy/core";
import type { StoredRun, StoredRunStep } from "./workspace-store.js";

function firstFailure(run: StoredRun): StoredRunStep | undefined {
  return run.steps.find((step) => step.status === "failed");
}

function framingWarnings(run: StoredRun): readonly string[] {
  return run.steps
    .filter((step) => step.reason !== undefined && step.reason.startsWith("Framing changed"))
    .map((step) => step.reason as string);
}

/**
 * REPORT-03: the Actual Result cell.
 *
 * It begins with the RUN-05 outcome and a concise observation generated from the
 * sanitized run events. Expected text is never copied as proof, and a written image
 * never implies a pass.
 */
export function actualResultFor(run: StoredRun): string {
  const outcome = verdictWording(run.outcome);
  const parts: string[] = [];

  const failure = firstFailure(run);
  if (failure !== undefined) {
    if (failure.expected !== undefined && failure.observed !== undefined) {
      parts.push(`expected ${failure.expected}, observed ${failure.observed}`);
    } else if (failure.reason !== undefined && failure.reason !== "") {
      parts.push(failure.reason);
    }
    parts.push(`at step ${failure.stepId}`);
  } else if (run.reason !== null && run.reason !== "") {
    parts.push(run.reason);
  } else if (run.outcome === "passed") {
    const checks = run.steps.filter((step) => step.expected !== undefined).length;
    parts.push(`${run.steps.length} steps ran, ${checks} ${checks === 1 ? "check" : "checks"} satisfied`);
  }

  for (const warning of framingWarnings(run)) parts.push(warning);

  const unexecuted = run.steps.filter((step) => step.status === "unexecuted").length;
  if (unexecuted > 0) parts.push(`${unexecuted} later ${unexecuted === 1 ? "step" : "steps"} did not run`);

  return parts.length === 0 ? outcome : `${outcome} — ${parts.join("; ")}`;
}

/** REPORT-02: a safe, collision-free folder name derived from sheet and TCID. */
/**
 * REPORT-03: one reading for a case that ran over several dataset rows. The counts
 * are by outcome, and a pass needs **every** selected row to have passed.
 */
export function actualResultForRows(runs: readonly StoredRun[]): string {
  if (runs.length === 0) return "Not executed";
  if (runs.length === 1) return actualResultFor(runs[0]!);

  const outcomes = runs.map((run) => run.outcome);
  const tally = VERDICTS.map((verdict) => ({
    verdict,
    count: outcomes.filter((outcome) => outcome === verdict).length,
  }))
    .filter((entry) => entry.count > 0)
    .map((entry) => `${entry.count} ${entry.verdict}`)
    .join(", ");

  const parts = [`${verdictWording(rollUpVerdicts(outcomes))} — ${runs.length} rows: ${tally}`];
  for (const run of runs) {
    if (run.outcome === "passed") continue;
    parts.push(`row ${run.datasetRowId ?? run.runId}: ${actualResultFor(run)}`);
  }
  return parts.join("; ");
}

export function caseFolder(sheet: string, tcid: string, taken: ReadonlySet<string>): string {
  const base = `${slugify(sheet, "cases")}/${slugify(tcid, "case")}`;
  if (!taken.has(base)) return base;
  for (let suffix = 2; ; suffix += 1) {
    const candidate = `${base}-${suffix}`;
    if (!taken.has(candidate)) return candidate;
  }
}

/** The relative path recorded in Actual Result so a reader can find the evidence. */
export function relativeCasePath(folder: string): string {
  return `${folder}/Results.md`;
}
