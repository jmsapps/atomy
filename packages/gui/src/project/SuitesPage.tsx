import type { CollectionsEvent, LibraryCaseRow } from "@atomy/core";
import { useRef, useState, type ReactNode } from "react";
import { Icon } from "../recorder/Icon.js";
import { Dialog } from "../ui/Dialog.js";
import { caseCount, type Refusal } from "./CasesPage.js";

type Suite = CollectionsEvent["suites"][number];

export function SuiteDialog({ title, name, cases, members, choosing, onClose, onSave }: {
  title: string;
  name: string;
  cases: readonly LibraryCaseRow[];
  members: readonly string[];
  choosing: boolean;
  onClose(): void;
  onSave(name: string, members: readonly string[]): Promise<Refusal>;
}): ReactNode {
  const [value, setValue] = useState(name);
  const [chosen, setChosen] = useState(members);
  const [error, setError] = useState<Refusal>(null);
  const [saving, setSaving] = useState(false);
  const listed = choosing ? cases : chosen.flatMap((uuid) => cases.find((row) => row.uuid === uuid) ?? []);

  return (
    <Dialog title={title} onClose={onClose}>
      <form
        className="stack"
        onSubmit={(event) => {
          event.preventDefault();
          if (value.trim() === "" || chosen.length === 0) return;
          setSaving(true);
          void onSave(value.trim(), chosen).then((refusal) => {
            setSaving(false);
            if (refusal === null) onClose();
            else setError(refusal);
          });
        }}
      >
        <label>
          Suite name
          <input name="suite-name" type="text" autoComplete="off" value={value} onChange={(event) => setValue(event.target.value)} />
        </label>
        <strong>{chosen.length} selected</strong>
        <ul className="members" aria-label="Cases in this suite">
          {listed.map((row) =>
            choosing ? (
              <li key={row.uuid}>
                <label className="check">
                  <input
                    name="suite-case"
                    type="checkbox"
                    checked={chosen.includes(row.uuid)}
                    onChange={(event) =>
                      setChosen(
                        event.target.checked
                          ? [...chosen, row.uuid]
                          : chosen.filter((uuid) => uuid !== row.uuid),
                      )
                    }
                  />
                  <span className="id">{row.tcid}</span>
                  {row.name}
                </label>
              </li>
            ) : (
              <li key={row.uuid}>
                <span className="id">{row.tcid}</span>
                {row.name}
              </li>
            ),
          )}
        </ul>
        {error !== null && <p className="error" role="alert">{error}</p>}
        <hr />
        <div className="split">
          <button type="button" className="ghost" onClick={onClose}>Cancel</button>
          <button type="submit" disabled={saving || value.trim() === "" || chosen.length === 0}>Save</button>
        </div>
      </form>
    </Dialog>
  );
}

export function SuitesPage({ suites, cases, busy, running, onRun, onSave }: {
  suites: readonly Suite[];
  cases: readonly LibraryCaseRow[];
  busy: boolean;
  running: boolean;
  onRun(suite: Suite): void;
  onSave(suite: Suite, name: string, members: readonly string[]): Promise<Refusal>;
}): ReactNode {
  const [editing, setEditing] = useState<Suite | null>(null);
  const latest = useRef(suites);
  latest.current = suites;

  if (suites.length === 0) {
    return (
      <section className="sheet pad" id="suites-empty">
        <h3>No suites yet</h3>
        <small>In Cases, tick the cases you want to run together, then choose Save as suite.</small>
      </section>
    );
  }

  return (
    <>
      <ul className="sheet rows" aria-label="Suites">
        {suites.map((suite) => (
          <li className="row" key={suite.uuid}>
            <strong className="grow">{suite.name}</strong>
            <small>{caseCount(suite.entries.length)}</small>
            <button
              type="button"
              className="secondary compact"
              aria-label={`Edit ${suite.name}`}
              disabled={busy}
              onClick={() => setEditing(suite)}
            >
              Edit
            </button>
            <button
              type="button"
              className="secondary compact"
              aria-label={`Run ${suite.name}`}
              disabled={busy || running}
              onClick={() => onRun(suite)}
            >
              <Icon name="run" />
              Run
            </button>
          </li>
        ))}
      </ul>
      {editing !== null && (
        <SuiteDialog
          title="Edit suite"
          name={editing.name}
          cases={cases.filter((row) => !row.archived)}
          members={[...new Set(editing.entries.map((entry) => entry.caseUuid))]}
          choosing
          onClose={() => setEditing(null)}
          onSave={async (name, members) => {
            const refusal = await onSave(editing, name, members);
            const current = latest.current.find((suite) => suite.uuid === editing.uuid);
            if (refusal !== null && current !== undefined) setEditing({ ...editing, revisionId: current.revisionId });
            return refusal;
          }}
        />
      )}
    </>
  );
}
