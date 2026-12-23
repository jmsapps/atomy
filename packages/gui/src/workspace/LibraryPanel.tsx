import type {
  LibraryCaseRow,
  LibraryGroupRow,
  ProjectRow,
  RevisionSummary,
  RunSummaryMessage,
} from "@atomy/core";
import { useEffect, useRef, useState, type ReactNode } from "react";

export interface ImportPreviewMessage {
  readonly sheets: readonly { name: string; rowCount: number; included: boolean; reason: string | null }[];
  readonly rows: readonly { tcid: string; name: string; sheet: string; row: number; decision: string; reason: string | null }[];
  readonly problems: readonly { sheet: string; row: number | null; column: string | null; reason: string }[];
  readonly newCases: number;
  readonly unchanged: number;
  readonly conflicts: number;
  readonly committable: boolean;
}

export interface LibraryPanelProps {
  readonly cases: readonly LibraryCaseRow[];
  readonly openCaseUuid: string | null;
  readonly history: readonly RevisionSummary[];
  readonly runs: readonly RunSummaryMessage[];
  readonly busy: boolean;
  /** REPORT-02: ask the library for the runs matching these filters. */
  onFindRuns?(filter: { outcome: string; from: string; scope: "case" | "active" }): void;
  onSearch(query: string, includeArchived: boolean): void;
  /** PROJ-02: answers false when the ID is refused, so the input survives. */
  onCreate(tcid: string, name: string): void | Promise<boolean>;
  onOpen(caseUuid: string): void;
  onArchive(caseUuid: string, archived: boolean): void;
  onDuplicate(caseUuid: string, tcid: string): void;
  onRestore(revisionId: string): void;
  onOpenRun(runId: string): void;
  /** PROJ-01: the projects in this workspace, and which one is open. */
  readonly projects: readonly ProjectRow[];
  /** PROJ-03: the open project's groups, Ungrouped excluded. */
  readonly groups: readonly LibraryGroupRow[];
  readonly ungrouped: number;
  readonly projectError: string;
  onCreateProject(name: string): void;
  onSwitchProject(projectId: string): void;
  /** NAV-01: the optional project URL offered on the start page. */
  onSetProjectUrl(url: string): void;
  onCreateGroup(name: string): void;
  onMoveCase(caseUuid: string, groupId: string | null): void;
  onRemoveGroup(groupId: string, destinationGroupId: string | null): void;
  readonly importPreview: ImportPreviewMessage | null;
  readonly importError: string;
  onUploadWorkbook(file: File): void;
  onCommitImport(tcids: readonly string[]): void;
  onCancelImport(): void;
}

