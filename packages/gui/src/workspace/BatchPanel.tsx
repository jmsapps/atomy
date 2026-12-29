import {
  countVerdicts,
  rollUpVerdicts,
  VERDICTS,
  verdictWording,
  type BatchMessage,
  type BatchProgressEvent,
  type BatchRowMessage,
} from "@atomy/core";
import { useEffect, useState, type ReactNode } from "react";
import { VerdictBadge } from "../ui/Badge.js";

function tally(outcomes: readonly string[]): string {
  const counts = countVerdicts(outcomes);
  const present = VERDICTS.filter((verdict) => counts[verdict] > 0);
  return present.map((verdict) => `${counts[verdict]} ${verdictWording(verdict)}`).join(" · ") || "none yet";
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

export function batchTitle(batch: BatchMessage): string {
  const cases = new Set(batch.rows.map((row) => row.caseUuid)).size;
  return `${cases} ${cases === 1 ? "case" : "cases"} · ${new Date(batch.startedAt).toLocaleString()}`;
}

export function batchOutcome(batch: BatchMessage): string {
  const outcome = batch.outcome === null ? "running" : verdictWording(batch.outcome);
  return batch.status === "interrupted" ? `${outcome} · interrupted` : outcome;
}

export function BatchPanel({ batch, progress, shown, onShow, onOpenRun, onCancel }: {
  batch: BatchMessage | null;
  progress: BatchProgressEvent | null;
  shown: string;
  onShow(outcome: string): void;
  onOpenRun(runId: string): void;
  onCancel(): void;
}): ReactNode {
  const elapsed = useElapsedSeconds(progress?.startedAt);
  const rows = batch?.rows.filter((row) => shown === "" || row.outcome === shown) ?? [];

  return (
    <div className="stack">
      {batch === null && progress === null && <p role="status">Starting the browser…</p>}
      {progress !== null && (
        <section className="sheet pad split" aria-label="Batch progress" role="group">
          <div>
            <strong role="status">
              {`${progress.completedCases} of ${progress.totalCases} cases, ${progress.completed} of ${progress.total} rows complete`}
            </strong>
            {progress.active !== null && (
              <p>
                {`Running ${progress.active.tcid}${progress.active.datasetRowId === null ? "" : ` row ${progress.active.datasetRowId}`}, step ${progress.active.stepNumber} of ${progress.active.stepCount}: ${progress.active.instruction ?? ""}`}
              </p>
            )}
            <small>{`${elapsed}s elapsed · ${tally(progress.outcomes)}`}</small>
          </div>
          <button type="button" className="secondary" onClick={onCancel}>Cancel run</button>
        </section>
      )}

      {batch !== null && (
        <section className="sheet run-result" aria-label="Batch result">
          <div className="pad split run-summary">
            <div>
              <p>{`Rows: ${tally(batch.rows.flatMap((row) => (row.outcome === null ? [] : [row.outcome])))}`}</p>
              <small>{`Cases: ${caseOutcomes(batch)}`}</small>
            </div>
            <label className="inline">
              Show rows
              <select name="show-rows" value={shown} onChange={(event) => onShow(event.target.value)}>
                <option value="">All results</option>
                {VERDICTS.map((verdict) => (
                  <option key={verdict} value={verdict}>{verdictWording(verdict)}</option>
                ))}
              </select>
            </label>
          </div>
          <table className="grid" aria-label="Batch rows">
            <thead>
              <tr>
                <th scope="col" className="group-name">Group</th>
                <th scope="col">Case</th>
                <th scope="col">Result</th>
                <th scope="col">Reason</th>
                <th scope="col"><span className="hidden-text">Open</span></th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row, index) => (
                <tr key={row.runId ?? `${rowLabel(row)}-${index}`}>
                  <td>{row.groupName}</td>
                  <td>{`${rowLabel(row)} · ${row.caseName}`}</td>
                  <td>
                    {row.outcome === null ? (
                      <span className="badge">{row.state === "active" ? "Running" : "Queued"}</span>
                    ) : (
                      <VerdictBadge outcome={row.outcome} stale={row.stale} />
                    )}
                  </td>
                  <td className="multiline">{row.explanation ?? row.reason ?? ""}</td>
                  <td>
                    {row.runId !== null && (
                      <button
                        type="button"
                        className="secondary compact"
                        aria-label={`Open result ${rowLabel(row)}`}
                        onClick={() => onOpenRun(row.runId!)}
                      >
                        Open
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
    </div>
  );
}
