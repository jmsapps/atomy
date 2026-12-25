import { useCallback, useMemo, useState } from "react";
import {
  addSection,
  createDraft,
  duplicateInstruction,
  groupIntoInstruction,
  instructionDependents,
  moveInstruction,
  moveInstructionToSection,
  numberedSteps,
  removeInstruction,
  updateInstruction,
  setWording,
  moveSection,
  removeSection,
  replaceRange,
  updateSection,
  draftErrors,
  insertStep,
  moveStep,
  removeStep,
  selectStep,
  updateStep,
  type CaseDraft,
  type DatasetBinding,
  type InstructionChange,
  type NewStep,
  type NumberedStep,
  type RecordedDraft,
  type Step,
} from "@atomy/core";

export interface Workspace {
  readonly draft: CaseDraft;
  readonly errors: ReadonlyMap<string, readonly { field: string; message: string }[]>;
  readonly selected: Step | undefined;
  /** PROJ-02: the numbered steps the analyst reads, each with its operations. */
  readonly steps: readonly NumberedStep[];
  /** PROJ-02: the numbered step under edit, which may hold several operations. */
  readonly selectedInstructionId: string | null;
  readonly selectedStep: NumberedStep | undefined;
  selectInstruction(instructionId: string | null): void;
  updateInstruction(instructionId: string, change: InstructionChange): void;
  setWording(instructionId: string, operationId: string | null, text: string): void;
  moveStep(instructionId: string, offset: number): void;
  duplicateNumberedStep(instructionId: string): void;
  removeNumberedStep(instructionId: string): void;
  moveStepToSection(instructionId: string, sectionId: string): void;
  stepDependents(instructionId: string): readonly Step[];
  /**
   * PROJ-02: assemble one numbered step in the editor and put it at an explicit
   * position. Nothing runs: the operations are written, not executed.
   */
  insertNumberedStep(
    operations: readonly NewStep[],
    placement: {
      sectionId: string;
      index?: number;
      text?: string;
      expectedResult?: string;
    },
  ): {
    draft: CaseDraft;
    instructionId: string | null;
    operationIds: readonly string[];
  };
  setTitle(title: string): void;
  /** LIB-05: the workbook requirement this case proves. */
  setReqId(reqId: string): void;
  select(stepId: string | null): void;
  update(stepId: string, changes: Partial<Omit<Step, "id">>): void;
  setEnabled(stepIds: readonly string[], enabled: boolean): void;
  move(stepId: string, offset: number): void;
  remove(stepId: string): void;
  markSaved(): void;
  replace(draft: CaseDraft): void;
  reshape(draft: CaseDraft): void;
  /** REC-03: lay a finished recording out as numbered steps, with its staged blocks. */
  applyRecording(recorded: RecordedDraft, keepTitle: boolean, options?: { dirty?: boolean }): void;
  /** BLK-04: run this case over the chosen rows of one table revision. */
  bindDataset(binding: DatasetBinding | null): void;
  addSection(name: string): void;
  renameSection(sectionId: string, name: string): void;
  toggleCollapsed(sectionId: string): void;
  toggleSectionEnabled(sectionId: string): void;
  moveSection(sectionId: string, offset: number): void;
  removeSection(sectionId: string): void;
  replaceRange(stepIds: readonly string[], steps: readonly NewStep[]): readonly Step[];
  undo(): void;
  redo(): void;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
}

const HISTORY_LIMIT = 50;

