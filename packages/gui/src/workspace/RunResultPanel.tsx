import { verdictWording, type RunStepMessage, type RunSummaryMessage } from "@atomy/core";
import type { ReactNode } from "react";

const STATUS_WORDING: Record<string, string> = {
  passed: "Passed",
  failed: "Failed",
  skipped: "Skipped",
  unexecuted: "Not executed",
  "manual-gap": "Manual gap",
};

const STATUS_TONE: Record<string, string> = { passed: "good", failed: "bad" };

export interface RunResultPanelProps {
  readonly summary: RunSummaryMessage | null;
  readonly steps: readonly RunStepMessage[];
  readonly running: boolean;
  readonly progress: { index: number; total: number } | null;
  readonly readOnly: boolean;
  readonly diagnostic: boolean;
  onGoToStep(stepId: string, occurrence?: string): void;
}

function wordingOf({ running, progress, summary }: RunResultPanelProps): string {
  if (running) {
    return progress === null ? "Starting the browser…" : `Running step ${Math.min(progress.index + 2, progress.total)} of ${progress.total}`;
  }
  return `Outcome: ${summary === null ? "Not run yet" : verdictWording(summary.outcome)}`;
}

export function RunResultPanel(props: RunResultPanelProps): ReactNode {
  const { summary, steps } = props;
  const failed = steps.find((step) => step.status === "failed");

  return (
    <section className="sheet run-result" aria-label="Run result">
      <div className="split pad run-summary">
        <div>
          <strong
            id="run-outcome"
            role="status"
            className={props.running || summary === null ? "" : summary.outcome === "passed" ? "good-text" : summary.outcome === "failed" ? "error" : ""}
          >{wordingOf(props)}</strong>
          {summary?.reason != null && summary.reason !== "" && <p id="run-reason">{summary.reason}</p>}
          {props.diagnostic && (
            <small id="run-diagnostic">Diagnostic range: a partial run cannot earn a full pass.</small>
          )}
          {summary?.stale === true && (
            <small id="run-stale">This result is for an earlier revision of the case.</small>
          )}
          {props.readOnly && <small id="run-readonly">A past run. Its results cannot be changed.</small>}
        </div>
        {failed !== undefined && !props.running && (
          <button type="button" onClick={() => props.onGoToStep(failed.stepId, failed.occurrence)}>
            Edit failing step
          </button>
        )}
      </div>

      {steps.length > 0 && (
        <table className="grid" aria-label="Run results">
          <thead>
            <tr>
              <th scope="col">Step</th>
              <th scope="col">Result</th>
              <th scope="col">Expected</th>
              <th scope="col">Observed</th>
              <th scope="col">Evidence</th>
            </tr>
          </thead>
          <tbody>
            {steps.map((step) => (
              <tr key={step.occurrence ?? step.stepId}>
                <td>{step.instruction}</td>
                <td>
                  <span className={`badge ${STATUS_TONE[step.status] ?? ""}`}>
                    {STATUS_WORDING[step.status] ?? step.status}
                  </span>
                </td>
                <td className="multiline">{step.expected ?? ""}</td>
                <td className="multiline">
                  {step.observed ?? ""}
                  {step.reason !== undefined && step.reason !== "" && (
                    <div className={step.status === "failed" ? "error" : "muted"}>{step.reason}</div>
                  )}
                </td>
                <td>
                  {step.evidence === "available" ? "Available" : step.evidence === "expired" ? "Expired or removed" : ""}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
