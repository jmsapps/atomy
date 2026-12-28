import { sameSite, type CredentialEntry, type MissingBinding } from "@atomy/core";
import { useState, type ReactNode } from "react";

export function MissingValuesPanel({ missing, entries, ready, notice, busy, onCreate, onUse, onRun, onCancel }: {
  missing: readonly MissingBinding[];
  entries: readonly CredentialEntry[];
  ready: boolean;
  notice: ReactNode;
  busy: boolean;
  onCreate(entry: MissingBinding, localName: string, value: string): void;
  onUse(entry: MissingBinding, fromValueId: string): void;
  onRun(): void;
  onCancel(): void;
}) {
  const unbound = missing.filter((entry) => !entries.some((saved) =>
    saved.stored && saved.referenceId === entry.referenceId && sameSite(saved.site, entry.site)));
  return <section className="panel" aria-labelledby="missing-values-title">
    <h2 id="missing-values-title">Saved values this run needs</h2>
    <p>These aren’t in your vault for this site. Saving one here fixes every test that uses it.</p>
    {notice}
    {missing.map((entry) => <MissingValue key={`${entry.referenceId} ${entry.site}`} entry={entry}
      entries={entries} bound={!unbound.includes(entry)} disabled={busy || !ready}
      onCreate={onCreate} onUse={onUse} />)}
    <div className="actions">
      <button type="button" disabled={busy || unbound.length > 0} onClick={onRun}>Continue run</button>
      <button type="button" className="secondary" onClick={onCancel}>Cancel run</button>
    </div>
  </section>;
}

function MissingValue({ entry, entries, bound, disabled, onCreate, onUse }: {
  entry: MissingBinding;
  entries: readonly CredentialEntry[];
  bound: boolean;
  disabled: boolean;
  onCreate(entry: MissingBinding, localName: string, value: string): void;
  onUse(entry: MissingBinding, fromValueId: string): void;
}) {
  const [existing, setExisting] = useState("");
  const [localName, setLocalName] = useState(entry.field);
  const [value, setValue] = useState("");
  const choices = entries.filter((saved, at) =>
    saved.stored && entries.findIndex((other) => other.valueId === saved.valueId) === at);
  const hidden = entry.role === "password" || entry.role === "pin";
  return <fieldset className="missing-value">
    <legend>{entry.field}</legend>
    <p className="muted">{entry.role} at {entry.site}. Used by {entry.usedBy.join(", ")}.</p>
    {bound ? <p className="saved-values-done">Confirmed.</p> : <>
      <div className="missing-value-row">
        <label>
          New value
          <input name="new-value" type={hidden ? "password" : "text"} autoComplete="off" data-lpignore="true" value={value}
            onChange={(event) => setValue(event.target.value)} />
        </label>
        <label>
          New local name
          <input name="value-name" type="text" autoComplete="off" value={localName} onChange={(event) => setLocalName(event.target.value)} />
        </label>
        <button type="button" disabled={disabled || localName.trim() === "" || value === ""} onClick={() => {
          onCreate(entry, localName.trim(), value);
          setValue("");
        }}>Save for {entry.field}</button>
      </div>
      {choices.length > 0 && <div className="missing-value-row">
        <label>
          Existing value
          <select name="saved-value" value={existing} onChange={(event) => setExisting(event.target.value)}>
            <option value="">Choose a saved value</option>
            {choices.map((saved) => <option key={saved.valueId} value={saved.valueId}>
              {saved.localName} ({saved.role}, {saved.site})
            </option>)}
          </select>
        </label>
        <button type="button" className="secondary" disabled={disabled || existing === ""} onClick={() => onUse(entry, existing)}>
          Use for {entry.field}
        </button>
      </div>}
    </>}
  </fieldset>;
}