export function LibraryPanel(props: LibraryPanelProps): ReactNode {
  const [query, setQuery] = useState("");
  const [includeArchived, setIncludeArchived] = useState(false);
  const [outcome, setOutcome] = useState("");
  const [from, setFrom] = useState("");
  const [scope, setScope] = useState<"case" | "active">("case");
  const fileInput = useRef<HTMLInputElement>(null);
  const [tcid, setTcid] = useState("");
  const [name, setName] = useState("");
  const [projectName, setProjectName] = useState("");
  const [groupName, setGroupName] = useState("");
  const [projectUrl, setProjectUrl] = useState("");
  const [removing, setRemoving] = useState<string | null>(null);
  const [destination, setDestination] = useState("");
  const current = props.projects.find((project) => project.current) ?? null;
  const savedProjectUrl = current?.startUrl ?? "";
  useEffect(() => {
    setProjectUrl(savedProjectUrl);
  }, [savedProjectUrl]);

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

      <section className="panel" aria-labelledby="import-heading">
        <div className="panel-head">
          <h2 id="import-heading">Import a workbook</h2>
        </div>
        <div className="field">
          <label htmlFor="workbook-file">Workbook (.xlsx)</label>
          <input
            id="workbook-file"
            ref={fileInput}
            type="file"
            accept=".xlsx"
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file !== undefined) props.onUploadWorkbook(file);
            }}
          />
        </div>

        {props.importError !== "" && (
          <p className="error" role="alert" id="import-error">
            {props.importError}
          </p>
        )}

        {props.importPreview !== null && (
          <div id="import-preview">
            <p id="import-counts" className="muted">
              {`${props.importPreview.newCases} new, ${props.importPreview.unchanged} unchanged, ${props.importPreview.conflicts} conflicts`}
            </p>

            <table className="grid" aria-label="Worksheets">
              <thead>
                <tr>
                  <th scope="col">Sheet</th>
                  <th scope="col">Rows</th>
                  <th scope="col">State</th>
                </tr>
              </thead>
              <tbody>
                {props.importPreview.sheets.map((sheet) => (
                  <tr key={sheet.name}>
                    <td>{sheet.name}</td>
                    <td>{sheet.rowCount}</td>
                    <td className="muted">{sheet.included ? "included" : `excluded: ${sheet.reason ?? ""}`}</td>
                  </tr>
                ))}
              </tbody>
            </table>

            {props.importPreview.problems.length > 0 && (
              <table className="grid" aria-label="Workbook problems">
                <thead>
                  <tr>
                    <th scope="col">Sheet</th>
                    <th scope="col">Row</th>
                    <th scope="col">Column</th>
                    <th scope="col">Problem</th>
                  </tr>
                </thead>
                <tbody>
                  {props.importPreview.problems.map((problem, index) => (
                    <tr key={index} className="failed-row">
                      <td>{problem.sheet}</td>
                      <td>{problem.row ?? ""}</td>
                      <td>{problem.column ?? ""}</td>
                      <td>{problem.reason}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}

            {props.importPreview.rows.length > 0 && (
              <table className="grid" aria-label="Rows to import">
                <thead>
                  <tr>
                    <th scope="col">Case ID</th>
                    <th scope="col">Title</th>
                    <th scope="col">Sheet</th>
                    <th scope="col">Decision</th>
                  </tr>
                </thead>
                <tbody>
                  {props.importPreview.rows.map((row) => (
                    <tr key={`${row.sheet}-${row.row}`}>
                      <td>{row.tcid}</td>
                      <td>{row.name}</td>
                      <td>{row.sheet}</td>
                      <td className={row.decision === "conflict" ? "error" : "muted"}>
                        {row.decision}
                        {row.reason === null ? "" : ` — ${row.reason}`}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}

            <div className="actions">
              <button
                id="confirm-import"
                type="button"
                disabled={props.busy || !props.importPreview.committable}
                onClick={() => {
                  props.onCommitImport(
                    props.importPreview!.rows.filter((row) => row.decision === "new").map((row) => row.tcid),
                  );
                  if (fileInput.current !== null) fileInput.current.value = "";
                }}
              >
                Import the new cases
              </button>
              <button
                id="cancel-import"
                type="button"
                className="secondary"
                onClick={() => {
                  props.onCancelImport();
                  if (fileInput.current !== null) fileInput.current.value = "";
                }}
              >
                Cancel
              </button>
            </div>
          </div>
        )}
      </section>

      <section className="panel" role="region" aria-labelledby="project-heading">
        <div className="panel-head">
          <h2 id="project-heading">Project</h2>
        </div>
        <div className="field">
          <label htmlFor="project-select">Current project</label>
          <select
            id="project-select"
            value={current?.id ?? ""}
            disabled={props.busy}
            onChange={(event) => props.onSwitchProject(event.target.value)}
          >
            {props.projects.map((project) => (
              <option key={project.id} value={project.id}>
                {project.name}
              </option>
            ))}
          </select>
        </div>
        {props.projectError !== "" && <p role="alert">{props.projectError}</p>}
        <div className="field">
          <label htmlFor="project-url">Project URL</label>
          <input
            id="project-url"
            type="text"
            autoComplete="off"
            spellCheck={false}
            placeholder="optional"
            value={projectUrl}
            onChange={(event) => setProjectUrl(event.target.value)}
          />
        </div>
        <div className="actions">
          <button
            type="button"
            className="secondary"
            disabled={props.busy || projectUrl.trim() === savedProjectUrl}
            onClick={() => props.onSetProjectUrl(projectUrl.trim())}
          >
            Save project URL
          </button>
        </div>
        <p className="muted" id="project-url-note">
          Offered on the start page. It never overrides a saved test destination.
        </p>
        <div className="field">
          <label htmlFor="new-project">New project</label>
          <input
            id="new-project"
            type="text"
            value={projectName}
            onChange={(event) => setProjectName(event.target.value)}
          />
        </div>
        <div className="actions">
          <button
            type="button"
            disabled={props.busy || projectName.trim() === ""}
            onClick={() => {
              props.onCreateProject(projectName.trim());
              setProjectName("");
            }}
          >
            Create project
          </button>
        </div>
      </section>

      <section className="panel" aria-labelledby="groups-heading">
        <div className="panel-head">
          <h2 id="groups-heading">Groups</h2>
        </div>
        <ul className="group-list">
          <li>Ungrouped · {props.ungrouped}</li>
          {props.groups.map((group) => (
            <li key={group.id}>
              <span>
                {group.name} · {group.cases}
              </span>
              <button
                type="button"
                disabled={props.busy}
                aria-label={`Remove group ${group.name}`}
                onClick={() => {
                  setRemoving(group.id);
                  setDestination("");
                }}
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
        {removing !== null && (
          <div className="field" role="group" aria-label="Remove group">
            {/* PROJ-03: say how many cases move, and where, before removing. */}
            <p>
              {props.groups.find((group) => group.id === removing)?.cases ?? 0} case(s) will move.
            </p>
            <label htmlFor="group-destination">Move them to</label>
            <select
              id="group-destination"
              value={destination}
              onChange={(event) => setDestination(event.target.value)}
            >
              <option value="">Ungrouped</option>
              {props.groups
                .filter((group) => group.id !== removing)
                .map((group) => (
                  <option key={group.id} value={group.id}>
                    {group.name}
                  </option>
                ))}
            </select>
            <div className="actions">
              <button
                type="button"
                disabled={props.busy}
                onClick={() => {
                  props.onRemoveGroup(removing, destination === "" ? null : destination);
                  setRemoving(null);
                }}
              >
                Remove group
              </button>
              <button type="button" onClick={() => setRemoving(null)}>
                Keep group
              </button>
            </div>
          </div>
        )}
        <div className="field">
          <label htmlFor="new-group">New group</label>
          <input
            id="new-group"
            type="text"
            value={groupName}
            onChange={(event) => setGroupName(event.target.value)}
          />
        </div>
        <div className="actions">
          <button
            type="button"
            disabled={props.busy || groupName.trim() === ""}
            onClick={() => {
              props.onCreateGroup(groupName.trim());
              setGroupName("");
            }}
          >
            Create group
          </button>
        </div>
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
              void Promise.resolve(props.onCreate(tcid, name === "" ? tcid : name)).then(
                (created) => {
                  // A refused ID keeps what the analyst typed, so one edit fixes it.
                  if (created === false) return;
                  setTcid("");
                  setName("");
                },
              );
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

          {props.onFindRuns !== undefined && (
            <div className="actions" id="history-filters">
              <div className="field">
                <label htmlFor="history-outcome">Result</label>
                <select
                  id="history-outcome"
                  value={outcome}
                  onChange={(event) => {
                    setOutcome(event.target.value);
                    props.onFindRuns!({ outcome: event.target.value, from, scope });
                  }}
                >
                  <option value="">Any result</option>
                  <option value="passed">passed</option>
                  <option value="failed">failed</option>
                  <option value="blocked">blocked</option>
                  <option value="incomplete">incomplete</option>
                  <option value="cancelled">cancelled</option>
                  <option value="needs-review">needs-review</option>
                  <option value="not-executed">not-executed</option>
                </select>
              </div>
              <div className="field">
                <label htmlFor="history-from">On or after</label>
                <input
                  id="history-from"
                  type="date"
                  value={from}
                  onChange={(event) => {
                    setFrom(event.target.value);
                    props.onFindRuns!({ outcome, from: event.target.value, scope });
                  }}
                />
              </div>
              <div className="field">
                <label htmlFor="history-scope">Revision</label>
                <select
                  id="history-scope"
                  value={scope}
                  onChange={(event) => {
                    setScope(event.target.value as "case" | "active");
                    props.onFindRuns!({ outcome, from, scope: event.target.value as "case" | "active" });
                  }}
                >
                  <option value="case">Every revision of this case</option>
                  <option value="active">The active revision only</option>
                </select>
              </div>
            </div>
          )}

          {props.runs.length === 0 ? (
            <p className="muted" id="runs-empty">
              No run matches these filters.
            </p>
          ) : (
            <table className="grid" aria-label="Past runs">
              <caption className="muted">Past runs, newest first</caption>
              <thead>
                <tr>
                  <th scope="col">Started</th>
                  <th scope="col">Outcome</th>
                  <th scope="col">Environment</th>
                  <th scope="col">Row</th>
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
                    <td>{run.datasetRowId ?? "—"}</td>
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
