import {
  instructionFor,
  type BlockDefinition,
  type BlockSummary,
  type CaseDraft,
  type NewStep,
  type Step,
} from "@atomy/core";
import { useState, type ReactNode } from "react";
import { SaveStepDialog } from "./SaveStepDialog.js";
import type { Workspace } from "./useWorkspace.js";

export type InsertPlacement = "before" | "after";

export interface StepBuilderProps {
  readonly workspace: Workspace;
  readonly blocks: readonly BlockSummary[];
  readonly kind: "case" | "block";
  readonly busy: boolean;
  /**
   * PROJ-05: a draft with no published case stages its blocks until it is saved.
   * An open case publishes the block as the step is made.
   */
  readonly stageBlocks: boolean;
  /** REC-04: recording at a position needs a saved case and an open target. */
  readonly canRecord: boolean;
  newBlockIdentity(name: string): { uuid: string; id: string; name: string };
  onRecordAt(placement: InsertPlacement): void;
  onStaged(block: BlockDefinition, draft: CaseDraft): void;
  onExtract(name: string, operationIds: readonly string[], draft: CaseDraft): void;
}

/**
 * PROJ-02: Add before and Add after assemble one numbered step in the editor. Every
 * operation is written rather than executed, so a checkpoint defined here is a
 * setting for replay and never a capture.
 */
