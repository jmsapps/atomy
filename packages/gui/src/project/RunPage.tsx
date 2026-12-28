import type { ReactNode } from "react";
import type { CaseRun } from "../manager/useRuns.js";
import type { ExportResult } from "../manager/useProject.js";
import { RunResultPanel } from "../workspace/RunResultPanel.js";
import { ReportFolder } from "./ReportFolder.js";
import { ToolPage } from "./ToolPage.js";

export function RunPage({ run, running, paused, busy, back, exported, vaultNotice, missingValues, onBack, onCancel, onResume, onAgain, onEditStep, onExport, onOpenFolder }: {
  run: CaseRun;
  running: boolean;
  paused: string | null;
  busy: boolean;
  back: string;
  exported: ExportResult | null;
  vaultNotice: ReactNode;
  missingValues: ReactNode;
  onBack(): void;
  onCancel(): void;
  onResume(): void;
  onAgain(): void;
  onEditStep(stepId: string, occurrence?: string): void;
  onExport(runId: string): void;
  onOpenFolder(folder: string): void;
}): ReactNode {
  const { summary, target } = run;
  const active = running && !run.past;
  const facts = [
    target.tcid,
    ...(run.revisionNumber === null ? [] : [`v${run.revisionNumber}`]),
    ...(summary === null ? [] : [new Date(summary.startedAt).toLocaleString()]),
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
                <button type="button" className="ghost" disabled={busy} onClick={() => onExport(summary.runId)}>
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
        {exported !== null && <ReportFolder folder={exported.folder} busy={busy} onOpen={onOpenFolder} />}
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
