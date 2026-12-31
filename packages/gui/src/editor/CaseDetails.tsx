import type { ReactNode } from "react";
import type { Workspace } from "../workspace/useWorkspace.js";

export function CaseDetails({ workspace, onChooseData }: {
  workspace: Workspace;
  onChooseData(): void;
}): ReactNode {
  const { draft } = workspace;
  return (
    <section className="sheet pad stack" id="case-details" aria-labelledby="case-details-heading">
      <h2 id="case-details-heading">Case details</h2>
      <label>
        Case title
        <input id="case-title" type="text" value={draft.title} onChange={(event) => workspace.setTitle(event.target.value)} />
      </label>
      <label>
        Req ID
        <input
          id="case-req-id"
          type="text"
          value={draft.reqId ?? ""}
          placeholder="Optional"
          onChange={(event) => workspace.setReqId(event.target.value)}
        />
        <small>The requirement this case proves, for your report.</small>
      </label>
      <div className="split">
        <span>
          <strong>Data</strong>
          <small id="bound-dataset">
            {draft.dataset === undefined
              ? "Runs once, without a dataset."
              : `Runs ${draft.dataset.rows.length} ${draft.dataset.rows.length === 1 ? "row" : "rows"} of ${
                  draft.dataset.name ?? draft.dataset.id ?? "a dataset"
                }.`}
          </small>
        </span>
        <button type="button" className="link" onClick={onChooseData}>
          {draft.dataset === undefined ? "Use a dataset" : "Change data"}
        </button>
      </div>
      <small>Select a step to edit it.</small>
    </section>
  );
}
