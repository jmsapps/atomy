import { stepStatusWording, verdictWording, type RunStepMessage, type RunSummaryMessage } from "@atomy/core";
import { useState, type ReactNode } from "react";
import { RunScreenshotDialog, screenshotUrl } from "./RunScreenshotDialog.js";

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
  const reason = summary?.explanation ?? summary?.reason ?? "";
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
          {reason !== "" && <p id="run-reason" className="multiline">{reason}</p>}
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
        <RunStepsTable runId={summary?.runId ?? null} steps={steps} label="Run results" />
      )}
    </section>
  );
}

export function RunStepsTable({ runId, steps, label }: {
  runId: string | null;
  steps: readonly RunStepMessage[];
  label: string;
}): ReactNode {
  const [viewing, setViewing] = useState<string | null>(null);
  return (
    <>
      <table className="grid" aria-label={label}>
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
            <tr key={step.occurrence ?? step.stepId} className={step.status === "failed" ? "failed-row" : undefined}>
              <td>{step.instruction}</td>
              <td>
                <span className={`badge ${STATUS_TONE[step.status] ?? ""}`}>
                  {stepStatusWording(step.status)}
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
                {step.evidence === "available" && runId !== null && step.occurrence !== undefined && (
                  <button
                    type="button"
                    className="thumbnail"
                    aria-label={`View screenshot: ${step.instruction}`}
                    onClick={() => setViewing(step.occurrence ?? null)}
                  >
                    <img src={screenshotUrl(runId, step.occurrence)} alt="" loading="lazy" />
                  </button>
                )}
                {step.evidence === "expired" && "Expired or removed"}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {viewing !== null && runId !== null && (
        <RunScreenshotDialog
          runId={runId}
          steps={steps.filter((step) => step.evidence === "available")}
          occurrence={viewing}
          onShow={setViewing}
          onClose={() => setViewing(null)}
        />
      )}
    </>
  );
}
