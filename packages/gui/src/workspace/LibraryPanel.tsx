import type { LibraryCaseRow, RevisionSummary, RunSummaryMessage } from "@atomy/core";
import { useState, type ReactNode } from "react";

export interface LibraryPanelProps {
  readonly cases: readonly LibraryCaseRow[];
  readonly openCaseUuid: string | null;
  readonly history: readonly RevisionSummary[];
  readonly runs: readonly RunSummaryMessage[];
  readonly busy: boolean;
  onSearch(query: string, includeArchived: boolean): void;
  onCreate(tcid: string, name: string): void;
  onOpen(caseUuid: string): void;
  onArchive(caseUuid: string, archived: boolean): void;
  onDuplicate(caseUuid: string, tcid: string): void;
  onRestore(revisionId: string): void;
  onOpenRun(runId: string): void;
}

export function LibraryPanel(props: LibraryPanelProps): ReactNode {
  const [query, setQuery] = useState("");
  const [includeArchived, setIncludeArchived] = useState(false);
  const [tcid, setTcid] = useState("");
  const [name, setName] = useState("");

  const search = (nextQuery: string, nextArchived: boolean): void => {
    setQuery(nextQuery);
    setIncludeArchived(nextArchived);
    props.onSearch(nextQuery, nextArchived);
  };

  return (
    <>
      <section className="panel" aria-labelledby="library-heading">
        <div className="panel-head">
          <h2 id="library-heading">Library</h2>
          <span className="muted" id="library-count">
            {props.cases.length === 1 ? "1 case" : `${props.cases.length} cases`}
          </span>
        </div>

        <div className="field">
          <label htmlFor="library-search">Search cases</label>
          <input
            id="library-search"
            type="search"
            value={query}
            onChange={(event) => search(event.target.value, includeArchived)}
          />
        </div>
        <div className="field">
          <label htmlFor="include-archived">Show archived cases</label>
          <input
            id="include-archived"
            type="checkbox"
            checked={includeArchived}
            onChange={(event) => search(query, event.target.checked)}
          />
        </div>

        {props.cases.length === 0 ? (
          <p className="muted" id="library-empty">
            No cases match. Create one below to start.
          </p>
        ) : (
          <table className="grid" aria-label="Cases in this workspace">
            <caption className="muted">Cases in this workspace</caption>
            <thead>
              <tr>
                <th scope="col">Case ID</th>
                <th scope="col">Title</th>
                <th scope="col">Revision</th>
                <th scope="col">Last run</th>
                <th scope="col">State</th>
                <th scope="col">Actions</th>
              </tr>
            </thead>
            <tbody>
              {props.cases.map((row) => (
                <tr key={row.uuid}>
                  <td>{row.tcid}</td>
                  <td>{row.name}</td>
                  <td>{row.activeNumber === null ? "unsaved" : `v${row.activeNumber}`}</td>
                  <td>
                    {row.lastRun === null
                      ? "never run"
                      : `${row.lastRun.outcome}${row.lastRun.stale ? " (stale)" : ""}`}
                  </td>
                  <td className="muted">
                    {[row.archived ? "archived" : "", row.hasDraft ? "draft" : ""]
                      .filter((part) => part !== "")
                      .join(", ") || "active"}
                  </td>
                  <td>
                    <button
                      type="button"
                      className="secondary"
                      disabled={props.busy}
                      onClick={() => props.onOpen(row.uuid)}
                    >
                      {`Open ${row.tcid}`}
                    </button>
                    <button
                      type="button"
                      className="secondary"
                      disabled={props.busy}
                      onClick={() => props.onArchive(row.uuid, !row.archived)}
                    >
                      {row.archived ? `Unarchive ${row.tcid}` : `Archive ${row.tcid}`}
                    </button>
                    <button
                      type="button"
                      className="secondary"
                      disabled={props.busy || row.activeNumber === null}
                      onClick={() => props.onDuplicate(row.uuid, `${row.tcid}-COPY`)}
                    >
                      {`Duplicate ${row.tcid}`}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section className="panel" aria-labelledby="new-case-heading">
        <div className="panel-head">
          <h2 id="new-case-heading">New case</h2>
        </div>
        <div className="field">
          <label htmlFor="new-tcid">Case ID</label>
          <input id="new-tcid" type="text" value={tcid} onChange={(event) => setTcid(event.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="new-name">Title</label>
          <input id="new-name" type="text" value={name} onChange={(event) => setName(event.target.value)} />
        </div>
        <div className="actions">
          <button
            type="button"
            disabled={props.busy || tcid === ""}
            onClick={() => {
              props.onCreate(tcid, name === "" ? tcid : name);
              setTcid("");
              setName("");
            }}
          >
            Create case
          </button>
        </div>
      </section>

      {props.openCaseUuid !== null && (
        <section className="panel" aria-labelledby="runs-heading">
          <div className="panel-head">
            <h2 id="runs-heading">Run history</h2>
          </div>
          {props.runs.length === 0 ? (
            <p className="muted" id="runs-empty">
              This case has not been run yet.
            </p>
          ) : (
            <table className="grid" aria-label="Past runs">
              <caption className="muted">Past runs, newest first</caption>
              <thead>
                <tr>
                  <th scope="col">Started</th>
                  <th scope="col">Outcome</th>
                  <th scope="col">Environment</th>
                  <th scope="col">Revision</th>
                  <th scope="col">Actions</th>
                </tr>
              </thead>
              <tbody>
                {props.runs.map((run) => (
                  <tr key={run.runId}>
                    <td>{run.startedAt}</td>
                    <td>{run.outcome}</td>
                    <td>{run.environmentLabel}</td>
                    <td>{run.stale ? "stale" : "current"}</td>
                    <td>
                      <button
                        type="button"
                        className="secondary"
                        disabled={props.busy}
                        onClick={() => props.onOpenRun(run.runId)}
                      >
                        {`Open run from ${run.startedAt}`}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      )}

      {props.openCaseUuid !== null && (
        <section className="panel" aria-labelledby="history-heading">
          <div className="panel-head">
            <h2 id="history-heading">History</h2>
          </div>
          {props.history.length === 0 ? (
            <p className="muted" id="history-empty">
              This case has no saved revisions yet.
            </p>
          ) : (
            <table className="grid" aria-label="Saved revisions">
              <caption className="muted">Saved revisions, oldest first</caption>
              <thead>
                <tr>
                  <th scope="col">Revision</th>
                  <th scope="col">Note</th>
                  <th scope="col">Active</th>
                  <th scope="col">Actions</th>
                </tr>
              </thead>
              <tbody>
                {props.history.map((row) => (
                  <tr key={row.revisionId}>
                    <td>{`v${row.number}`}</td>
                    <td>{row.note ?? ""}</td>
                    <td>{row.active ? "active" : ""}</td>
                    <td>
                      <button
                        type="button"
                        className="secondary"
                        disabled={props.busy}
                        onClick={() => props.onRestore(row.revisionId)}
                      >
                        {`Restore v${row.number}`}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      )}
    </>
  );
}
