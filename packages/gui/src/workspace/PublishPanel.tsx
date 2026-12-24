import type { BlockDefinition, CaseDraft, LibraryGroupRow } from "@atomy/core";
import { resolveInstructions } from "@atomy/core";
import { useState, type ReactNode } from "react";

export interface PublishPanelProps {
  readonly draft: CaseDraft;
  readonly blocks: readonly BlockDefinition[];
  readonly groups: readonly LibraryGroupRow[];
  readonly kind: "case" | "block";
  readonly busy: boolean;
  readonly saving: boolean;
  readonly error: string;
  onPublish(details: {
    tcid: string;
    name: string;
    groupId: string | null;
    newGroupName: string;
  }): void;
  onDiscard(): void;
}

function suggestTcid(title: string): string {
  const letters = title
    .replace(/[^a-z0-9 ]/gi, "")
    .split(/\s+/)
    .filter((word) => word !== "")
    .slice(0, 2)
    .map((word) => word.slice(0, 4).toUpperCase())
    .join("-");
  return letters === "" ? "CASE-001" : `${letters}-001`;
}

export function PublishPanel(props: PublishPanelProps): ReactNode {
  const [tcid, setTcid] = useState("");
  const [name, setName] = useState("");
  const [groupId, setGroupId] = useState("");
  const [newGroupName, setNewGroupName] = useState("");

  const steps = props.draft.sections.flatMap((section) => section.steps);
  const instructions = props.draft.sections.flatMap((section) => resolveInstructions(section));
  if (steps.length === 0) return null;

  const title = name === "" ? props.draft.title : name;
  const id = tcid === "" ? suggestTcid(title) : tcid;
  const count = [
    `${props.kind === "block" ? "1 block" : "1 case"}`,
    ...(props.blocks.length === 0
      ? []
      : [`${props.blocks.length} new ${props.blocks.length === 1 ? "block" : "blocks"}`]),
    ...(newGroupName.trim() === "" ? [] : ["1 new group"]),
  ].join(" and ");

  return (
    <section className="panel" role="region" aria-label="Review and save">
      <div className="panel-head">
        <h2 id="publish-heading">Review and save</h2>
        {props.error === "" && (
          <span className="muted" id="publish-count">
            Ready to save {count}
          </span>
        )}
      </div>

      {props.error !== "" && (
        <p className="error" role="alert" id="publish-error">
          {props.error}
        </p>
      )}

      <table className="grid" aria-label="Steps to publish">
        <thead>
          <tr>
            <th scope="col">Step</th>
            <th scope="col">Instruction</th>
            <th scope="col">Expected result</th>
            <th scope="col">Evidence</th>
          </tr>
        </thead>
        <tbody>
          {instructions.map((instruction, index) => {
            const members = steps.filter((step) => instruction.operationIds.includes(step.id));
            const captions = members
              .filter((step) => step.kind === "screenshot")
              .map((step) => step.caption ?? "the current view");
            return (
              <tr key={instruction.id}>
                <td>{index + 1}</td>
                <td>{instruction.text ?? ""}</td>
                <td>{instruction.expectedResult ?? ""}</td>
                <td className="muted">{captions.join(", ")}</td>
              </tr>
            );
          })}
        </tbody>
      </table>

      <div className="field">
        <label htmlFor="publish-title">Title</label>
        <input
          id="publish-title"
          type="text"
          autoComplete="off"
          value={title}
          onChange={(event) => setName(event.target.value)}
        />
      </div>
      <div className="field">
        <label htmlFor="publish-tcid">Test case ID</label>
        <input
          id="publish-tcid"
          type="text"
          autoComplete="off"
          value={id}
          onChange={(event) => setTcid(event.target.value)}
        />
      </div>
      <div className="field">
        <label htmlFor="publish-group">Group</label>
        <select id="publish-group" value={groupId} onChange={(event) => setGroupId(event.target.value)}>
          <option value="">Ungrouped</option>
          {props.groups.map((group) => (
            <option key={group.id} value={group.id}>
              {group.name}
            </option>
          ))}
        </select>
      </div>
      <div className="field">
        <label htmlFor="publish-new-group">New group</label>
        <input
          id="publish-new-group"
          type="text"
          autoComplete="off"
          value={newGroupName}
          onChange={(event) => setNewGroupName(event.target.value)}
        />
      </div>

      <div className="actions">
        <button
          id="publish-recording"
          type="button"
          disabled={props.busy || props.saving || title.trim() === "" || id.trim() === ""}
          onClick={() =>
            props.onPublish({
              tcid: id.trim(),
              name: title.trim(),
              groupId: groupId === "" ? null : groupId,
              newGroupName: newGroupName.trim(),
            })
          }
        >
          {props.saving ? "Saving…" : "Save"}
        </button>
        <button
          id="discard-recording"
          type="button"
          className="secondary"
          disabled={props.busy || props.saving}
          onClick={props.onDiscard}
        >
          Discard
        </button>
      </div>
    </section>
  );
}
