import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import {
  instructionFor,
  instructionText,
  occurrenceOutline,
  type BlockSummary,
  type NumberedStep,
  type OccurrenceExpandedEvent,
  type Step,
} from "@atomy/core";
import type { Workspace } from "./useWorkspace.js";

/** PROJ-05: a read-only step the analyst selected inside a block reference. */
export interface BlockChildSelection {
  readonly occurrenceId: string;
  readonly occurrence: string;
  readonly number: string;
  readonly instruction: string;
  readonly kind: string;
  /** How deep below the reference it sits; a direct child is 1. */
  readonly depth: number;
  /** PROJ-05: the block this step belongs to, which nesting makes an inner one. */
  readonly blockUuid: string | null;
}

const KIND_LABEL: Record<Step["kind"], string> = {
  action: "Action",
  assert: "Check",
  screenshot: "Screenshot",
  block: "Block",
  manual: "Manual",
};

/**
 * One row of the list: a numbered step, one operation inside an open step, or one
 * read-only step inside an open block reference.
 */
interface Row {
  readonly key: string;
  readonly instructionId: string;
  readonly operationId: string | null;
  readonly child?: BlockChildSelection;
}

export function StepList({
  workspace,
  onRunToHere,
  canRun,
  canRecordOver,
  onRecordOver,
  onExtractBlock,
  blocks = [],
  expansions = {},
  onExpandOccurrence,
  selectedChild = null,
  onSelectChild,
  reveal = null,
  onRevealed,
}: {
  workspace: Workspace;
  onExtractBlock?: (blockId: string, name: string, stepIds: readonly string[]) => void;
  onRunToHere: (stepId: string) => void;
  canRun: boolean;
  canRecordOver: boolean;
  onRecordOver: (stepId: string) => void;
  /** PROJ-05: the shared definitions, for the step count a collapsed row shows. */
  blocks?: readonly BlockSummary[];
  /** PROJ-05: the expansion of each reference the analyst opened, by occurrence. */
  expansions?: Readonly<Record<string, OccurrenceExpandedEvent>>;
  onExpandOccurrence?: (occurrenceId: string) => void;
  selectedChild?: BlockChildSelection | null;
  onSelectChild?: (child: BlockChildSelection | null) => void;
  reveal?: string | null;
  onRevealed?: (found: boolean) => void;
}): ReactNode {
  const steps = workspace.steps;
  const listRef = useRef<HTMLDivElement>(null);
  const [pendingDelete, setPendingDelete] = useState<string | null>(null);
  // PROJ-02: a step that runs several operations opens to show them.
  const [opened, setOpened] = useState<readonly string[]>([]);
  // PROJ-05: the block references showing their contents in place, by occurrence.
  const [openBlocks, setOpenBlocks] = useState<readonly string[]>([]);
  // BLK-01: the operations ticked for extraction, separate from the edited selection.
  const [chosen, setChosen] = useState<readonly string[]>([]);
  const [blockId, setBlockId] = useState("");
  const [blockName, setBlockName] = useState("");

  const selectedStep = workspace.selectedStep;
  const selectedOperationId = workspace.draft.selectedStepId;
  const isOpen = (step: NumberedStep): boolean =>
    step.operations.length === 1 || opened.includes(step.instruction.id);

  const visible = (sectionId: string): readonly NumberedStep[] =>
    steps.filter((step) => step.sectionId === sectionId);

  /** PROJ-05: the occurrence a block row stands for, which is its own identity. */
  const occurrenceOf = (operation: Step): string | null =>
    operation.kind === "block" ? (operation.occurrenceId ?? operation.id) : null;

  /**
   * PROJ-05: how many steps the block runs, as the collapsed row reports it. A
   * nested reference counts as the one step it is written as, which is what the
   * block's own definition says. Until the definition is loaded the row says it is
   * a block without claiming a count.
   */
  const stepCountOf = (operation: Step): number | null => {
    const summary = blocks.find((entry) => entry.uuid === operation.blockRef?.uuid);
    return (summary?.steps as readonly Step[] | undefined)?.length ?? null;
  };

  /**
   * PROJ-05: the block's own steps, numbered under the row they belong to, so an
   * open reference reads as 2.1 and 2.2 of the step it stands in.
   */
  const childrenOf = (operation: Step, label: string): readonly BlockChildSelection[] => {
    const occurrenceId = occurrenceOf(operation);
    const expansion = occurrenceId === null ? undefined : expansions[occurrenceId];
    if (occurrenceId === null || expansion === undefined) return [];
    const outline = occurrenceOutline(
      expansion.steps.map((entry) => entry.occurrence),
      label,
    );
    return outline.flatMap((entry, index) => {
      const expanded = expansion.steps[index];
      if (expanded === undefined) return [];
      return [
        {
          occurrenceId,
          occurrence: entry.occurrence,
          number: entry.number,
          depth: entry.depth,
          instruction: expanded.instruction,
          kind: expanded.kind,
          blockUuid: expanded.blockUuid,
        },
      ];
    });
  };

  const toggleBlock = (occurrenceId: string): void => {
    const closing = openBlocks.includes(occurrenceId);
    setOpenBlocks((current) =>
      closing ? current.filter((id) => id !== occurrenceId) : [...current, occurrenceId],
    );
    // A child that is no longer on screen is no longer the selection either.
    if (closing && selectedChild?.occurrenceId === occurrenceId) onSelectChild?.(null);
    else onExpandOccurrence?.(occurrenceId);
  };

  useEffect(() => {
    if (reveal === null) return;
    const [, , referenceId] = reveal.split("/");
    const step = steps.find((entry) =>
      entry.operations.some((operation) => occurrenceOf(operation) === referenceId),
    );
    const index = step?.operations.findIndex((operation) => occurrenceOf(operation) === referenceId) ?? -1;
    const operation = step?.operations[index];
    if (referenceId === undefined || step === undefined || operation === undefined) {
      onRevealed?.(false);
      return;
    }
    const expansion = expansions[referenceId];
    if (expansion === undefined) {
      onExpandOccurrence?.(referenceId);
      return;
    }
    const label = step.operations.length === 1 ? `${step.number}` : `${step.number}.${index + 1}`;
    const inCase = (occurrence: string): string => occurrence.split("/").slice(1).join("/");
    const child = childrenOf(operation, label).find((entry) => inCase(entry.occurrence) === inCase(reveal));
    setOpened((current) => [...current, step.instruction.id]);
    setOpenBlocks((current) => (current.includes(referenceId) ? current : [...current, referenceId]));
    if (workspace.draft.sections.find((section) => section.id === step.sectionId)?.collapsed === true) {
      workspace.toggleCollapsed(step.sectionId);
    }
    if (child !== undefined) selectChild(child);
    onRevealed?.(child !== undefined);
  }, [reveal, expansions]);

  // The rows an arrow key walks: every numbered step, plus the operations of the
  // ones that are open. A step with one operation is a single row.
  const operationRows = (step: NumberedStep, operation: Step, label: string): Row[] => {
    const base: Row = {
      key: operation.id,
      instructionId: step.instruction.id,
      operationId: operation.id,
    };
    const occurrenceId = occurrenceOf(operation);
    if (occurrenceId === null || !openBlocks.includes(occurrenceId)) return [base];
    return [
      base,
      ...childrenOf(operation, label).map((child) => ({
        key: child.occurrence,
        instructionId: step.instruction.id,
        operationId: operation.id,
        child,
      })),
    ];
  };

  const rows: Row[] = steps.flatMap((step) => {
    const section = workspace.draft.sections.find((entry) => entry.id === step.sectionId);
    if (section?.collapsed === true) return [];
    if (step.operations.length === 1) {
      return operationRows(step, step.operations[0]!, `${step.number}`);
    }
    const parent: Row = {
      key: step.instruction.id,
      instructionId: step.instruction.id,
      operationId: null,
    };
    if (!isOpen(step)) return [parent];
    return [
      parent,
      ...step.operations.flatMap((operation, index) =>
        operationRows(step, operation, `${step.number}.${index + 1}`),
      ),
    ];
  });

  // OPS-02: moving a step reorders the rows, which blurs the one being moved. Focus
  // is restored after the commit that moved it, so the next key press still lands.
  const movedRef = useRef<string | null>(null);
  useEffect(() => {
    const moved = movedRef.current;
    if (moved === null) return;
    movedRef.current = null;
    const row =
      listRef.current?.querySelector<HTMLElement>(`[data-step-id="${moved}"]`) ??
      listRef.current?.querySelector<HTMLElement>(`[data-instruction-id="${moved}"]`);
    row?.focus();
  });

  const focusRow = (row: Row): void => {
    const selector =
      row.child !== undefined
        ? `[data-occurrence="${row.child.occurrence}"]`
        : row.operationId === null
          ? `[data-instruction-id="${row.instructionId}"]`
          : `[data-step-id="${row.operationId}"]`;
    listRef.current?.querySelector<HTMLElement>(selector)?.focus();
  };

  // PROJ-02: however the move was asked for, focus stays on the step that moved.
  const moveSelected = (step: NumberedStep, offset: number): void => {
    movedRef.current =
      step.operations.length === 1 ? step.operations[0]!.id : step.instruction.id;
    workspace.moveStep(step.instruction.id, offset);
  };

  // PROJ-05: selecting a block's own step keeps the reference selected too, so the
  // case still knows which use is being read.
  const selectChild = (child: BlockChildSelection): void => {
    workspace.select(child.occurrenceId);
    onSelectChild?.(child);
  };

  const selectRow = (row: Row): void => {
    if (row.child !== undefined) {
      selectChild(row.child);
      return;
    }
    onSelectChild?.(null);
    if (row.operationId === null) workspace.selectInstruction(row.instructionId);
    else workspace.select(row.operationId);
  };

  const currentRow = (): number =>
    rows.findIndex((row) => {
      if (row.child !== undefined) return selectedChild?.occurrence === row.child.occurrence;
      if (selectedChild !== null) return false;
      return row.operationId === null
        ? selectedOperationId === null && row.instructionId === workspace.selectedInstructionId
        : row.operationId === selectedOperationId;
    });

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (rows.length === 0) return;
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const current = currentRow();
    const offset = event.key === "ArrowDown" ? 1 : -1;

    // PROJ-02: the keyboard alternative to dragging a step into place. It carries
    // the whole numbered step, whichever of its rows is selected.
    if (event.altKey) {
      const step = selectedStep;
      if (step === undefined) return;
      event.preventDefault();
      moveSelected(step, offset);
      return;
    }

    event.preventDefault();
    const next = offset === 1 ? Math.min(current + 1, rows.length - 1) : Math.max(current - 1, 0);
    const target = rows[next === -1 ? 0 : next];
    if (target !== undefined) {
      selectRow(target);
      focusRow(target);
    }
  };

  // BLK-01 / PROJ-05: what extraction would produce, read before it happens. The
  // operations keep the order they run in, not the order they were ticked.
  const extraction = (() => {
    const picked = new Set(chosen);
    const operations = steps
      .flatMap((step) => step.operations)
      .filter((operation) => picked.has(operation.id));
    const affectedLinks = steps
      .flatMap((step) => step.operations)
      .filter(
        (operation) =>
          !picked.has(operation.id) &&
          operation.after !== undefined &&
          picked.has(operation.after),
      );
    return { operations, affectedLinks };
  })();

  const toggleChosen = (ids: readonly string[], include: boolean): void =>
    setChosen((current) =>
      include
        ? [...current, ...ids.filter((id) => !current.includes(id))]
        : current.filter((id) => !ids.includes(id)),
    );

  /** PROJ-05: one of the block's own steps, read-only inside the case. */
  const childRow = (child: BlockChildSelection): ReactNode => {
    const selected = selectedChild?.occurrence === child.occurrence;
    return (
      <div
        key={child.occurrence}
        role="option"
        aria-selected={selected}
        data-occurrence={child.occurrence}
        tabIndex={selected ? 0 : -1}
        className={`step-row block-child${selected ? " selected" : ""}`}
        style={{ marginLeft: `${child.depth * 1.25}rem` }}
        onClick={() => selectChild(child)}
        onFocus={() => selectChild(child)}
      >
        <span className="step-index">{child.number}</span>
        <span className="step-kind">{KIND_LABEL[child.kind as Step["kind"]] ?? "Step"}</span>
        <span className="step-instruction">{child.instruction}</span>
        <span className="muted step-flag">Shared</span>
      </div>
    );
  };

  const operationRow = (
    step: NumberedStep,
    operation: Step,
    sectionEnabled: boolean,
    label: string,
    nested: boolean,
  ): ReactNode => {
    const selected = operation.id === selectedOperationId && selectedChild === null;
    const invalid = workspace.errors.has(operation.id);
    const occurrenceId = occurrenceOf(operation);
    const blockOpen = occurrenceId !== null && openBlocks.includes(occurrenceId);
    const stepCount = occurrenceId === null ? null : stepCountOf(operation);
    const expansion = occurrenceId === null ? undefined : expansions[occurrenceId];
    const row = (
      <div
        key={operation.id}
        role="option"
        aria-selected={selected}
        aria-expanded={occurrenceId === null ? undefined : blockOpen}
        data-step-id={operation.id}
        data-instruction-id={nested ? undefined : step.instruction.id}
        tabIndex={selected ? 0 : -1}
        className={`step-row${nested ? " operation-row" : ""}${selected ? " selected" : ""}${
          operation.enabled && sectionEnabled ? "" : " disabled"
        }`}
        onClick={() => selectRow({ key: operation.id, instructionId: step.instruction.id, operationId: operation.id })}
        onFocus={() => selectRow({ key: operation.id, instructionId: step.instruction.id, operationId: operation.id })}
      >
        <input
          type="checkbox"
          aria-label={`Include ${operation.id} in a block`}
          checked={chosen.includes(operation.id)}
          onClick={(event) => event.stopPropagation()}
          onChange={(event) => toggleChosen([operation.id], event.target.checked)}
        />
        <span className="step-index">{label}</span>
        <span className="step-kind">{KIND_LABEL[operation.kind]}</span>
        <span className="step-instruction">
          {/* PROJ-02: a step of one operation is still a numbered step, and the
              wording the analyst wrote for it is what the list reads. */}
          {nested ? instructionFor(operation) : instructionText(step.instruction, step.operations)}
        </span>
        {invalid && (
          <span className="error step-flag" aria-label={`${operation.id} needs attention`}>
            Needs attention
          </span>
        )}
        {operation.unresolved === true && <span className="error step-flag">Needs review</span>}
        {(!operation.enabled || !sectionEnabled) && <span className="muted step-flag">Disabled</span>}
        {/* PROJ-05: a collapsed reference still says it is a block and how much
            of the case it stands for. */}
        {occurrenceId !== null && (
          <span className="muted step-flag" data-occurrence-summary={occurrenceId}>
            {stepCount === null
              ? "Block"
              : `Block · ${stepCount} ${stepCount === 1 ? "step" : "steps"}`}
          </span>
        )}
        {occurrenceId !== null && (
          <button
            type="button"
            className="link"
            aria-label={blockOpen ? `Collapse block ${label}` : `Expand block ${label}`}
            onClick={(event) => {
              event.stopPropagation();
              toggleBlock(occurrenceId);
            }}
          >
            {blockOpen ? "Collapse" : "Expand"}
          </button>
        )}
      </div>
    );

    if (occurrenceId === null || !blockOpen) return row;
    return (
      <div key={`${operation.id}-block`} className="block-group">
        {row}
        {expansion?.error != null && expansion.error !== "" ? (
          <p className="error" role="alert" data-occurrence-error={occurrenceId}>
            {expansion.error}
          </p>
        ) : (
          childrenOf(operation, label).map(childRow)
        )}
      </div>
    );
  };

  return (
    <section className="panel steps" aria-labelledby="steps-heading">
      <div className="panel-head">
        <h2 id="steps-heading">Steps</h2>
        <span className="muted" id="step-count">
          {steps.length === 1 ? "1 step" : `${steps.length} steps`}
        </span>
      </div>

      <div className="actions">
        <button
          type="button"
          onClick={() => workspace.add({ kind: "action", action: "click", target: { name: "" } })}
        >
          Add action
        </button>
        <button
          type="button"
          className="secondary"
          onClick={() => workspace.add({ kind: "assert", operator: "visible", target: { name: "" } })}
        >
          Add check
        </button>
        <button
          type="button"
          className="secondary"
          onClick={() => workspace.add({ kind: "screenshot", caption: "the current view" })}
        >
          Add screenshot
        </button>
      </div>

      {steps.length === 0 ? (
        <p className="muted" id="steps-empty">
          This case has no steps yet. Open the target, then record or add a step.
        </p>
      ) : (
        <div
          className="step-list"
          role="listbox"
          aria-label="Case steps"
          aria-describedby="step-list-keys"
          ref={listRef}
          onKeyDown={onKeyDown}
        >
          {workspace.draft.sections.map((section) => (
            <div key={section.id} className="section-block">
              <div className="section-head">
                <input
                  aria-label={`Section name for ${section.id}`}
                  className="section-name"
                  value={section.name}
                  onChange={(event) => workspace.renameSection(section.id, event.target.value)}
                />
                <button
                  type="button"
                  className="link"
                  aria-expanded={section.collapsed !== true}
                  onClick={() => workspace.toggleCollapsed(section.id)}
                >
                  {section.collapsed === true ? `Expand ${section.name}` : `Collapse ${section.name}`}
                </button>
                <button
                  type="button"
                  className="link"
                  onClick={() => workspace.toggleSectionEnabled(section.id)}
                >
                  {section.enabled === false ? `Enable ${section.name}` : `Disable ${section.name}`}
                </button>
                <button
                  type="button"
                  className="link"
                  onClick={() => workspace.moveSection(section.id, -1)}
                >
                  {`Move section ${section.name} up`}
                </button>
                <button
                  type="button"
                  className="link"
                  onClick={() => workspace.removeSection(section.id)}
                >
                  {`Delete section ${section.name}`}
                </button>
              </div>

              {section.collapsed === true ? (
                <p className="muted section-collapsed">
                  {`${visible(section.id).length} ${
                    visible(section.id).length === 1 ? "step" : "steps"
                  } hidden`}
                </p>
              ) : (
                visible(section.id).map((step) => {
                  const sectionEnabled = section.enabled !== false;
                  if (step.operations.length === 1) {
                    return operationRow(
                      step,
                      step.operations[0]!,
                      sectionEnabled,
                      `${step.number}`,
                      false,
                    );
                  }

                  const open = isOpen(step);
                  const selected =
                    selectedOperationId === null &&
                    workspace.selectedInstructionId === step.instruction.id;
                  const memberIds = step.operations.map((operation) => operation.id);
                  return (
                    <div key={step.instruction.id} className="step-group">
                      <div
                        role="option"
                        aria-selected={selected}
                        aria-expanded={open}
                        data-instruction-id={step.instruction.id}
                        tabIndex={selected ? 0 : -1}
                        className={`step-row step-parent${selected ? " selected" : ""}${
                          sectionEnabled ? "" : " disabled"
                        }`}
                        onClick={() => workspace.selectInstruction(step.instruction.id)}
                        onFocus={() => workspace.selectInstruction(step.instruction.id)}
                      >
                        <input
                          type="checkbox"
                          aria-label={`Include ${step.instruction.id} in a block`}
                          checked={memberIds.every((id) => chosen.includes(id))}
                          onClick={(event) => event.stopPropagation()}
                          onChange={(event) => toggleChosen(memberIds, event.target.checked)}
                        />
                        <span className="step-index">{step.number}</span>
                        <span className="step-instruction">
                          {instructionText(step.instruction, step.operations)}
                        </span>
                        <span className="muted step-flag">
                          {`${step.operations.length} operations`}
                        </span>
                        {/* EDIT-01 / FORM-04: a step carries what its operations
                            say about themselves, so the list shows what blocks a
                            save without opening every step. */}
                        {step.operations.some((operation) =>
                          workspace.errors.has(operation.id),
                        ) && (
                          <span
                            className="error step-flag"
                            aria-label={`${step.instruction.id} needs attention`}
                          >
                            Needs attention
                          </span>
                        )}
                        {step.operations.some((operation) => operation.unresolved === true) && (
                          <span className="error step-flag">Needs review</span>
                        )}
                        <button
                          type="button"
                          className="link"
                          aria-label={
                            open
                              ? `Collapse step ${step.number}`
                              : `Expand step ${step.number}`
                          }
                          onClick={(event) => {
                            event.stopPropagation();
                            setOpened((current) =>
                              open
                                ? current.filter((id) => id !== step.instruction.id)
                                : [...current, step.instruction.id],
                            );
                          }}
                        >
                          {open ? "Collapse" : "Expand"}
                        </button>
                      </div>
                      {open &&
                        step.operations.map((operation, index) =>
                          operationRow(
                            step,
                            operation,
                            sectionEnabled,
                            `${step.number}.${index + 1}`,
                            true,
                          ),
                        )}
                    </div>
                  );
                })
              )}
            </div>
          ))}
        </div>
      )}

      {onExtractBlock !== undefined && chosen.length > 0 && (
        <div className="panel-notice" id="make-block">
          <p>
            {`${chosen.length} ${chosen.length === 1 ? "operation" : "operations"} selected. A block keeps them in one place, and every case that uses it points at this exact revision.`}
          </p>
          {/* PROJ-05: what the block will hold, and which links leave the case
              before any of it is extracted. */}
          <h3>What the block will run</h3>
          <ol id="extract-preview">
            {extraction.operations.map((operation) => (
              <li key={operation.id}>{instructionFor(operation)}</li>
            ))}
          </ol>
          {extraction.affectedLinks.length > 0 && (
            <p className="error" role="alert" id="extract-links">
              {`${extraction.affectedLinks.length} linked step(s) stay in the case and point into the block: ${extraction.affectedLinks
                .map((operation) => operation.id)
                .join(", ")}. Repair the links after extracting.`}
            </p>
          )}
          <div className="field">
            <label htmlFor="block-id">Block ID</label>
            <input id="block-id" type="text" value={blockId} onChange={(event) => setBlockId(event.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="block-name">Block name</label>
            <input id="block-name" type="text" value={blockName} onChange={(event) => setBlockName(event.target.value)} />
          </div>
          <div className="actions">
            <button
              id="make-block-confirm"
              type="button"
              disabled={blockId.trim() === "" || blockName.trim() === ""}
              onClick={() => {
                onExtractBlock(blockId.trim(), blockName.trim(), chosen);
                setChosen([]);
                setBlockId("");
                setBlockName("");
              }}
            >
              Make a block
            </button>
            <button type="button" className="secondary" onClick={() => setChosen([])}>
              Clear selection
            </button>
          </div>
        </div>
      )}

      <div className="actions" id="step-actions">
        <button type="button" className="secondary" onClick={() => workspace.addSection("New section")}>
          Add section
        </button>
        <button
          type="button"
          className="secondary"
          disabled={!workspace.canUndo}
          onClick={() => workspace.undo()}
        >
          Undo
        </button>
        <button
          type="button"
          className="secondary"
          disabled={!workspace.canRedo}
          onClick={() => workspace.redo()}
        >
          Redo
        </button>
      </div>

      {pendingDelete !== null && (
        <div className="panel-notice" role="alert" id="broken-links">
          <p>
            {`Deleting ${pendingDelete} would break ${workspace.stepDependents(pendingDelete).length} linked step(s): ${workspace
              .stepDependents(pendingDelete)
              .map((step) => step.id)
              .join(", ")}.`}
          </p>
          <div className="actions">
            <button
              type="button"
              onClick={() => {
                workspace.removeNumberedStep(pendingDelete);
                setPendingDelete(null);
              }}
            >
              Delete anyway
            </button>
            <button type="button" className="secondary" onClick={() => setPendingDelete(null)}>
              Keep the step
            </button>
          </div>
        </div>
      )}

      <p className="muted" id="step-list-keys">
        Arrow keys move between steps and the operations of an open step. Hold Alt with an
        arrow key to move the selected step, with everything it runs.
      </p>

      {selectedStep !== undefined && (
        <div className="actions">
          <button
            type="button"
            className="secondary"
            onClick={() => moveSelected(selectedStep, -1)}
          >
            Move up
          </button>
          <button
            type="button"
            className="secondary"
            onClick={() => moveSelected(selectedStep, 1)}
          >
            Move down
          </button>
          <button
            type="button"
            className="secondary"
            onClick={() => workspace.duplicateNumberedStep(selectedStep.instruction.id)}
          >
            Duplicate step
          </button>
          <button
            type="button"
            className="secondary"
            onClick={() => {
              if (workspace.stepDependents(selectedStep.instruction.id).length > 0) {
                setPendingDelete(selectedStep.instruction.id);
                return;
              }
              workspace.removeNumberedStep(selectedStep.instruction.id);
            }}
          >
            Delete step
          </button>
          <select
            aria-label="Move to section"
            value=""
            onChange={(event) => {
              if (event.target.value === "") return;
              workspace.moveStepToSection(selectedStep.instruction.id, event.target.value);
            }}
          >
            <option value="">Move to section…</option>
            {workspace.draft.sections.map((section) => (
              <option key={section.id} value={section.id}>
                {section.name}
              </option>
            ))}
          </select>
          {workspace.selected !== undefined && selectedStep.operations.length > 1 && (
            <>
              <button
                id="move-operation-up"
                type="button"
                className="secondary"
                onClick={() => workspace.move(workspace.selected!.id, -1)}
              >
                Move operation up
              </button>
              <button
                id="move-operation-down"
                type="button"
                className="secondary"
                onClick={() => workspace.move(workspace.selected!.id, 1)}
              >
                Move operation down
              </button>
              <button
                id="delete-operation"
                type="button"
                className="secondary"
                onClick={() => workspace.remove(workspace.selected!.id)}
              >
                Delete operation
              </button>
            </>
          )}
          <button
            id="record-over"
            type="button"
            className="secondary"
            disabled={!canRecordOver || workspace.selected === undefined}
            onClick={() => onRecordOver(workspace.selected!.id)}
          >
            Record over this step
          </button>
          <button
            id="run-to-here"
            type="button"
            className="secondary"
            disabled={!canRun || workspace.selected === undefined}
            onClick={() => onRunToHere(workspace.selected!.id)}
          >
            Run to here
          </button>
        </div>
      )}
    </section>
  );
}
