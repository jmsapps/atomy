import type { MissingBinding } from "@atomy/core";
import { useState } from "react";
import type { SavedValueEntry } from "./SavedValuePanel.js";

export function MissingValuesPanel({ missing, entries, available, busy, onCreate, onUse, onRun, onCancel }: {
  missing: readonly MissingBinding[];
  entries: readonly SavedValueEntry[];
  available: boolean;
  busy: boolean;
  onCreate(entry: MissingBinding, localName: string, value: string): void;
  onUse(entry: MissingBinding, fromReferenceId: string): void;
  onRun(): void;
  onCancel(): void;
}) {
  const unbound = missing.filter((entry) => !entries.some((saved) => saved.referenceId === entry.referenceId));
  return <section className="panel" aria-labelledby="missing-values-title">
    <h2 id="missing-values-title">Saved values this run needs</h2>
    <p>Nothing is filled until you confirm each value for its site and run.</p>
    {missing.map((entry) => <MissingValue key={entry.referenceId} entry={entry}
      entries={entries} bound={!unbound.includes(entry)} disabled={busy || !available}
      onCreate={onCreate} onUse={onUse} />)}
    <div className="actions">
      <button type="button" disabled={busy || unbound.length > 0} onClick={onRun}>Continue run</button>
      <button type="button" className="secondary" onClick={onCancel}>Cancel run</button>
    </div>
  </section>;
}

function MissingValue({ entry, entries, bound, disabled, onCreate, onUse }: {
  entry: MissingBinding;
  entries: readonly SavedValueEntry[];
  bound: boolean;
  disabled: boolean;
  onCreate(entry: MissingBinding, localName: string, value: string): void;
  onUse(entry: MissingBinding, fromReferenceId: string): void;
}) {
  const [existing, setExisting] = useState("");
  const [localName, setLocalName] = useState("");
  const [value, setValue] = useState("");
  const hidden = entry.role === "password" || entry.role === "pin";
  return <fieldset>
    <legend>{entry.field}</legend>
    <p>{entry.role} at {entry.site}. Used by {entry.usedBy.join(", ")}.</p>
    {bound ? <p>Confirmed.</p> : <>
      <label>
        Existing value
        <select value={existing} onChange={(event) => setExisting(event.target.value)}>
          <option value="">Choose a saved value</option>
          {entries.map((saved) => <option key={saved.referenceId} value={saved.referenceId}>
            {saved.localName} ({saved.role}, {saved.site})
          </option>)}
        </select>
      </label>
      <button type="button" disabled={disabled || existing === ""} onClick={() => onUse(entry, existing)}>
        Use for {entry.field}
      </button>
      <label>
        New local name
        <input type="text" autoComplete="off" value={localName} onChange={(event) => setLocalName(event.target.value)} />
      </label>
      <label>
        New value
        <input type={hidden ? "password" : "text"} autoComplete="off" data-lpignore="true" value={value}
          onChange={(event) => setValue(event.target.value)} />
      </label>
      <button type="button" disabled={disabled || localName.trim() === "" || value === ""} onClick={() => {
        onCreate(entry, localName.trim(), value);
        setValue("");
      }}>Save for {entry.field}</button>
    </>}
  </fieldset>;
}
