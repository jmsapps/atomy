import {
  countVerdicts,
  rollUpVerdicts,
  VERDICTS,
  verdictWording,
  type BatchesEvent,
  type BatchMessage,
  type BatchProgressEvent,
  type BatchRowMessage,
} from "@atomy/core";
import { useEffect, useState, type ReactNode } from "react";

export interface BatchView {
  readonly batchId: string | null;
  readonly outcome: string;
}

export interface BatchPanelProps {
  readonly batches: BatchesEvent["batches"];
  readonly progress: BatchProgressEvent | null;
  readonly view: BatchView;
  onView(view: BatchView): void;
  onOpenRun(runId: string): void;
  onCancel(): void;
  onExport(batchId: string): void;
  readonly exportedTo: string | null;
}

function tally(outcomes: readonly string[]): string {
  const counts = countVerdicts(outcomes);
  return VERDICTS.map((verdict) => `${verdictWording(verdict)} ${counts[verdict]}`).join(" · ");
}

function useElapsedSeconds(startedAt: string | undefined): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (startedAt === undefined) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [startedAt]);
  return startedAt === undefined ? 0 : Math.max(0, Math.floor((now - Date.parse(startedAt)) / 1000));
}

function caseOutcomes(batch: BatchMessage): string {
  const byCase = new Map<string, string[]>();
  for (const row of batch.rows) {
    byCase.set(row.caseUuid, [...(byCase.get(row.caseUuid) ?? []), row.outcome ?? "not-executed"]);
  }
  return tally([...byCase.values()].map((outcomes) => rollUpVerdicts(outcomes)));
}

function rowLabel(row: BatchRowMessage): string {
  return `${row.tcid}${row.datasetRowId === null ? "" : ` row ${row.datasetRowId}`}`;
}

export function BatchPanel(props: BatchPanelProps): ReactNode {
  const elapsed = useElapsedSeconds(props.progress?.startedAt);
  const open = props.batches.find((batch) => batch.batchId === props.view.batchId) ?? null;
  const rows = open?.rows.filter((row) => props.view.outcome === "" || row.outcome === props.view.outcome) ?? [];

  return (
    <section className="panel" aria-labelledby="batch-heading">
      <div className="panel-head">
        <h2 id="batch-heading">Batches</h2>
      </div>

      {props.progress !== null && (
        <div aria-label="Batch progress" role="group">
          <p role="status">
            {`${props.progress.projectName}: ${props.progress.completedCases} of ${props.progress.totalCases} cases, ${props.progress.completed} of ${props.progress.total} rows complete`}
          </p>
          {props.progress.active !== null && (
            <p>
              {`Running ${props.progress.active.tcid}${props.progress.active.datasetRowId === null ? "" : ` row ${props.progress.active.datasetRowId}`}, step ${props.progress.active.stepNumber} of ${props.progress.active.stepCount}: ${props.progress.active.instruction ?? ""}`}
            </p>
          )}
          <p className="muted">{`${elapsed}s elapsed · ${tally(props.progress.outcomes)}`}</p>
          <button type="button" className="secondary" onClick={props.onCancel}>
            Cancel batch
          </button>
        </div>
      )}

      {props.batches.length === 0 ? (
        <p className="muted">No batch has run in this project yet.</p>
      ) : (
        <ul aria-label="Saved batches">
          {props.batches.map((batch) => (
            <li key={batch.batchId}>
              <button
                type="button"
                className="secondary"
                aria-expanded={batch.batchId === open?.batchId}
                onClick={() => props.onView({ batchId: batch.batchId === open?.batchId ? null : batch.batchId, outcome: "" })}
              >
                {`Batch ${new Date(batch.startedAt).toLocaleString()} · ${batch.outcome === null ? "Running" : verdictWording(batch.outcome)}${batch.status === "interrupted" ? " · interrupted" : ""}`}
              </button>
            </li>
          ))}
        </ul>
      )}

      {open !== null && (
        <>
          <p>{`Rows: ${tally(open.rows.flatMap((row) => (row.outcome === null ? [] : [row.outcome])))}`}</p>
          <p>{`Cases: ${caseOutcomes(open)}`}</p>
          <button type="button" disabled={open.outcome === null} onClick={() => props.onExport(open.batchId)}>
            Export this batch
          </button>
          {props.exportedTo !== null && <p role="status">Report folder: <code>{props.exportedTo}</code></p>}
          <div className="field">
            <label htmlFor="batch-outcome">Show rows</label>
            <select
              id="batch-outcome"
              value={props.view.outcome}
              onChange={(event) => props.onView({ batchId: open.batchId, outcome: event.target.value })}
            >
              <option value="">All results</option>
              {VERDICTS.map((verdict) => (
                <option key={verdict} value={verdict}>
                  {verdictWording(verdict)}
                </option>
              ))}
            </select>
          </div>
          <table className="grid" aria-label="Batch rows">
            <thead>
              <tr>
                <th scope="col">Group</th>
                <th scope="col">Case</th>
                <th scope="col">Result</th>
                <th scope="col">Reason</th>
                <th scope="col" />
              </tr>
            </thead>
            <tbody>
              {rows.map((row, index) => (
                <tr key={row.runId ?? `${rowLabel(row)}-${index}`}>
                  <td>{row.groupName}</td>
                  <td>{`${rowLabel(row)} · ${row.caseName}`}</td>
                  <td>
                    {row.outcome === null ? (row.state === "active" ? "Running" : "Queued") : verdictWording(row.outcome)}
                    {row.stale ? " (stale)" : ""}
                  </td>
                  <td>{row.reason ?? ""}</td>
                  <td>
                    {row.runId !== null && (
                      <button type="button" className="secondary" onClick={() => props.onOpenRun(row.runId!)}>
                        {`Open result ${rowLabel(row)}`}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </section>
  );
}
