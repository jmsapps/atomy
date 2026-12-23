import { manualSteps } from "@atomy/core";
import type { ReactNode } from "react";
import type { Workspace } from "./useWorkspace.js";

export function InstructionsPanel({ workspace }: { workspace: Workspace }): ReactNode {
  const rows = manualSteps(workspace.draft);

  const preconditions = workspace.draft.preconditions;

  if (rows.length === 0) {
    return (
      <p className="muted" id="instructions-empty">
        Instructions appear here as soon as the case has a step.
      </p>
    );
  }

  return (
    <>
      {preconditions.length > 0 && (
        <section aria-labelledby="preconditions-heading">
          <h3 id="preconditions-heading">Preconditions</h3>
          <ul id="preconditions" aria-label="Preconditions">
            {preconditions.map((precondition) => (
              <li key={precondition}>{precondition}</li>
            ))}
          </ul>
        </section>
      )}
    <table className="grid">
      <caption className="muted">Manual instructions for this revision</caption>
      <thead>
        <tr>
          <th scope="col">#</th>
          <th scope="col">Instruction</th>
          <th scope="col">Expected result</th>
          <th scope="col">Evidence</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row.number} className={row.enabled ? undefined : "disabled"}>
            <td>{row.number}</td>
            <td>
              {row.instruction}
              {!row.enabled && <span className="muted"> (disabled)</span>}
            </td>
            <td className="multiline">{row.expected.join("\n")}</td>
            <td>{row.evidence.join(", ")}</td>
          </tr>
        ))}
      </tbody>
    </table>
    </>
  );
}
