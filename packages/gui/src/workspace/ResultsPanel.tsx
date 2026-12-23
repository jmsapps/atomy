import {
  instructionFor,
  summarize,
  type RunState,
  type RunStepMessage,
  type RunSummaryMessage,
  type StepOutcome,
} from "@atomy/core";
import type { ReactNode } from "react";
import type { Workspace } from "./useWorkspace.js";
import { RunResultPanel } from "./RunResultPanel.js";

const RUN_WORDING: Record<RunState, string> = {
  idle: "Not run yet",
  running: "Running",
  passed: "Passed",
  failed: "Failed",
  cancelled: "Cancelled",
};

/**
 * Until T-7 runs a case for real, observations are typed in here. The summary is
 * computed by the same RUN-05 rule the runner will use.
 */
export function ResultsPanel({
  workspace,
  onGoToStep,
  run,
}: {
  workspace: Workspace;
  onGoToStep: (stepId: string, occurrence?: string) => void;
  run: {
    summary: RunSummaryMessage | null;
    steps: readonly RunStepMessage[];
    running: boolean;
    progress: { index: number; total: number } | null;
    readOnly: boolean;
    diagnostic?: boolean;
    revisionNumber?: number | null;
  };
}): ReactNode {
  // A real run supersedes typed observations as soon as one exists. A run blocked
  // before it could be planned has no steps at all, and still has to be readable.
  if (run.running || run.summary !== null || run.steps.length > 0) {
    return <RunResultPanel {...run} onGoToStep={onGoToStep} />;
  }

  const steps = workspace.draft.sections.flatMap((section) => section.steps);
  const byId = new Map(workspace.run.steps.map((result) => [result.stepId, result]));
  const outcome = summarize(workspace.draft, workspace.run);

  return (
    <div>
      <div className="field">
        <label htmlFor="run-state">Run state</label>
        <select
          id="run-state"
          value={workspace.run.state}
          onChange={(event) => workspace.setRunState(event.target.value as RunState)}
        >
          <option value="idle">Not run yet</option>
          <option value="running">Running</option>
          <option value="passed">Complete</option>
          <option value="cancelled">Cancelled</option>
        </select>
      </div>

      <p id="run-summary" className={outcome === "failed" ? "error" : outcome === "passed" ? "status-open" : "muted"}>
        Outcome: {RUN_WORDING[outcome]}
      </p>

      {steps.length === 0 ? (
        <p className="muted" id="results-empty">
          Results appear here once the case has steps.
        </p>
      ) : (
        <table className="grid">
          <caption className="muted">Observed result for each step</caption>
          <thead>
            <tr>
              <th scope="col">Step</th>
              <th scope="col">Outcome</th>
              <th scope="col">Observed</th>
              <th scope="col" />
            </tr>
          </thead>
          <tbody>
            {steps.map((step) => {
              const result = byId.get(step.id);
              const failed = result?.outcome === "failed";
              return (
                <tr key={step.id} className={failed ? "failed-row" : undefined}>
                  <td>{instructionFor(step)}</td>
                  <td>
                    <select
                      aria-label={`Outcome for ${step.id}`}
                      value={result?.outcome ?? "unexecuted"}
                      onChange={(event) =>
                        workspace.setStepOutcome(
                          step.id,
                          event.target.value as StepOutcome,
                          result?.observed ?? "",
                        )
                      }
                    >
                      <option value="unexecuted">Not executed</option>
                      <option value="passed">Passed</option>
                      <option value="failed">Failed</option>
                      <option value="skipped">Skipped</option>
                    </select>
                  </td>
                  <td>
                    <input
                      type="text"
                      aria-label={`Observed for ${step.id}`}
                      value={result?.observed ?? ""}
                      onChange={(event) =>
                        workspace.setStepOutcome(
                          step.id,
                          result?.outcome ?? "unexecuted",
                          event.target.value,
                        )
                      }
                    />
                  </td>
                  <td>
                    {failed && (
                      <button
                        type="button"
                        className="secondary"
                        onClick={() => onGoToStep(step.id)}
                      >
                        {`Go to failing step ${step.id}`}
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </div>
  );
}