export function useWorkspace(): Workspace {
  const [draft, setDraft] = useState<CaseDraft>(() => createDraft("Untitled case"));
  // EDIT-01: undo and redo over the whole draft, bounded.
  const [past, setPast] = useState<readonly CaseDraft[]>([]);
  const [future, setFuture] = useState<readonly CaseDraft[]>([]);

  const change = useCallback((apply: (current: CaseDraft) => CaseDraft) => {
    setDraft((current) => {
      const next = apply(current);
      if (next === current) return current;
      setPast((entries) => [...entries, current].slice(-HISTORY_LIMIT));
      setFuture([]);
      return next;
    });
  }, []);

  const [selectedInstruction, setSelectedInstruction] = useState<string | null>(null);

  const errors = useMemo(() => draftErrors(draft), [draft]);
  const steps = useMemo(() => numberedSteps(draft), [draft]);
  const selected = useMemo(
    () => draft.sections.flatMap((section) => section.steps).find((step) => step.id === draft.selectedStepId),
    [draft],
  );

  // PROJ-02: an operation is always read inside the numbered step that owns it, so
  // selecting either one settles both.
  const owner =
    draft.selectedStepId === null
      ? undefined
      : steps.find((entry) => entry.instruction.operationIds.includes(draft.selectedStepId!));
  const selectedInstructionId =
    owner?.instruction.id ??
    (steps.some((entry) => entry.instruction.id === selectedInstruction)
      ? selectedInstruction
      : null);
  const selectedStep = steps.find((entry) => entry.instruction.id === selectedInstructionId);

  return {
    draft,
    errors,
    selected,
    steps,
    selectedInstructionId,
    selectedStep,
    selectInstruction: (instructionId) => {
      setSelectedInstruction(instructionId);
      setDraft((current) => selectStep(current, null));
    },
    updateInstruction: (instructionId, instructionChange) =>
      change((current) => updateInstruction(current, instructionId, instructionChange)),
    setWording: (instructionId, operationId, text) =>
      change((current) => setWording(current, instructionId, operationId, text)),
    moveStep: (instructionId, offset) => {
      setSelectedInstruction(instructionId);
      change((current) => moveInstruction(current, instructionId, offset));
    },
    duplicateNumberedStep: (instructionId) =>
      change((current) => {
        const copy = duplicateInstruction(current, instructionId);
        if (copy.instructionId !== null) setSelectedInstruction(copy.instructionId);
        return copy.draft;
      }),
    removeNumberedStep: (instructionId) => {
      setSelectedInstruction(null);
      change((current) => removeInstruction(current, instructionId));
    },
    moveStepToSection: (instructionId, sectionId) => {
      setSelectedInstruction(instructionId);
      change((current) => moveInstructionToSection(current, instructionId, sectionId));
    },
    stepDependents: (instructionId) => instructionDependents(draft, instructionId),
    insertNumberedStep: (operations, placement) => {
      let next = draft;
      const operationIds: string[] = [];
      for (const [offset, operation] of operations.entries()) {
        const inserted = insertStep(
          next,
          placement.sectionId,
          operation,
          placement.index === undefined ? undefined : placement.index + offset,
        );
        next = inserted.draft;
        operationIds.push(inserted.stepId);
      }
      const grouped = groupIntoInstruction(next, placement.sectionId, operationIds, {
        ...(placement.text === undefined ? {} : { text: placement.text }),
        ...(placement.expectedResult === undefined
          ? {}
          : { expectedResult: placement.expectedResult }),
      });

      const result: CaseDraft = { ...grouped.draft, selectedStepId: operationIds[0] ?? null };
      change(() => result);
      if (grouped.instructionId !== null) setSelectedInstruction(grouped.instructionId);
      return {
        draft: result,
        instructionId: grouped.instructionId,
        operationIds,
      };
    },
    setTitle: (title) => change((current) => ({ ...current, title, dirty: true })),
    setReqId: (reqId) => change((current) => ({ ...current, reqId, dirty: true })),
    // Selection is not an edit, so it never enters the history.
    select: (stepId) => {
      if (stepId !== null) setSelectedInstruction(null);
      setDraft((current) => selectStep(current, stepId));
    },
    bindDataset: (binding) =>
      change((current) => {
        const { dataset: _previous, ...rest } = current;
        return { ...rest, dirty: true, ...(binding === null ? {} : { dataset: binding }) };
      }),
    update: (stepId, changes) => change((current) => updateStep(current, stepId, changes)),
    setEnabled: (stepIds, enabled) =>
      change((current) => stepIds.reduce((next, stepId) => updateStep(next, stepId, { enabled }), current)),
    move: (stepId, offset) => change((current) => moveStep(current, stepId, offset)),
    remove: (stepId) => change((current) => removeStep(current, stepId)),
    addSection: (name) => change((current) => addSection(current, name).draft),
    renameSection: (sectionId, name) => change((current) => updateSection(current, sectionId, { name })),
    toggleCollapsed: (sectionId) =>
      setDraft((current) => ({
        ...updateSection(current, sectionId, {
          collapsed: !(current.sections.find((section) => section.id === sectionId)?.collapsed ?? false),
        }),
        dirty: current.dirty,
      })),
    toggleSectionEnabled: (sectionId) =>
      change((current) =>
        updateSection(current, sectionId, {
          enabled: !(current.sections.find((section) => section.id === sectionId)?.enabled ?? true),
        }),
      ),
    moveSection: (sectionId, offset) => change((current) => moveSection(current, sectionId, offset)),
    removeSection: (sectionId) => change((current) => removeSection(current, sectionId)),
    replaceRange: (stepIds, steps) => {
      const result = replaceRange(draft, stepIds, steps);
      change(() => result.draft);
      return result.brokenLinks;
    },
    canUndo: past.length > 0,
    canRedo: future.length > 0,
    undo: () =>
      setDraft((current) => {
        const previous = past.at(-1);
        if (previous === undefined) return current;
        setPast((entries) => entries.slice(0, -1));
        setFuture((entries) => [current, ...entries].slice(0, HISTORY_LIMIT));
        return previous;
      }),
    redo: () =>
      setDraft((current) => {
        const next = future[0];
        if (next === undefined) return current;
        setFuture((entries) => entries.slice(1));
        setPast((entries) => [...entries, current].slice(-HISTORY_LIMIT));
        return next;
      }),
    markSaved: () => setDraft((current) => ({ ...current, dirty: false })),
    replace: (next) => {
      setPast([]);
      setFuture([]);
      setSelectedInstruction(null);
      setDraft(next);
    },
    reshape: (next) =>
      change((current) => ({
        ...(current.newBlocks === undefined ? {} : { newBlocks: current.newBlocks }),
        ...next,
        dirty: true,
      })),
    applyRecording: (recorded, keepTitle, options) =>
      change((current) => ({
        ...recorded.draft,
        // REC-04: a recording merged into an open case is unsaved work until Save.
        ...(options?.dirty === true ? { dirty: true } : {}),
        uuid: current.uuid,
        title: keepTitle ? current.title : recorded.draft.title,
        reqId: current.reqId,
        description: current.description,
        preconditions: current.preconditions,
        ...(current.dataset === undefined ? {} : { dataset: current.dataset }),
      })),
  };
}
