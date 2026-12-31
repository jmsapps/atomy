import type { CommandBody, EnvironmentRowMessage } from "@atomy/core";
import { useId, useState, type ReactNode } from "react";
import type { Refusal } from "../project/CasesPage.js";
import { Dialog } from "../ui/Dialog.js";

const allows = ({ baseUrl, sites }: EnvironmentRowMessage, site: string): boolean => baseUrl === site || sites.includes(site);

function whereUsed(environments: readonly EnvironmentRowMessage[], site: string): string {
  const users = environments.filter((environment) => allows(environment, site));
  if (users.length === environments.length && users.length > 1) return "All environments";
  return users.map(({ name, archived }) => (archived ? `${name} (archived)` : name)).join(", ");
}

export function OtherSites({ environments, attempt }: {
  environments: readonly EnvironmentRowMessage[];
  attempt(body: CommandBody): Promise<Refusal>;
}): ReactNode {
  const heading = useId();
  const [editing, setEditing] = useState<{ readonly site: string | null } | null>(null);
  const [refusal, setRefusal] = useState<Refusal>(null);
  const sites = [...new Set(environments.flatMap((environment) => environment.sites))].sort();
  const close = (): void => setEditing(null);

  return (
    <section className="stack other-sites" aria-labelledby={heading}>
      <div>
        <h2 id={heading}>Other sites</h2>
        <small>Add a site only if your tests leave the base URL, for example to sign in.</small>
      </div>
      {refusal !== null && <p className="notice bad" role="alert">{refusal}</p>}
      {sites.length > 0 && (
        <ul className="sheet rows" aria-labelledby={heading}>
          {sites.map((site) => (
            <li className="row environment-row" key={site}>
              <span className="grow">
                <strong>{site}</strong>
                <small>{whereUsed(environments, site)}</small>
              </span>
              <button type="button" className="ghost compact" aria-label={`Edit ${site}`} onClick={() => setEditing({ site })}>
                Edit
              </button>
              <button
                type="button"
                className="ghost compact"
                aria-label={`Remove ${site}`}
                onClick={() => void attempt({ type: "remove-site", site }).then(setRefusal)}
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
      <div>
        <button type="button" className="secondary" onClick={() => setEditing({ site: null })}>Add site</button>
      </div>
      {editing !== null && (
        <Dialog title={editing.site === null ? "Add site" : "Edit site"} onClose={close}>
          <SiteForm
            environments={environments}
            initial={editing.site}
            onCancel={close}
            onSave={async (site, environmentIds) => {
              const refused = await attempt({ type: "save-site", site, replaces: editing.site, environmentIds });
              if (refused === null) {
                setRefusal(null);
                close();
              }
              return refused;
            }}
          />
        </Dialog>
      )}
    </section>
  );
}

function SiteForm({ environments, initial, onSave, onCancel }: {
  environments: readonly EnvironmentRowMessage[];
  initial: string | null;
  onSave(site: string, environmentIds: readonly string[]): Promise<Refusal>;
  onCancel(): void;
}): ReactNode {
  const [site, setSite] = useState(initial ?? "");
  const [chosen, setChosen] = useState<readonly string[]>(
    environments.filter(({ sites }) => environments.length === 1 || (initial !== null && sites.includes(initial))).map(({ id }) => id),
  );
  const [saving, setSaving] = useState(false);
  const [refusal, setRefusal] = useState<Refusal>(null);
  const refusalId = useId();
  const address = site.trim().replace(/\/$/, "").toLowerCase();
  const choosable = environments.filter(({ baseUrl }) => baseUrl !== address).map(({ id }) => id);
  const ticked = chosen.filter((id) => choosable.includes(id));
  const all = choosable.length > 0 && ticked.length === choosable.length;

  const toggle = (id: string): void =>
    setChosen(chosen.includes(id) ? chosen.filter((entry) => entry !== id) : [...chosen, id]);

  const submit = async (): Promise<void> => {
    setSaving(true);
    setRefusal(await onSave(site, ticked));
    setSaving(false);
  };

  return (
    <form
      className="stack"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <label>
        Site
        <input
          name="site"
          type="text"
          autoComplete="off"
          spellCheck={false}
          placeholder="https://login.example.com"
          value={site}
          onChange={(event) => setSite(event.target.value)}
          {...(refusal === null ? {} : { "aria-invalid": true, "aria-describedby": refusalId })}
        />
      </label>
      {refusal !== null && <p className="error" role="alert" id={refusalId}>{refusal}</p>}
      <fieldset className="stack site-environments">
        <legend>Used in</legend>
        {environments.length > 1 && (
          <label className="check">
            <input
              type="checkbox"
              checked={all}
              disabled={choosable.length === 0}
              ref={(box) => {
                if (box !== null) box.indeterminate = !all && ticked.length > 0;
              }}
              onChange={() => setChosen(all ? [] : choosable)}
            />
            <strong>All environments</strong>
          </label>
        )}
        {environments.map(({ id, name, baseUrl, archived }) => (
          <label className="check" key={id}>
            <input
              type="checkbox"
              checked={baseUrl === address || chosen.includes(id)}
              disabled={baseUrl === address}
              onChange={() => toggle(id)}
            />
            <span className="grow">
              {name}
              {baseUrl === address ? <small>Already its base URL</small> : archived && <small>Archived</small>}
            </span>
          </label>
        ))}
      </fieldset>
      <div className="split form-actions">
        <button type="button" className="ghost" onClick={onCancel}>Cancel</button>
        <button type="submit" disabled={saving || site.trim() === "" || ticked.length === 0}>
          {initial === null ? "Add site" : "Save"}
        </button>
      </div>
    </form>
  );
}
