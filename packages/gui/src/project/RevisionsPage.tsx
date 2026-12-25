import type { RevisionSummary } from "@atomy/core";
import type { ReactNode } from "react";

export function RevisionsPage({ history, busy, onRestore }: {
  history: readonly RevisionSummary[];
  busy: boolean;
  onRestore(revisionId: string): void;
}): ReactNode {
  if (history.length === 0) {
    return <section className="sheet pad" id="history-empty"><h3>Not saved yet</h3></section>;
  }
  return (
    <ul className="sheet rows" aria-label="Saved revisions">
      {[...history].reverse().map((revision) => (
        <li className="row" key={revision.revisionId}>
          <strong className="version">v{revision.number}</strong>
          <span className="grow">
            {revision.note ?? "Saved"}
            <small>{new Date(revision.createdAt).toLocaleString()}</small>
          </span>
          {revision.active ? (
            <span className="badge good">Current</span>
          ) : (
            <button
              type="button"
              className="secondary compact"
              aria-label={`Restore v${revision.number}`}
              disabled={busy}
              onClick={() => onRestore(revision.revisionId)}
            >
              Restore
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}
