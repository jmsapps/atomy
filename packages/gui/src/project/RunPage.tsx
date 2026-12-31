import type { ReactNode } from "react";
import { useResultsDownload } from "../manager/useResultsDownload.js";
import type { CaseRun, RunEnvironment } from "../manager/useRuns.js";
import { RunResultPanel } from "../workspace/RunResultPanel.js";
import { ToolPage } from "./ToolPage.js";

export function RunPage({ run, environment, running, paused, busy, back, vaultNotice, missingValues, onBack, onCancel, onResume, onAgain, onEditStep }: {
  run: CaseRun;
  environment: RunEnvironment | null;
  running: boolean;
  paused: string | null;
  busy: boolean;
  back: string;
  vaultNotice: ReactNode;
  missingValues: ReactNode;
  onBack(): void;
  onCancel(): void;
  onResume(): void;
  onAgain(): void;
  onEditStep(stepId: string, occurrence?: string): void;
}): ReactNode {
  const { summary, target } = run;
  const active = running && !run.past;
  const { exporting, refusal, exportResults } = useResultsDownload();
  const destination = summary === null ? environment : { name: summary.environmentLabel, baseUrl: summary.baseUrl };
  const facts = [
    target.tcid,
    ...(run.revisionNumber === null ? [] : [`v${run.revisionNumber}`]),
    ...(summary === null ? [] : [new Date(summary.startedAt).toLocaleString()]),
    ...(destination === null ? [] : [destination.name, destination.baseUrl]),
  ];

  return (
    <ToolPage
      back={back}
      onBack={onBack}
      title={target.name}
      subtitle={facts.join(" · ")}
      narrow={false}
      actions={
        <div className="flex">
          {active ? (
            <button type="button" className="secondary" id="cancel-run" onClick={onCancel}>Cancel run</button>
          ) : (
            <>
              {summary !== null && (
                <button type="button" className="ghost" disabled={exporting} onClick={() => void exportResults({ run: summary.runId })}>
                  Export this run
                </button>
              )}
              {!run.past && run.missing.length === 0 && (
                <button type="button" className="secondary" disabled={busy || running} onClick={onAgain}>
                  Run again
                </button>
              )}
            </>
          )}
        </div>
      }
    >
      <div className="stack">
        {paused !== null && (
          <div className="notice warn split" role="alert" id="run-paused">
            <p id="run-paused-step">Paused before {paused} Look at the page, then continue.</p>
            <button type="button" id="resume-run" onClick={onResume}>Continue</button>
          </div>
        )}
        {refusal !== null && <p className="notice bad" role="alert" id="export-refused">{refusal}</p>}
        {summary === null && run.missing.length === 0 && !active && vaultNotice}
        {run.missing.length > 0 && !active ? (
          missingValues
        ) : (
          <RunResultPanel
            summary={summary}
            steps={run.steps}
            running={active}
            progress={run.progress}
            readOnly={run.past}
            diagnostic={run.diagnostic}
            onGoToStep={onEditStep}
          />
        )}
      </div>
    </ToolPage>
  );
}
