import { useState, type ReactNode } from "react";
import type { DatasetBinding, DatasetSummary } from "@atomy/core";

export interface DataPanelProps {
  readonly datasets: readonly DatasetSummary[];
  readonly binding: DatasetBinding | undefined;
  readonly canBind: boolean;
  onSearch(query: string): void;
  onBind(dataset: DatasetSummary, rows: readonly string[]): void;
  onUnbind(): void;
}

export function DataPanel(props: DataPanelProps): ReactNode {
  const [query, setQuery] = useState("");
  const [opened, setOpened] = useState<string | null>(null);
  const [rows, setRows] = useState<readonly string[]>([]);

  const selected =
    props.datasets.find((entry) => entry.uuid === (opened ?? props.binding?.uuid)) ?? null;

  const choose = (entry: DatasetSummary): void => {
    setOpened(entry.uuid);
    setRows(props.binding?.uuid === entry.uuid ? props.binding.rows : []);
  };

  return (
    <section className="panel" aria-labelledby="data-heading">
      <div className="panel-head">
        <h2 id="data-heading">Tables</h2>
        <span className="muted" id="dataset-count">
          {props.datasets.length === 1 ? "1 table" : `${props.datasets.length} tables`}
        </span>
      </div>

      <div className="field">
        <label htmlFor="dataset-search">Search tables</label>
        <input
          id="dataset-search"
          type="search"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            props.onSearch(event.target.value);
          }}
        />
      </div>

      {props.binding !== undefined && (
        <p className="muted" id="bound-dataset">
          {`This case runs ${props.binding.rows.length} ${
            props.binding.rows.length === 1 ? "row" : "rows"
          } of ${props.binding.name ?? props.binding.id ?? "a table"}.`}
        </p>
      )}

      {props.datasets.length === 0 ? (
        <p className="muted" id="datasets-empty">
          No data tables yet.
        </p>
      ) : (
        <table className="grid" aria-label="Data tables">
          <thead>
            <tr>
              <th scope="col">Table ID</th>
              <th scope="col">Name</th>
              <th scope="col">Revision</th>
              <th scope="col">Rows</th>
              <th scope="col" />
            </tr>
          </thead>
          <tbody>
            {props.datasets.map((entry) => (
              <tr key={entry.uuid}>
                <td>{entry.id}</td>
                <td>{entry.name}</td>
                <td>{entry.activeNumber === null ? "—" : `v${entry.activeNumber}`}</td>
                <td>{entry.rows.length}</td>
                <td>
                  <button type="button" className="secondary" onClick={() => choose(entry)}>
                    {`Open ${entry.id}`}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {selected !== null && (
        <section aria-labelledby="dataset-detail-heading" id="dataset-detail">
          <h3 id="dataset-detail-heading">{selected.name}</h3>
          <p className="muted">
            {props.canBind
              ? "Tick the rows this case should run with. Each row is its own result."
              : "To run a case with these rows, open the case and choose Use a dataset in Case details."}
          </p>

          <table className="grid" aria-label="Rows">
            <thead>
              <tr>
                {props.canBind && <th scope="col">Run</th>}
                <th scope="col">Row</th>
                {selected.columns.map((column) => (
                  <th scope="col" key={column.name}>
                    {`${column.name} (${column.type})`}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {selected.rows.map((row) => (
                <tr key={row.id}>
                  {props.canBind && (
                    <td>
                      <input
                        name="run-row"
                        type="checkbox"
                        aria-label={`Run row ${row.id}`}
                        checked={rows.includes(row.id)}
                        onChange={(event) =>
                          setRows(
                            event.target.checked
                              ? [...rows, row.id]
                              : rows.filter((entry) => entry !== row.id),
                          )
                        }
                      />
                    </td>
                  )}
                  <td>{row.id}</td>
                  {selected.columns.map((column) => (
                    <td key={column.name}>{row.values[column.name] ?? ""}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>

          {props.canBind && (
            <div className="actions">
              <button
                id="bind-dataset"
                type="button"
                disabled={rows.length === 0}
                onClick={() => props.onBind(selected, rows)}
              >
                Run this case over the selected rows
              </button>
              <button
                id="unbind-dataset"
                type="button"
                className="secondary"
                disabled={props.binding === undefined}
                onClick={() => props.onUnbind()}
              >
                Stop using a table
              </button>
            </div>
          )}
        </section>
      )}
    </section>
  );
}
