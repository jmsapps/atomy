import type { LibraryCaseRow } from "@atomy/core";
import { useState, type ReactNode } from "react";

export interface ReportsPanelProps {
  readonly cases: readonly LibraryCaseRow[];
  readonly busy: boolean;
  readonly progress: { done: number; total: number; tcid: string } | null;
  readonly result: {
    folder: string;
    workbook: string;
    cases: readonly { tcid: string; folder: string; images: number }[];
  } | null;
  onExport(caseUuids: readonly string[]): void;
  onInstructions(caseUuids: readonly string[]): void;
}

/** REPORT-02: choose cases, export one reviewed folder, see where it went. */
export function ReportsPanel(props: ReportsPanelProps): ReactNode {
  const [selected, setSelected] = useState<Record<string, boolean>>({});
  const chosen = props.cases.filter((row) => selected[row.uuid] === true).map((row) => row.uuid);

  return (
    <>
      <section className="panel" aria-labelledby="reports-heading">
        <div className="panel-head">
          <h2 id="reports-heading">Reports</h2>
          <span className="muted" id="reports-selected">
            {chosen.length === 1 ? "1 case selected" : `${chosen.length} cases selected`}
          </span>
        </div>
        <p className="muted">
          Every selected case is included, whether it passed, failed or never ran. Links inside
          the folder are relative, so it still works after you move it.
        </p>

        {props.cases.length === 0 ? (
          <p className="muted" id="reports-empty">
            There are no cases to report on yet.
          </p>
        ) : (
          <table className="grid" aria-label="Cases to report">
            <thead>
              <tr>
                <th scope="col">Include</th>
                <th scope="col">Case ID</th>
                <th scope="col">Title</th>
                <th scope="col">Last run</th>
              </tr>
            </thead>
            <tbody>
              {props.cases.map((row) => (
                <tr key={row.uuid}>
                  <td>
                    <input
                      type="checkbox"
                      aria-label={`Include ${row.tcid}`}
                      checked={selected[row.uuid] === true}
                      onChange={(event) =>
                        setSelected((current) => ({ ...current, [row.uuid]: event.target.checked }))
                      }
                    />
                  </td>
                  <td>{row.tcid}</td>
                  <td>{row.name}</td>
                  <td className="muted">
                    {row.lastRun === null
                      ? "never run"
                      : `${row.lastRun.outcome}${row.lastRun.stale ? " (stale)" : ""}`}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}

        <div className="actions">
          <button
            id="export-report"
            type="button"
            disabled={props.busy || chosen.length === 0}
            onClick={() => props.onExport(chosen)}
          >
            Export the report folder
          </button>
          <button
            type="button"
            className="secondary"
            disabled={props.busy || chosen.length === 0}
            onClick={() => props.onInstructions(chosen)}
          >
            Download Instructions.md
          </button>
        </div>

        {props.progress !== null && (
          <p className="muted" id="export-progress">
            {`Writing ${props.progress.done} of ${props.progress.total}: ${props.progress.tcid}`}
          </p>
        )}

        {props.result !== null && (
          <div id="export-result">
            <p className="status-open">The report folder is ready.</p>
            <p className="muted" id="export-folder">
              <code>{props.result.folder}</code>
            </p>
            <table className="grid" aria-label="Exported cases">
              <thead>
                <tr>
                  <th scope="col">Case ID</th>
                  <th scope="col">Folder</th>
                  <th scope="col">Images</th>
                </tr>
              </thead>
              <tbody>
                {props.result.cases.map((row) => (
                  <tr key={row.tcid}>
                    <td>{row.tcid}</td>
                    <td>
                      <code>{row.folder}</code>
                    </td>
                    <td>{row.images}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <p className="muted">
          New to the workbook journey? Follow{" "}
          <code>docs/practice-workbook-guide.md</code> — it imports two tabs, automates one
          case and opens the exported folder offline.
        </p>
      </section>
    </>
  );
}
