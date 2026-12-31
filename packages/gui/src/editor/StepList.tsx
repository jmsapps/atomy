import {
  instructionFor,
  instructionText,
  isInstructionStale,
  isOverrideStale,
  occurrenceOutline,
  type BlockSummary,
  type NumberedStep,
  type OccurrenceExpandedEvent,
  type Section,
  type Step,
} from "@atomy/core";
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Icon } from "../recorder/Icon.js";
import { Menu } from "../ui/Menu.js";
import type { Workspace } from "../workspace/useWorkspace.js";
import { currentBlockNames } from "./currentBlockNames.js";

export interface BlockChild {
  readonly occurrenceId: string;
  readonly occurrence: string;
  readonly number: string;
  readonly instruction: string;
  readonly depth: number;
  readonly blockUuid: string | null;
}

interface Row {
  readonly key: string;
  readonly number: string;
  readonly text: string;
  readonly instructionId: string;
  readonly operation: Step | null;
  readonly child?: BlockChild;
  readonly nested: boolean;
  readonly open?: boolean;
  readonly enabled: boolean;
  readonly badge?: string;
  readonly issue?: string;
  readonly stale: boolean;
}

export interface StepListProps {
  readonly workspace: Workspace;
  readonly blocks: readonly BlockSummary[];
  readonly expansions: Readonly<Record<string, OccurrenceExpandedEvent>>;
  readonly child: BlockChild | null;
  readonly reveal: string | null;
  readonly extracting: readonly string[] | null;
  readonly insert: ReactNode;
  readonly actions: ReactNode;
  onChild(child: BlockChild | null): void;
  onSelect(): void;
  onExpand(occurrenceId: string): void;
  onRevealed(found: boolean): void;
  onExtracting(stepIds: readonly string[]): void;
}

export function occurrenceOf(operation: Step): string | null {
  return operation.kind === "block" ? (operation.occurrenceId ?? operation.id) : null;
}

function inCase(occurrence: string): string {
  return occurrence.split("/").slice(1).join("/");
}

