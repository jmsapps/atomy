import { dependentSteps, instructionFor, instructionText, type Step } from "@atomy/core";
import { useState, type ReactNode } from "react";
import type { Workspace } from "../workspace/useWorkspace.js";
import { stepLabel } from "./labels.js";

export function ExtractionPane({ workspace, chosen, blockNames, busy, onExtract, onCancel }: {
  workspace: Workspace;
  chosen: readonly string[];
  blockNames: readonly string[];
  busy: boolean;
  onExtract(name: string, stepIds: readonly string[]): void;
  onCancel(): void;
}): ReactNode {
  const { steps, draft } = workspace;
  const picked = new Set(chosen);
  const first = steps.find((step) => step.operations.some((operation) => picked.has(operation.id)));
  const [name, setName] = useState(
    first === undefined ? "" : instructionText(first.instruction, first.operations).replace(/[.!?]+$/, "").slice(0, 60),
  );
  const operations = steps.flatMap((step) => step.operations).filter((operation) => picked.has(operation.id));
  const affected = [
    ...new Map(
      operations
        .flatMap((operation) => dependentSteps(draft, operation.id))
        .filter((step) => !picked.has(step.id))
        .map((step) => [step.id, step]),
    ).values(),
  ];
  const taken = blockNames.some((entry) => entry.toLowerCase() === name.trim().toLowerCase());
  const problem = problemWith(workspace, chosen);

  return (
    <section className="sheet pad stack" id="extraction" aria-labelledby="extraction-heading">
      <h2 id="extraction-heading">Extract block</h2>
      <small>Tick the steps to reuse in other cases. This case will use the block in their place.</small>
      <label>
        Block name
        <input
          type="text"
          autoComplete="off"
          value={name}
          aria-invalid={taken}
          onChange={(event) => setName(event.target.value)}
        />
        {taken && <span className="error" role="alert">A block already has that name.</span>}
      </label>
      <div>
        <strong>The block will run</strong>
        <ol id="extract-preview">
          {operations.map((operation: Step) => <li key={operation.id}>{instructionFor(operation)}</li>)}
        </ol>
      </div>
      <small>This case will follow the latest version of the block.</small>
      {affected.length > 0 && (
        <p className="notice warn" id="extract-links">
          {affected.map((step) => stepLabel(steps, step.id)).join(", ")} {affected.length === 1 ? "is" : "are"} linked
          to these steps and will need a new link.
        </p>
      )}
      {problem !== null && <p className="error" role="alert">{problem}</p>}
      <div className="split">
        <button type="button" className="ghost" onClick={onCancel}>Cancel</button>
        <button
          type="button"
          disabled={busy || taken || name.trim() === "" || chosen.length === 0 || problem !== null}
          onClick={() => onExtract(name.trim(), operations.map((operation) => operation.id))}
        >
          Extract block
        </button>
      </div>
    </section>
  );
}

function problemWith(workspace: Workspace, chosen: readonly string[]): string | null {
  if (chosen.length === 0) return null;
  const section = workspace.draft.sections.find((entry) => entry.steps.some((step) => chosen.includes(step.id)));
  const ids = section?.steps.map((step) => step.id) ?? [];
  if (chosen.some((id) => !ids.includes(id))) return "Choose steps from one section.";
  const at = chosen.map((id) => ids.indexOf(id)).sort((a, b) => a - b);
  return at.at(-1)! - at[0]! + 1 === at.length ? null : "Choose steps that follow one another.";
}
