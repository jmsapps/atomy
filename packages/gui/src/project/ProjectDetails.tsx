import type { ProjectRow } from "@atomy/core";
import { useState, type ReactNode } from "react";
import type { Refusal } from "./CasesPage.js";

export interface ProjectChanges {
  readonly name: string;
  readonly description: string;
  readonly url: string;
}

export function ProjectDetails({ project, onSave }: {
  project: ProjectRow;
  onSave(changes: ProjectChanges): Promise<Refusal>;
}): ReactNode {
  const [name, setName] = useState(project.name);
  const [description, setDescription] = useState(project.description);
  const [url, setUrl] = useState(project.startUrl ?? "");
  const [saving, setSaving] = useState(false);
  const [outcome, setOutcome] = useState<{ readonly refusal: Refusal } | null>(null);
  const edited = (change: () => void): void => {
    setOutcome(null);
    change();
  };

  return (
    <form
      className="sheet pad stack"
      onSubmit={(event) => {
        event.preventDefault();
        setSaving(true);
        void onSave({ name: name.trim(), description: description.trim(), url: url.trim() }).then((refusal) => {
          setSaving(false);
          setOutcome({ refusal });
        });
      }}
    >
      <label>
        Project name
        <input name="project-name" type="text" autoComplete="off" value={name} onChange={(event) => edited(() => setName(event.target.value))} />
      </label>
      <label>
        Description
        <textarea name="project-description" rows={2} value={description} onChange={(event) => edited(() => setDescription(event.target.value))} />
      </label>
      <label>
        Project URL
        <input
          id="project-url"
          type="text"
          autoComplete="off"
          spellCheck={false}
          placeholder="Optional"
          value={url}
          onChange={(event) => edited(() => setUrl(event.target.value))}
        />
        <small>Open browser starts here. Saved cases keep their own destinations.</small>
      </label>
      {outcome !== null && outcome.refusal !== null && <p className="error" role="alert">{outcome.refusal}</p>}
      <div className="split">
        <span className="good-text" role="status">{outcome?.refusal === null ? "Saved." : ""}</span>
        <button type="submit" disabled={saving || name.trim() === ""}>Save details</button>
      </div>
    </form>
  );
}
