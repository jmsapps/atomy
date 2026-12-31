import {
  followsLatest,
  unlockedInputs,
  type BlockSummary,
  type OccurrenceExpandedEvent,
  type Step,
} from "@atomy/core";
import type { ReactNode } from "react";
import type { BlockChild } from "./StepList.js";
import { caseCount } from "../project/CasesPage.js";

function versionWording(step: Step, block: BlockSummary): string {
  if (step.blockRef === undefined || followsLatest(step.blockRef)) return "Uses the latest version";
  const pinned = block.revisions.find((revision) => revision.revisionId === step.blockRef?.revisionId);
  return pinned === undefined ? "Stays on an earlier version" : `Stays on v${pinned.number}`;
}

export function BlockUse({ step, blocks, expansion, busy, onChange, onEdit, onDetach, onSwap }: {
  step: Step;
  blocks: readonly BlockSummary[];
  expansion: OccurrenceExpandedEvent | undefined;
  busy: boolean;
  onChange(changes: Partial<Omit<Step, "id">>): void;
  onEdit: ((block: BlockSummary) => void) | null;
  onDetach(): void;
  onSwap(blockUuid: string): void;
}): ReactNode {
  const { blockRef } = step;
  const block = blocks.find((entry) => entry.uuid === blockRef?.uuid);
  if (blockRef === undefined) return null;
  if (block === undefined) return <p className="error" role="alert">This block is not in the project.</p>;
  const others = blocks.filter((entry) => entry.uuid !== block.uuid);
  const follows = followsLatest(blockRef);
  const saved = block.activeNumber !== null;

  return (
    <>
      <hr />
      <div>
        <strong id="block-reference">{block.name}</strong>
        <small id="block-usage-count">
          {saved
            ? `Used by ${caseCount(block.usedBy)} · ${versionWording(step, block)}`
            : "New block. It joins the project when you save this case."}
        </small>
      </div>
      {expansion?.error != null && expansion.error !== "" && (
        <p className="error" role="alert" id="block-expanded-error">{expansion.error}</p>
      )}
      {unlockedInputs(block.inputs).filter((input) => input.type !== "credential").map((input) => {
        const value = step.bindings?.[input.name] ?? "";
        const bind = (next: string): void => onChange({ bindings: { ...step.bindings, [input.name]: next } });
        return (
          <label key={input.name}>
            {`${input.label ?? input.name}${input.required ? "" : " (optional)"}`}
            {input.type === "choice" ? (
              <select name="input-value" value={value} onChange={(event) => bind(event.target.value)}>
                <option value="">Choose…</option>
                {(input.allowed ?? []).map((choice) => <option key={choice} value={choice}>{choice}</option>)}
              </select>
            ) : (
              <input
                name="input-value"
                type={input.type === "number" ? "number" : "text"}
                value={value}
                onChange={(event) => bind(event.target.value)}
              />
            )}
          </label>
        );
      })}
      <div className="flex">
        {onEdit !== null && saved && (
          <button type="button" className="secondary" id="edit-shared-block" disabled={busy} onClick={() => onEdit(block)}>
            Edit shared block
          </button>
        )}
        <button type="button" className="ghost" id="detach-occurrence" disabled={busy} onClick={onDetach}>
          Detach from block
        </button>
      </div>
      <small>Detach to change these steps in this case only.</small>
      {saved && <details className="more">
        <summary>More options</summary>
        <div className="stack">
          <label>
            Version
            <select
              id="block-version"
              value={follows ? "latest" : blockRef.revisionId}
              onChange={(event) =>
                onChange({
                  blockRef:
                    event.target.value === "latest"
                      ? { ...blockRef, revisionId: block.activeRevisionId, follow: "latest" }
                      : { ...blockRef, revisionId: event.target.value, follow: "pinned" },
                })
              }
            >
              <option value="latest">Always use the latest</option>
              {block.revisions.map((revision) => (
                <option key={revision.revisionId} value={revision.revisionId}>Stay on v{revision.number}</option>
              ))}
            </select>
          </label>
          {others.length > 0 && (
            <label>
              Swap for another block
              <select
                id="swap-block"
                value=""
                disabled={busy}
                onChange={(event) => onSwap(event.target.value)}
              >
                <option value="">Keep this block</option>
                {others.map((entry) => <option key={entry.uuid} value={entry.uuid}>{entry.name}</option>)}
              </select>
            </label>
          )}
        </div>
      </details>}
    </>
  );
}

export function BlockChildPane({ child, step, blocks, busy, onEdit, onDetach }: {
  child: BlockChild;
  step: Step;
  blocks: readonly BlockSummary[];
  busy: boolean;
  onEdit: ((block: BlockSummary) => void) | null;
  onDetach(): void;
}): ReactNode {
  const block = blocks.find((entry) => entry.uuid === child.blockUuid);
  return (
    <section className="sheet pad stack" id="properties" aria-labelledby="properties-heading">
      <div className="split">
        <h2 id="properties-heading">Properties</h2>
        <span className="badge" id="selected-step-id" data-step-id={child.occurrence}>Step {child.number}</span>
      </div>
      <p id="block-child">{child.instruction}</p>
      <small id="block-child-owner">
        Part of {block?.name ?? step.blockRef?.name ?? "a shared block"}
        {block !== undefined && block.activeNumber !== null && ` · Used by ${caseCount(block.usedBy)}`}
        {block !== undefined && block.uuid === step.blockRef?.uuid && block.activeNumber !== null && ` · ${versionWording(step, block)}`}
      </small>
      <div className="flex">
        {onEdit !== null && (
          <button
            type="button"
            id="edit-shared-block"
            disabled={busy || block === undefined || block.activeNumber === null}
            onClick={() => onEdit(block!)}
          >
            Edit shared block
          </button>
        )}
        <button type="button" className="ghost" id="detach-from-block" disabled={busy} onClick={onDetach}>
          Detach from block
        </button>
      </div>
      <small>Editing the block changes every case that uses it. Detach to change this case only.</small>
    </section>
  );
}
