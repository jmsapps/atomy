import {
  VERDICTS,
  verdictWording,
  type BatchMessage,
  type LibraryCaseRow,
  type RunSummaryMessage,
} from "@atomy/core";
import { useEffect, useState, type ReactNode } from "react";
import { Icon } from "../recorder/Icon.js";
import { VerdictBadge } from "../ui/Badge.js";
import { batchOutcome, batchTitle } from "../workspace/BatchPanel.js";

export interface RunFilter {
  readonly outcome: string;
  readonly from: string;
  readonly current: boolean;
}

export function BatchList({ batches, onOpen }: {
  batches: readonly BatchMessage[];
  onOpen(batchId: string): void;
}): ReactNode {
  if (batches.length === 0) {
    return (
      <section className="sheet pad">
        <h3>No runs of several cases yet</h3>
        <small>Run a group, a suite or a selection. For one case, open Run history on its row in Cases.</small>
      </section>
    );
  }
  return (
    <ul className="sheet rows" aria-label="Saved batches">
      {batches.map((batch) => (
        <li className="row" key={batch.batchId}>
          <strong className="grow">{batchTitle(batch)}</strong>
          <span className="badge">{batchOutcome(batch)}</span>
          <button
            type="button"
            className="ghost compact"
            aria-label={`Open run of ${batchTitle(batch)}`}
            onClick={() => onOpen(batch.batchId)}
          >
            Open <Icon name="right" />
          </button>
        </li>
      ))}
    </ul>
  );
}

export function CaseRuns({ row, runs, busy, onFind, onOpen }: {
  row: LibraryCaseRow;
  runs: readonly RunSummaryMessage[];
  busy: boolean;
  onFind(filter: RunFilter): void;
  onOpen(runId: string): void;
}): ReactNode {
  const [filter, setFilter] = useState<RunFilter>({ outcome: "", from: "", current: false });
  const listed = filter.current ? runs.filter((run) => !run.stale) : runs;
  useEffect(() => onFind(filter), [row.uuid, filter.outcome, filter.from]);

  return (
    <div className="stack">
      <div className="flex filters" id="history-filters">
        <label>
          Result
          <select
            name="result"
            value={filter.outcome}
            onChange={(event) => setFilter({ ...filter, outcome: event.target.value })}
          >
            <option value="">Any result</option>
            {VERDICTS.map((verdict) => (
              <option key={verdict} value={verdict}>{verdictWording(verdict)}</option>
            ))}
          </select>
        </label>
        <label>
          On or after
          <input
            name="from-date"
            type="date"
            value={filter.from}
            onChange={(event) => setFilter({ ...filter, from: event.target.value })}
          />
        </label>
        <label>
          Revision
          <select
            name="revision"
            value={filter.current ? "active" : "case"}
            onChange={(event) => setFilter({ ...filter, current: event.target.value === "active" })}
          >
            <option value="case">Every revision</option>
            <option value="active">Current revision only</option>
          </select>
        </label>
      </div>
      {listed.length === 0 ? (
        <section className="sheet pad" id="runs-empty"><h3>No runs to show</h3></section>
      ) : (
        <RunRows runs={listed} busy={busy} onOpen={onOpen} />
      )}
    </div>
  );
}

export function RunRows({ runs, busy, named = false, onOpen }: {
  runs: readonly RunSummaryMessage[];
  busy: boolean;
  named?: boolean;
  onOpen(runId: string): void;
}): ReactNode {
  return (
    <ul className="sheet rows" aria-label="Past runs">
      {runs.map((run) => {
        const started = new Date(run.startedAt).toLocaleString();
        return (
          <li className="row" key={run.runId}>
            <strong className="grow">
              {named ? `${run.tcid} · ${started}` : started}
              {run.datasetRowId != null && <small>Row {run.datasetRowId}</small>}
            </strong>
            <small>{run.environmentLabel}</small>
            <VerdictBadge outcome={run.outcome} stale={run.stale} explanation={run.explanation} />
            <button
              type="button"
              className="ghost compact"
              aria-label={`Open run from ${started}`}
              disabled={busy}
              onClick={() => onOpen(run.runId)}
            >
              Open <Icon name="right" />
            </button>
          </li>
        );
      })}
    </ul>
  );
}
