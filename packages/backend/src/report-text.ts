import { rollUpVerdicts, VERDICTS, verdictWording } from "@atomy/core";
import type { StoredRun } from "./workspace-store.js";

export type StepNumbers = ReadonlyMap<string, string>;

export function stepNumber(occurrence: string, numbers: StepNumbers): string | undefined {
  return numbers.get(occurrence.split("#")[0]!);
}

export function actualResultFor(run: StoredRun, numbers: StepNumbers = new Map()): string {
  const outcome = verdictWording(run.outcome);
  const parts: string[] = [];

  const failure = run.steps.find((step) => step.status === "failed");
  if (failure !== undefined) {
    if (failure.errorCategory !== "capture" && failure.expected !== undefined && failure.observed !== undefined) {
      parts.push(`expected ${failure.expected}, observed ${failure.observed}`);
    } else if (failure.reason !== undefined && failure.reason !== "") {
      parts.push(failure.reason);
    }
    const number = stepNumber(failure.occurrence, numbers);
    if (number !== undefined) parts.push(`at step ${number}`);
  } else if (run.reason !== null && run.reason !== "") {
    parts.push(run.reason);
  } else if (run.outcome === "passed") {
    const checks = run.steps.filter((step) => step.expected !== undefined).length;
    parts.push(`${run.steps.length} steps ran, ${checks} ${checks === 1 ? "check" : "checks"} satisfied`);
  }

  const unexecuted = run.steps.filter((step) => step.status === "unexecuted").length;
  if (unexecuted > 0) parts.push(`${unexecuted} later ${unexecuted === 1 ? "step" : "steps"} did not run`);

  return parts.length === 0 ? outcome : `${outcome} — ${parts.join("; ")}`;
}

export function actualResultForRows(runs: readonly StoredRun[], numbers: StepNumbers = new Map()): string {
  if (runs.length === 0) return "Not executed";
  if (runs.length === 1) return actualResultFor(runs[0]!, numbers);

  const outcomes = runs.map((run) => run.outcome);
  const tally = VERDICTS.map((verdict) => ({
    verdict,
    count: outcomes.filter((outcome) => outcome === verdict).length,
  }))
    .filter((entry) => entry.count > 0)
    .map((entry) => `${entry.count} ${verdictWording(entry.verdict).toLowerCase()}`)
    .join(", ");

  const parts = [`${verdictWording(rollUpVerdicts(outcomes))} — ${runs.length} rows: ${tally}`];
  for (const run of runs) {
    if (run.outcome !== "passed") parts.push(`row ${run.datasetRowId}: ${actualResultFor(run, numbers)}`);
  }
  return parts.join("\n");
}