export function StepList(props: StepListProps): ReactNode {
  const { workspace, blocks, expansions, child: selectedChild, extracting } = props;
  const { steps, draft } = workspace;
  const list = useRef<HTMLDivElement>(null);
  const moved = useRef<string | null>(null);
  const [opened, setOpened] = useState<readonly string[]>([]);

  const toggle = (id: string, open: boolean): void =>
    setOpened((held) => (open ? [...held.filter((entry) => entry !== id), id] : held.filter((entry) => entry !== id)));

  const childrenOf = (operation: Step, number: string): readonly BlockChild[] => {
    const occurrenceId = occurrenceOf(operation);
    const expansion = occurrenceId === null ? undefined : expansions[occurrenceId];
    if (occurrenceId === null || expansion === undefined) return [];
    return occurrenceOutline(expansion.steps.map((entry) => entry.occurrence), number).flatMap((entry, index) => {
      const expanded = expansion.steps[index];
      return expanded === undefined
        ? []
        : [{ ...entry, occurrenceId, instruction: expanded.instruction, blockUuid: expanded.blockUuid }];
    });
  };

  const blockBadge = (operation: Step): { badge?: string } => {
    if (operation.kind !== "block") return {};
    const count = (blocks.find((entry) => entry.uuid === operation.blockRef?.uuid)?.steps as
      | readonly Step[]
      | undefined)?.length;
    return { badge: count === undefined ? "Block" : `Block · ${count} ${count === 1 ? "step" : "steps"}` };
  };

  const named = currentBlockNames(blocks);

  const operationRows = (step: NumberedStep, operation: Step, number: string, nested: boolean, enabled: boolean): readonly Row[] => {
    const occurrenceId = occurrenceOf(operation);
    const open = occurrenceId === null ? undefined : opened.includes(occurrenceId);
    const issue =
      workspace.errors.get(operation.id)?.[0]?.message ??
      (open === true && occurrenceId !== null ? expansions[occurrenceId]?.error : undefined);
    const row: Row = {
      key: operation.id,
      number,
      text: nested ? instructionFor(named(operation)) : instructionText(step.instruction, step.operations.map(named)),
      instructionId: step.instruction.id,
      operation,
      nested,
      enabled: enabled && operation.enabled,
      stale: isOverrideStale(operation) || (!nested && isInstructionStale(step.instruction, step.operations)),
      ...(open === undefined ? {} : { open }),
      ...(issue == null || issue === "" ? {} : { issue }),
      ...blockBadge(operation),
    };
    if (open !== true) return [row];
    return [
      row,
      ...childrenOf(operation, number).map((child) => ({
        key: child.occurrence,
        number: child.number,
        text: child.instruction,
        instructionId: step.instruction.id,
        operation,
        child,
        nested: true,
        enabled: row.enabled,
        stale: false,
      })),
    ];
  };

  const rowsOf = (section: Section): readonly Row[] => {
    if (section.collapsed === true) return [];
    const enabled = section.enabled !== false;
    return steps
      .filter((step) => step.sectionId === section.id)
      .flatMap((step) => {
        const [only, ...others] = step.operations;
        if (only !== undefined && others.length === 0) return operationRows(step, only, `${step.number}`, false, enabled);
        const open = opened.includes(step.instruction.id);
        const issue = step.operations.flatMap((operation) => workspace.errors.get(operation.id) ?? [])[0]?.message;
        const parent: Row = {
          key: step.instruction.id,
          number: `${step.number}`,
          text: instructionText(step.instruction, step.operations.map(named)),
          instructionId: step.instruction.id,
          operation: null,
          nested: false,
          open,
          enabled: enabled && step.operations.some((operation) => operation.enabled),
          stale: isInstructionStale(step.instruction, step.operations) || (!open && step.operations.some(isOverrideStale)),
          ...(open || issue === undefined ? {} : { issue }),
        };
        return open
          ? [parent, ...step.operations.flatMap((operation, at) => operationRows(step, operation, `${step.number}.${at + 1}`, true, enabled))]
          : [parent];
      });
  };

  const rows = draft.sections.flatMap(rowsOf);

  const isSelected = (row: Row): boolean => {
    if (row.child !== undefined) return row.child.occurrence === selectedChild?.occurrence;
    if (selectedChild !== null) return false;
    return row.operation === null
      ? draft.selectedStepId === null && row.instructionId === workspace.selectedInstructionId
      : row.operation.id === draft.selectedStepId;
  };

  const select = (row: Row): void => {
    if (isSelected(row)) return;
    props.onSelect();
    if (row.child !== undefined) {
      workspace.select(row.operation!.id);
      props.onChild(row.child);
      return;
    }
    props.onChild(null);
    if (row.operation === null) workspace.selectInstruction(row.instructionId);
    else workspace.select(row.operation.id);
  };

  const focus = (key: string): void =>
    list.current?.querySelector<HTMLElement>(`[data-row="${CSS.escape(key)}"]`)?.focus();

  const setOpen = (row: Row, open: boolean): void => {
    const occurrenceId = row.operation === null ? null : occurrenceOf(row.operation);
    toggle(occurrenceId ?? row.instructionId, open);
    if (occurrenceId === null) return;
    if (open) props.onExpand(occurrenceId);
    else if (selectedChild?.occurrenceId === occurrenceId) props.onChild(null);
  };

  useEffect(() => {
    if (moved.current === null) return;
    focus(moved.current);
    moved.current = null;
  }, [steps]);

  const selectedOwner = workspace.selected === undefined ? undefined : workspace.selectedStep;
  useEffect(() => {
    if (selectedOwner !== undefined && selectedOwner.operations.length > 1) toggle(selectedOwner.instruction.id, true);
    if (selectedOwner !== undefined && draft.sections.find((section) => section.id === selectedOwner.sectionId)?.collapsed === true) {
      workspace.toggleCollapsed(selectedOwner.sectionId);
    }
  }, [draft.selectedStepId]);

  useEffect(() => {
    if (props.reveal === null) return;
    const referenceId = props.reveal.split("/")[2];
    const step = steps.find((entry) => entry.operations.some((operation) => occurrenceOf(operation) === referenceId));
    const at = step?.operations.findIndex((operation) => occurrenceOf(operation) === referenceId) ?? -1;
    if (referenceId === undefined || step === undefined || at === -1) return props.onRevealed(false);
    if (expansions[referenceId] === undefined) return props.onExpand(referenceId);
    const number = step.operations.length === 1 ? `${step.number}` : `${step.number}.${at + 1}`;
    const wanted = inCase(props.reveal);
    const child = childrenOf(step.operations[at]!, number).find((entry) => inCase(entry.occurrence) === wanted);
    toggle(referenceId, true);
    workspace.select(step.operations[at]!.id);
    if (child !== undefined) props.onChild(child);
    props.onRevealed(child !== undefined);
  }, [props.reveal, expansions]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if ((event.target as HTMLElement).closest("[role=option]") === null || rows.length === 0) return;
    const at = rows.findIndex(isSelected);
    const row = rows[at];
    if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
      if (row?.open === undefined || row.open === (event.key === "ArrowRight")) return;
      event.preventDefault();
      return setOpen(row, event.key === "ArrowRight");
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    const offset = event.key === "ArrowDown" ? 1 : -1;
    if (event.altKey) {
      if (row === undefined) return;
      moved.current = row.key;
      return workspace.moveStep(row.instructionId, offset);
    }
    const next = rows[Math.max(0, Math.min(at + offset, rows.length - 1))];
    if (next === undefined) return;
    select(next);
    focus(next.key);
  };

  const pick = (row: Row, include: boolean): void => {
    const ids = (steps.find((step) => step.instruction.id === row.instructionId)?.operations ?? [])
      .map((operation) => operation.id)
      .filter((id) => row.operation === null || row.operation.id === id);
    const others = (extracting ?? []).filter((id) => !ids.includes(id));
    props.onExtracting(include ? [...others, ...ids] : others);
  };

  const isPicked = (row: Row): boolean =>
    row.operation !== null
      ? extracting?.includes(row.operation.id) === true
      : steps
          .find((step) => step.instruction.id === row.instructionId)
          ?.operations.every((operation) => extracting?.includes(operation.id) === true) === true;

  const rowOf = (row: Row): ReactNode => {
    const selected = isSelected(row);
    return (
      <div
        key={row.key}
        role="option"
        data-row={row.key}
        data-step-id={row.child === undefined ? row.operation?.id : undefined}
        data-occurrence={row.child?.occurrence}
        aria-selected={selected}
        aria-expanded={row.open}
        tabIndex={selected || (rows.every((entry) => !isSelected(entry)) && row === rows[0]) ? 0 : -1}
        className={["step", row.nested ? "nested" : "", selected ? "selected" : "", row.enabled ? "" : "off"].join(" ")}
        style={row.child === undefined ? undefined : { paddingLeft: 20 + row.child.depth * 18 }}
        onClick={() => {
          select(row);
          if (row.operation === null && row.open === false) setOpen(row, true);
        }}
        onFocus={(event) => {
          if (event.target === event.currentTarget) select(row);
        }}
      >
        {extracting !== null && row.child === undefined && (
          <input
            name="include-step"
            type="checkbox"
            aria-label={`Include step ${row.number}`}
            checked={isPicked(row)}
            onClick={(event) => event.stopPropagation()}
            onChange={(event) => pick(row, event.target.checked)}
          />
        )}
        {!row.nested && (
          <span className="chevron">
            {row.open !== undefined && (
              <button
                type="button"
                className="ghost"
                tabIndex={-1}
                aria-label={`${row.open ? "Collapse" : "Expand"} step ${row.number}`}
                onClick={(event) => {
                  event.stopPropagation();
                  setOpen(row, !row.open);
                }}
              >
                <Icon name={row.open ? "down" : "right"} />
              </button>
            )}
          </span>
        )}
        <span className="number">{row.number}</span>
        <span className="grow step-text">
          {row.text}
          {row.issue !== undefined && <small className="error">{row.issue}</small>}
          {row.stale && row.issue === undefined && <small className="warn-text">Review wording</small>}
        </span>
        {!row.enabled && <span className="badge">Off</span>}
        {row.badge !== undefined &&
          (row.nested ? (
            <button
              type="button"
              className="badge"
              tabIndex={-1}
              aria-label={`${row.open === true ? "Collapse" : "Expand"} step ${row.number}`}
              onClick={(event) => {
                event.stopPropagation();
                setOpen(row, row.open !== true);
              }}
            >
              {row.badge}
            </button>
          ) : (
            <span className="badge">{row.badge}</span>
          ))}
      </div>
    );
  };

  const sectionOf = (section: Section, at: number): ReactNode => {
    const count = steps.filter((step) => step.sectionId === section.id).length;
    return (
      <div key={section.id} role="group" aria-label={section.name}>
        {draft.sections.length > 1 && (
          <div className="section-head">
            <button
              type="button"
              className="ghost compact"
              aria-label={`${section.collapsed === true ? "Expand" : "Collapse"} ${section.name}`}
              aria-expanded={section.collapsed !== true}
              onClick={() => workspace.toggleCollapsed(section.id)}
            >
              <Icon name={section.collapsed === true ? "right" : "down"} />
            </button>
            <input
              name="section-name"
              className="section-name grow"
              aria-label={`Name of section ${at + 1}`}
              value={section.name}
              onChange={(event) => workspace.renameSection(section.id, event.target.value)}
            />
            <small>
              {count} {count === 1 ? "step" : "steps"}
              {section.enabled === false && " · off"}
            </small>
            <Menu
              label="Section"
              name={`Section ${section.name}`}
              className="link"
              items={[
                {
                  label: section.enabled === false ? "Turn section on" : "Turn section off",
                  onSelect: () => workspace.toggleSectionEnabled(section.id),
                },
                { label: "Move section up", disabled: at === 0, onSelect: () => workspace.moveSection(section.id, -1) },
                {
                  label: "Move section down",
                  disabled: at === draft.sections.length - 1,
                  onSelect: () => workspace.moveSection(section.id, 1),
                },
                {
                  label: count === 0 ? "Delete section" : "Delete section and its steps",
                  danger: true,
                  divided: true,
                  onSelect: () => workspace.removeSection(section.id),
                },
              ]}
            />
          </div>
        )}
        {rowsOf(section).map(rowOf)}
      </div>
    );
  };

  return (
    <section className="sheet steps" aria-labelledby="steps-heading">
      <div className="split steps-head">
        <h2 id="steps-heading">Steps</h2>
        {props.insert}
      </div>
      {steps.length === 0 && draft.sections.length <= 1 ? (
        <p className="pad" id="steps-empty">This case has no steps yet.</p>
      ) : (
        <div role="listbox" aria-label="Steps" ref={list} onKeyDown={onKeyDown}>
          {draft.sections.map(sectionOf)}
        </div>
      )}
      {workspace.selectedStep !== undefined && extracting === null && (
        <div className="flex steps-foot">
          <button
            type="button"
            className="secondary compact"
            title="Alt + Up"
            onClick={() => workspace.moveStep(workspace.selectedStep!.instruction.id, -1)}
          >
            Move up
          </button>
          <button
            type="button"
            className="secondary compact"
            title="Alt + Down"
            onClick={() => workspace.moveStep(workspace.selectedStep!.instruction.id, 1)}
          >
            Move down
          </button>
          {props.actions}
        </div>
      )}
    </section>
  );
}
