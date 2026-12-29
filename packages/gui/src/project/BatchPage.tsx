import type { BatchMessage, BatchProgressEvent } from "@atomy/core";
import type { ReactNode } from "react";
import { useResultsDownload } from "../manager/useResultsDownload.js";
import { BatchPanel } from "../workspace/BatchPanel.js";
import { ToolPage } from "./ToolPage.js";

export function BatchPage({ batch, progress, shown, back, onBack, onShow, onOpenRun, onCancel }: {
  batch: BatchMessage | null;
  progress: BatchProgressEvent | null;
  shown: string;
  back: string;
  onBack(): void;
  onShow(outcome: string): void;
  onOpenRun(runId: string): void;
  onCancel(): void;
}): ReactNode {
  const { exporting, refusal, exportResults } = useResultsDownload();
  const finished = batch !== null && progress === null && batch.status !== "running";
  const severalCases = new Set(batch?.rows.map((row) => row.caseUuid)).size > 1;

  return (
    <ToolPage
      back={back}
      onBack={onBack}
      title="Results"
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
        <BatchPanel
          batch={batch}
          progress={progress}
          shown={shown}
          onShow={onShow}
          onOpenRun={onOpenRun}
          onCancel={onCancel}
        />
      </div>
    </ToolPage>
  );
}
