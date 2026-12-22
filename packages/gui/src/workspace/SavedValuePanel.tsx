import type { CredentialRole } from "@atomy/core";
import { useEffect, useState, type ReactNode } from "react";

export interface SavedValueEntry {
  readonly referenceId: string;
  readonly localName: string;
  readonly role: CredentialRole;
  readonly site: string;
  readonly field: string;
}

export interface PendingCredentialRequest {
  readonly mode: "use" | "create";
  readonly site: string;
  readonly field: string;
  readonly role: CredentialRole;
}

export interface SavedValuePanelProps {
  readonly request: PendingCredentialRequest | null;
  readonly entries: readonly SavedValueEntry[];
  readonly store: { readonly available: boolean; readonly reason: string | null };
  readonly busy: boolean;
  readonly revealed: { readonly referenceId: string; readonly value: string } | null;
  onSave(details: { role: CredentialRole; localName: string; value: string }): void;
  onUse(referenceId: string): void;
  onCancel(): void;
  onRename(referenceId: string, localName: string): void;
  onReveal(referenceId: string): void;
  onRevoke(referenceId: string): void;
}

const ROLE_LABELS: Record<CredentialRole, string> = {
  username: "Username",
  password: "Password",
  pin: "PIN",
  other: "Other",
};

function sensitive(role: CredentialRole): boolean {
  return role === "password" || role === "pin";
}

export function SavedValuePanel(props: SavedValuePanelProps): ReactNode {
  const request = props.request;
  const [role, setRole] = useState<CredentialRole>("username");
  const [localName, setLocalName] = useState("");
  const [value, setValue] = useState("");
  const [renaming, setRenaming] = useState<Record<string, string>>({});

  useEffect(() => {
    if (request === null) return;
    setRole(request.role);
    setLocalName("");
    setValue("");
  }, [request]);

  const compatible = props.entries.filter(
    (entry) => request !== null && entry.site === request.site && entry.role === request.role,
  );

  return (
    <section className="panel" role="region" aria-label="Saved values">
      <div className="panel-head">
        <h2 id="saved-values-heading">Saved values</h2>
        <span className="muted" id="saved-values-count">
          {props.entries.length === 1 ? "1 value" : `${props.entries.length} values`}
        </span>
      </div>

      {!props.store.available && (
        <p className="error" role="alert" id="vault-unavailable">
          {props.store.reason}
        </p>
      )}

      {request !== null && (
        <div className="panel-notice" id="saved-value-prompt">
          <h3>
            {request.mode === "create" ? "Save a value for" : "Use a saved value for"} {request.field}
          </h3>
          <p className="muted" id="saved-value-site">
            Site <code>{request.site}</code> · Field {request.field}
          </p>

          {request.mode === "use" ? (
            compatible.length === 0 ? (
              <p className="muted" id="no-compatible-values">
                No saved value here matches this site and role yet.
              </p>
            ) : (
              <ul className="group-list">
                {compatible.map((entry) => (
                  <li key={entry.referenceId}>
                    <span>
                      {entry.localName} · {ROLE_LABELS[entry.role]}
                    </span>
                    <button
                      type="button"
                      disabled={props.busy || !props.store.available}
                      onClick={() => props.onUse(entry.referenceId)}
                    >
                      Fill with {entry.localName}
                    </button>
                  </li>
                ))}
              </ul>
            )
          ) : (
            <>
              <div className="field">
                <label htmlFor="saved-value-role">Use as</label>
                <select
                  id="saved-value-role"
                  value={role}
                  onChange={(event) => setRole(event.target.value as CredentialRole)}
                >
                  {(Object.keys(ROLE_LABELS) as CredentialRole[]).map((option) => (
                    <option key={option} value={option}>
                      {ROLE_LABELS[option]}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label htmlFor="saved-value-name">Local name</label>
                <input
                  id="saved-value-name"
                  type="text"
                  autoComplete="off"
                  value={localName}
                  onChange={(event) => setLocalName(event.target.value)}
                />
              </div>
              <div className="field">
                <label htmlFor="saved-value-value">Value</label>
                <input
                  id="saved-value-value"
                  type={sensitive(role) ? "password" : "text"}
                  autoComplete="off"
                  data-lpignore="true"
                  value={value}
                  onChange={(event) => setValue(event.target.value)}
                />
              </div>
            </>
          )}

          <div className="actions">
            <button type="button" className="secondary" id="cancel-saved-value" onClick={props.onCancel}>
              Cancel
            </button>
            {request.mode === "create" && (
              <button
                type="button"
                id="save-and-fill"
                disabled={
                  props.busy || !props.store.available || localName.trim() === "" || value === ""
                }
                onClick={() => {
                  props.onSave({ role, localName: localName.trim(), value });
                  setValue("");
                }}
              >
                Save and fill
              </button>
            )}
          </div>
          <p className="muted">Filling never submits. Cancel records nothing.</p>
        </div>
      )}

      {props.entries.length > 0 && (
        <table className="grid" aria-label="Saved values in this project">
          <thead>
            <tr>
              <th scope="col">Name</th>
              <th scope="col">Use as</th>
              <th scope="col">Site</th>
              <th scope="col">Field</th>
              <th scope="col">Manage</th>
            </tr>
          </thead>
          <tbody>
            {props.entries.map((entry) => (
              <tr key={entry.referenceId}>
                <td>
                  <input
                    type="text"
                    aria-label={`Name for ${entry.localName}`}
                    value={renaming[entry.referenceId] ?? entry.localName}
                    onChange={(event) =>
                      setRenaming((current) => ({
                        ...current,
                        [entry.referenceId]: event.target.value,
                      }))
                    }
                  />
                </td>
                <td className="muted">{ROLE_LABELS[entry.role]}</td>
                <td className="muted">{entry.site}</td>
                <td className="muted">{entry.field}</td>
                <td>
                  <button
                    type="button"
                    disabled={
                      props.busy ||
                      (renaming[entry.referenceId] ?? entry.localName).trim() === entry.localName
                    }
                    onClick={() => {
                      props.onRename(
                        entry.referenceId,
                        (renaming[entry.referenceId] ?? entry.localName).trim(),
                      );
                      setRenaming((current) => {
                        const { [entry.referenceId]: _removed, ...rest } = current;
                        return rest;
                      });
                    }}
                  >
                    Rename
                  </button>
                  <button
                    type="button"
                    className="secondary"
                    disabled={props.busy || !props.store.available}
                    onClick={() => props.onReveal(entry.referenceId)}
                  >
                    Reveal {entry.localName}
                  </button>
                  <button
                    type="button"
                    className="secondary"
                    disabled={props.busy}
                    onClick={() => props.onRevoke(entry.referenceId)}
                  >
                    Revoke {entry.localName}
                  </button>
                  {props.revealed?.referenceId === entry.referenceId && (
                    <output aria-label={`Revealed ${entry.localName}`}>{props.revealed.value}</output>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <p className="muted" id="saved-values-note">
        Values are kept in this machine's protected storage. Only their names and
        where they are used travel with a case.
      </p>
    </section>
  );
}
