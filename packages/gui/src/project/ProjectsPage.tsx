import type { ProjectRow } from "@atomy/core";
import { useState, type ReactNode } from "react";
import { Icon } from "../recorder/Icon.js";
import { Dialog } from "../ui/Dialog.js";
import type { Refusal } from "./CasesPage.js";

function initials(name: string): string {
  const words = name.split(/\s+/).filter((word) => word !== "");
  return (words.length > 1 ? words.slice(0, 2).map((word) => word[0]) : [...(words[0] ?? "")].slice(0, 2))
    .join("")
    .toUpperCase();
}

function counted(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

function contents(project: ProjectRow): string {
  return [
    counted(project.cases, "case"),
    ...(project.blocks === 0 ? [] : [counted(project.blocks, "block")]),
    ...(project.suites === 0 ? [] : [counted(project.suites, "suite")]),
  ].join(" · ");
}

function opened(at: string | null): string {
  if (at === null) return "Not opened yet";
  const midnight = (date: Date): number => new Date(date).setHours(0, 0, 0, 0);
  const days = Math.round((midnight(new Date()) - midnight(new Date(at))) / 86_400_000);
  if (days <= 0) return "Opened today";
  return days === 1 ? "Opened yesterday" : `Opened ${days} days ago`;
}

export function ProjectsPage({ projects, busy, onCreate, onOpen }: {
  projects: readonly ProjectRow[] | null;
  busy: boolean;
  onCreate(name: string): Promise<Refusal>;
  onOpen(projectId: string): void;
}): ReactNode {
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState("");
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<Refusal>(null);

  const create = (
    <button type="button" id="new-project" disabled={projects === null} onClick={() => setNaming(true)}>
      <Icon name="add" />
      New project
    </button>
  );
  const empty = projects !== null && projects.length === 0;

  return (
    <div className={`container narrow projects${empty ? " empty" : ""}`}>
      <div className="split page-title">
        <h1>Projects</h1>
        {!empty && create}
      </div>
      {empty && <div className="center">{create}</div>}
      {projects !== null && projects.length > 0 && (
        <ul className="sheet rows" aria-label="Projects">
          {projects.map((project) => (
            <li className="row" key={project.id}>
              <span className="avatar" aria-hidden="true">{initials(project.name)}</span>
              <div className="grow">
                <strong>{project.name}</strong>
                <small>{contents(project)}</small>
              </div>
              <small>{opened(project.openedAt)}</small>
              <button
                type="button"
                className="ghost"
                aria-label={`Open ${project.name}`}
                disabled={busy}
                onClick={() => onOpen(project.id)}
              >
                Open <Icon name="right" />
              </button>
            </li>
          ))}
        </ul>
      )}
      {naming && (
        <Dialog title="New project" onClose={() => setNaming(false)}>
          <form
            className="stack"
            onSubmit={(event) => {
              event.preventDefault();
              if (name.trim() === "" || creating) return;
              setCreating(true);
              void onCreate(name.trim()).then((refusal) => {
                setCreating(false);
                setError(refusal);
              });
            }}
          >
            <label>
              Project name
              <input name="project-name" type="text" autoComplete="off" value={name} onChange={(event) => setName(event.target.value)} />
            </label>
            {error !== null && <p className="error" role="alert">{error}</p>}
            <div className="split">
              <button type="button" className="ghost" onClick={() => setNaming(false)}>Cancel</button>
              <button type="submit" disabled={creating || name.trim() === ""}>Create project</button>
            </div>
          </form>
        </Dialog>
      )}
    </div>
  );
}
