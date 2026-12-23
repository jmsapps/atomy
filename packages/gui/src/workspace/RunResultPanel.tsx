import { verdictWording, type RunStepMessage, type RunSummaryMessage } from "@atomy/core";
import type { ReactNode } from "react";

const STATUS_WORDING: Record<string, string> = {
  passed: "passed",
  failed: "failed",
  skipped: "skipped",
  unexecuted: "not executed",
  "manual-gap": "manual gap",
};

export interface RunResultPanelProps {
  readonly summary: RunSummaryMessage | null;
  readonly steps: readonly RunStepMessage[];
  readonly running: boolean;
  readonly progress: { index: number; total: number } | null;
  readonly readOnly: boolean;
  readonly diagnostic?: boolean;
  readonly revisionNumber?: number | null;
  onGoToStep(stepId: string, occurrence?: string): void;
}

export function RunResultPanel(props: RunResultPanelProps): ReactNode {
  const outcome = props.summary?.outcome ?? (props.running ? "running" : "idle");

  return (
    <div>
      <p
        id="run-outcome"
        className={outcome === "failed" ? "error" : outcome === "passed" ? "status-open" : "muted"}
      >
        {props.running
          ? `Running step ${(props.progress?.index ?? 0) + 1} of ${props.progress?.total ?? 0}`
          : `Outcome: ${props.summary === null ? "Not run yet" : verdictWording(outcome)}`}
      </p>

      {props.summary?.reason != null && props.summary.reason !== "" && (
        <p id="run-reason" className="muted">
          {props.summary.reason}
        </p>
      )}

      {props.diagnostic === true && (
        <p id="run-diagnostic" className="muted">
          Diagnostic range: a partial run cannot earn a full pass.
        </p>
      )}

      {props.summary?.stale === true && (
        <p id="run-stale" className="muted">
          This result is for an earlier revision of the case.
        </p>
      )}

      {props.readOnly && (
        <p id="run-readonly" className="muted">
          A past run. Its results cannot be changed.
          {props.revisionNumber == null ? "" : ` It ran revision v${props.revisionNumber}.`}
        </p>
      )}

      {props.steps.length === 0 ? (
        <p className="muted" id="run-empty">
          No run yet. Open a target and choose Run.
        </p>
      ) : (
        <table className="grid" aria-label="Run results">
          <caption className="muted">What each step did</caption>
          <thead>
            <tr>
              <th scope="col">Step</th>
              <th scope="col">Result</th>
              <th scope="col">Expected</th>
              <th scope="col">Observed</th>
              <th scope="col">Evidence</th>
              <th scope="col" />
            </tr>
          </thead>
          <tbody>
            {props.steps.map((step) => (
              <tr key={step.occurrence ?? step.stepId} className={step.status === "failed" ? "failed-row" : undefined}>
                <td>{step.instruction}</td>
                <td>{STATUS_WORDING[step.status] ?? step.status}</td>
                <td>{step.expected ?? ""}</td>
                <td>
                  {step.observed ?? ""}
                  {step.reason !== undefined && step.reason !== "" && (
                    <div className={step.status === "failed" ? "error" : "muted"}>{step.reason}</div>
                  )}
                </td>
                <td>
                  {step.evidence === "available" ? "Available" : step.evidence === "expired" ? "Expired or removed" : ""}
                </td>
                <td>
                  {step.status === "failed" && (
                    <button
                      type="button"
                      className="secondary"
                      onClick={() => props.onGoToStep(step.stepId, step.occurrence)}
                    >
                      {`Edit failing step ${step.stepId}`}
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
