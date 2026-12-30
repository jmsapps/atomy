import type { ProjectRow } from "@atomy/core";
import { useState, type ReactNode } from "react";
import { BackLink } from "../ui/BackLink.js";
import { Menu } from "../ui/Menu.js";
import { DeleteProjectDialog } from "./DeleteProjectDialog.js";

export type Collection = "cases" | "blocks" | "suites";
export type Tool = "environments" | "details" | "values" | "data" | "runs" | "import" | "export";

const TABS: readonly { id: Collection; label: string }[] = [
  { id: "cases", label: "Cases" },
  { id: "blocks", label: "Blocks" },
  { id: "suites", label: "Suites" },
];

const TOOLS: readonly { id: Tool; label: string }[] = [
  { id: "details", label: "Project details" },
  { id: "values", label: "Saved values" },
  { id: "data", label: "Datasets" },
  { id: "runs", label: "Run history" },
  { id: "import", label: "Import project bundle" },
  { id: "export", label: "Export project bundle" },
];

export function ProjectShell({ project, current, recording, environment, onBack, onTool, onTab, onDelete, children }: {
  project: ProjectRow;
  current: Collection;
  recording: string | null;
  environment: ReactNode;
  onBack(): void;
  onTool(tool: Tool): void;
  onTab(tab: Collection): void;
  onDelete(): Promise<void>;
  children: ReactNode;
}): ReactNode {
  const [deleting, setDeleting] = useState(false);
  return (
    <div className="container">
      <div className="project-head">
        <BackLink onClick={onBack}>Back to projects</BackLink>
        <div className="split">
          <h1>{project.name}</h1>
          <div className="flex">
            {recording !== null && <span className="badge recording" id="recording-mode">{recording}</span>}
            <Menu
              label="Project"
              items={[
                ...TOOLS.map(({ id, label }) => ({ label, onSelect: () => onTool(id) })),
                { label: "Delete project", danger: true, divided: true, onSelect: () => setDeleting(true) },
              ]}
            />
          </div>
        </div>
        {environment}
        <div className="tabs" role="tablist" aria-label="Project collections">
          {TABS.map(({ id, label }) => (
            <button
              key={id}
              type="button"
              role="tab"
              id={`tab-${id}`}
              aria-selected={id === current}
              aria-controls="collection"
              onClick={() => onTab(id)}
            >
              {label} <span>{project[id]}</span>
            </button>
          ))}
        </div>
      </div>
      <div role="tabpanel" id="collection" aria-labelledby={`tab-${current}`}>{children}</div>
      {deleting && <DeleteProjectDialog name={project.name} onClose={() => setDeleting(false)} onDelete={onDelete} />}
    </div>
  );
}