export function StepBuilder(props: StepBuilderProps): ReactNode {
  const workspace = props.workspace;
  const [placement, setPlacement] = useState<InsertPlacement | null>(null);
  const [operations, setOperations] = useState<readonly NewStep[]>([]);
  const [reviewing, setReviewing] = useState(false);
  const [blockUuid, setBlockUuid] = useState("");

  const anchor = workspace.selectedStep;
  const empty = workspace.steps.length === 0;
  const open = placement !== null;

  const close = (): void => {
    setPlacement(null);
    setOperations([]);
    setReviewing(false);
    setBlockUuid("");
  };

  const add = (operation: NewStep): void =>
    setOperations((current) => [...current, operation]);

  const describe = (operation: NewStep): string =>
    instructionFor({ id: "pending", enabled: true, ...operation } as Step);

  if (!open) {
    return (
      <div id="insert-step">
        <span className="muted">Insert step</span>
        {/* REC-04 / PROJ-02: the same two positions, reached either in the browser
            or in the editor. */}
        <div className="actions" id="insert-in-browser">
          <span className="muted">In browser</span>
          <button
            id="record-before"
            type="button"
            className="secondary"
            disabled={props.busy || !props.canRecord || anchor === undefined}
            onClick={() => props.onRecordAt("before")}
          >
            {anchor === undefined ? "Record before" : `Record before step ${anchor.number}`}
          </button>
          <button
            id="record-after"
            type="button"
            className="secondary"
            disabled={props.busy || !props.canRecord || anchor === undefined}
            onClick={() => props.onRecordAt("after")}
          >
            {anchor === undefined ? "Record after" : `Record after step ${anchor.number}`}
          </button>
        </div>
        <div className="actions" id="insert-in-editor">
          <span className="muted">In editor</span>
          <button
            id="add-before"
            type="button"
            className="secondary"
            disabled={props.busy || anchor === undefined}
            onClick={() => setPlacement("before")}
          >
            {anchor === undefined ? "Add before" : `Add before step ${anchor.number}`}
          </button>
          <button
            id="add-after"
            type="button"
            className="secondary"
            disabled={props.busy || (anchor === undefined && !empty)}
            onClick={() => setPlacement("after")}
          >
            {anchor === undefined ? "Add step" : `Add after step ${anchor.number}`}
          </button>
        </div>
        {!props.canRecord && (
          <p className="muted" id="record-unavailable">
            Recording at a position needs the case saved and a target open.
          </p>
        )}
      </div>
    );
  }

  const where =
    anchor === undefined
      ? "as the first step"
      : placement === "before"
        ? `before step ${anchor.number}`
        : `after step ${anchor.number}`;

  const save = (details: {
    text: string;
    expectedResult: string;
    block?: { name: string };
  }): void => {
    // The position is read from the anchor as it stands now, so a step always lands
    // exactly where the analyst asked for it.
    const sectionId =
      anchor?.sectionId ?? workspace.draft.sections.at(-1)?.id ?? "steps";
    const section = workspace.draft.sections.find((entry) => entry.id === sectionId);
    const index =
      anchor === undefined
        ? undefined
        : placement === "before"
          ? section?.steps.findIndex((step) => step.id === anchor.operations[0]!.id)
          : (section?.steps.findIndex(
              (step) => step.id === anchor.operations.at(-1)!.id,
            ) ?? -1) + 1;

    const placed = workspace.insertNumberedStep(operations, {
      sectionId,
      ...(index === undefined || index < 0 ? {} : { index }),
      ...(details.text === "" ? {} : { text: details.text }),
      ...(details.expectedResult === "" ? {} : { expectedResult: details.expectedResult }),
      ...(details.block === undefined || !props.stageBlocks
        ? {}
        : { block: props.newBlockIdentity(details.block.name) }),
    });
    if (placed.block !== null) props.onStaged(placed.block, placed.draft);
    else if (details.block !== undefined) {
      props.onExtract(details.block.name, placed.operationIds, placed.draft);
    }
    close();
  };

  return (
    <section className="panel" id="step-builder" aria-labelledby="step-builder-heading">
      <div className="panel-head">
        <h2 id="step-builder-heading">{`New step ${where}`}</h2>
        <span className="muted" id="builder-count">
          {operations.length === 1 ? "1 operation" : `${operations.length} operations`}
        </span>
      </div>

      <p className="muted" id="builder-note">
        Nothing runs while you build a step. A screenshot added here defines what replay
        will capture.
      </p>

      <div className="actions">
        <button
          id="builder-add-action"
          type="button"
          className="secondary"
          onClick={() => add({ kind: "action", action: "click", target: { name: "" } })}
        >
          Add action
        </button>
        <button
          id="builder-add-check"
          type="button"
          className="secondary"
          onClick={() => add({ kind: "assert", operator: "visible", target: { name: "" } })}
        >
          Add check
        </button>
        <button
          id="builder-add-screenshot"
          type="button"
          className="secondary"
          onClick={() => add({ kind: "screenshot", caption: "the current view" })}
        >
          Add screenshot
        </button>
      </div>

      {props.blocks.length > 0 && (
        <div className="field">
          <label htmlFor="builder-block">Insert block</label>
          <select
            id="builder-block"
            value={blockUuid}
            onChange={(event) => {
              const chosen = props.blocks.find((entry) => entry.uuid === event.target.value);
              setBlockUuid("");
              if (chosen === undefined) return;
              add({
                kind: "block",
                blockRef: {
                  uuid: chosen.uuid,
                  revisionId: chosen.activeRevisionId,
                  id: chosen.id,
                  name: chosen.name,
                  follow: "latest",
                },
              });
            }}
          >
            <option value="">Choose a block…</option>
            {props.blocks.map((entry) => (
              <option key={entry.uuid} value={entry.uuid}>
                {entry.name}
              </option>
            ))}
          </select>
        </div>
      )}

      {operations.length === 0 ? (
        <p className="muted" id="builder-empty">
          This step has no operations yet. Add an action, a check, a screenshot or a block.
        </p>
      ) : (
        <ol id="builder-operations">
          {operations.map((operation, index) => (
            <li key={`${operation.kind}-${index}`}>
              {describe(operation)}
              <button
                type="button"
                className="link"
                aria-label={`Remove operation ${index + 1}`}
                onClick={() =>
                  setOperations((current) => current.filter((_, at) => at !== index))
                }
              >
                Remove
              </button>
            </li>
          ))}
        </ol>
      )}

      <div className="actions">
        <button
          id="builder-save-step"
          type="button"
          disabled={props.busy || operations.length === 0}
          onClick={() => setReviewing(true)}
        >
          Save Step
        </button>
        <button id="builder-cancel" type="button" className="secondary" onClick={close}>
          Cancel
        </button>
      </div>

      {reviewing && (
        <SaveStepDialog
          review={{
            number: (anchor?.number ?? workspace.steps.length) + (placement === "before" ? 0 : 1),
            operations: operations.map((operation) => ({
              kind: operation.kind,
              ...(operation.action === undefined ? {} : { action: operation.action }),
              instruction: describe(operation),
            })),
            values: [],
            checkpoints: [],
          }}
          kind={props.kind}
          busy={props.busy}
          onCancel={() => setReviewing(false)}
          onConfirm={(details) =>
            save({
              text: details.text,
              expectedResult: details.expectedResult,
              ...(details.block === undefined ? {} : { block: { name: details.block.name } }),
            })
          }
        />
      )}
    </section>
  );
}
