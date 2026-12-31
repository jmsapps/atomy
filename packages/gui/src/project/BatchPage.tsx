import type { BatchMessage, BatchProgressEvent } from "@atomy/core";
import type { ReactNode } from "react";
import type { RunEnvironment } from "../manager/useRuns.js";
import { useResultsDownload } from "../manager/useResultsDownload.js";
import { BatchPanel } from "../workspace/BatchPanel.js";
import { ToolPage } from "./ToolPage.js";

export function BatchPage({ batch, environment, running, progress, shown, back, onBack, onShow, onOpenRun, onCancel }: {
  batch: BatchMessage | null;
  environment: RunEnvironment | null;
  running: boolean;
  progress: BatchProgressEvent | null;
  shown: string;
  back: string;
  onBack(): void;
  onShow(outcome: string): void;
  onOpenRun(runId: string): void;
  onCancel(): void;
}): ReactNode {
  const { exporting, refusal, exportResults } = useResultsDownload();
  const destination = batch === null ? environment : { name: batch.environmentLabel, baseUrl: batch.baseUrl };
  const finished = batch !== null && progress === null && batch.status !== "running";
  const finishedElsewhere = batch === null && progress === null && !running;
  const severalCases = new Set(batch?.rows.map((row) => row.caseUuid)).size > 1;

  return (
    <ToolPage
      back={back}
      onBack={onBack}
      title="Results"
      subtitle={destination === null ? undefined : `${destination.name} · ${destination.baseUrl}`}
      narrow={false}
      actions={
        finished && severalCases && (
          <button
            type="button"
            className="secondary"
            disabled={exporting}
            onClick={() => void exportResults({ batch: batch.batchId })}
          >
            Export results
          </button>
        )
      }
    >
      <div className="stack">
        {refusal !== null && <p className="notice bad" role="alert" id="export-refused">{refusal}</p>}
        {finishedElsewhere ? (
          <p role="status">
            {`This run finished in ${destination?.name ?? "another environment"}. Switch to that environment to see its results.`}
          </p>
        ) : (
          <BatchPanel
            batch={batch}
            progress={progress}
            shown={shown}
            onShow={onShow}
            onOpenRun={onOpenRun}
            onCancel={onCancel}
          />
        )}
      </div>
    </ToolPage>
  );
}
