import type { CommandBody, ProjectRow } from "@atomy/core";
import { useState, type ReactNode } from "react";
import type { Refusal } from "../project/CasesPage.js";
import { Dialog } from "../ui/Dialog.js";
import { EnvironmentForm } from "./EnvironmentForm.js";
import { activeEnvironments, selectedEnvironment } from "./selection.js";

export function EnvironmentSetup({ project, onAsk, onClose }: {
  project: ProjectRow;
  onAsk(body: CommandBody): Promise<Refusal>;
  onClose(): void;
}): ReactNode {
  const selected = selectedEnvironment(project);
  const active = activeEnvironments(project);

  if (selected !== null) {
    return (
      <Dialog title={`Check ${selected.name} before first use`} onClose={onClose}>
        <p>It came from a project bundle. Atomy will open and run tests on its base URL{selected.sites.length > 0 && " and these other sites"}.</p>
        {selected.sites.length > 0 && (
          <ul className="small" aria-label="Other sites">
            {selected.sites.map((site) => <li key={site}>{site}</li>)}
          </ul>
        )}
        <EnvironmentForm
          key={selected.id}
          initial={selected}
          action="Use this environment"
          onCancel={onClose}
          onSave={(fields) => onAsk({ type: "update-environment", environmentId: selected.id, sites: selected.sites, ...fields })}
        />
      </Dialog>
    );
  }
  if (active.length === 0) {
    return (
      <Dialog title="Where does this project run?" onClose={onClose}>
        <EnvironmentForm
          action="Save and continue"
          onCancel={onClose}
          onSave={(fields) => onAsk({ type: "create-environment", sites: [], ...fields })}
        />
      </Dialog>
    );
  }
  return (
    <Dialog title="Choose an environment" onClose={onClose}>
      <EnvironmentChoice project={project} onAsk={onAsk} onClose={onClose} />
    </Dialog>
  );
}

function EnvironmentChoice({ project, onAsk, onClose }: Parameters<typeof EnvironmentSetup>[0]): ReactNode {
  const [chosen, setChosen] = useState<string | null>(null);
  const [refusal, setRefusal] = useState<Refusal>(null);
  return (
    <form
      className="stack"
      onSubmit={(event) => {
        event.preventDefault();
        if (chosen !== null) void onAsk({ type: "select-environment", environmentId: chosen }).then(setRefusal);
      }}
    >
      <fieldset className="stack">
        <legend className="hidden-text">Environment</legend>
        {activeEnvironments(project).map(({ id, name, baseUrl }) => (
          <label className="check" key={id}>
            <input type="radio" name="environment" checked={chosen === id} onChange={() => setChosen(id)} />
            <span className="grow">
              {name}
              <small>{baseUrl}</small>
            </span>
          </label>
        ))}
      </fieldset>
      {refusal !== null && <p className="error" role="alert">{refusal}</p>}
      <div className="split form-actions">
        <button type="button" className="ghost" onClick={onClose}>Cancel</button>
        <button type="submit" disabled={chosen === null}>Continue</button>
      </div>
    </form>
  );
}
