import { useCallback, useMemo, useState } from "react";
import {
  addSection,
  createDraft,
  dependentSteps,
  dropProvisionalStart,
  moveSection,
  moveStepToSection,
  removeSection,
  replaceRange,
  updateSection,
  draftErrors,
  duplicateStep,
  insertStep,
  moveStep,
  removeStep,
  selectStep,
  selfStarting,
  updateStep,
  type CaseDraft,
  type NewStep,
  type RecordedDraft,
  type Step,
} from "@atomy/core";
import {
  EMPTY_RUN,
  type BlockSummary,
  type DatasetBinding,
  type RunResult,
  type RunState,
  type StepOutcome,
} from "@atomy/core";

/** REC: the editor's own mode, driven by the recorder session over the command channel. */
export type RecordingMode = "idle" | "recording" | "paused" | "stopped" | "disconnected";

export interface Workspace {
  readonly draft: CaseDraft;
  readonly mode: RecordingMode;
  readonly run: RunResult;
  readonly errors: ReadonlyMap<string, readonly { field: string; message: string }[]>;
  readonly selected: Step | undefined;
  setTitle(title: string): void;
  /** LIB-05: the workbook requirement this case proves. */
  setReqId(reqId: string): void;
  select(stepId: string | null): void;
  add(step: NewStep, index?: number): void;
  update(stepId: string, changes: Partial<Omit<Step, "id">>): void;
  move(stepId: string, offset: number): void;
  duplicate(stepId: string): void;
  remove(stepId: string): void;
  setMode(mode: RecordingMode): void;
  setRunState(state: RunState): void;
  setStepOutcome(stepId: string, outcome: StepOutcome, observed: string): void;
  markSaved(): void;
  replace(draft: CaseDraft): void;
  /** REC-03: lay a finished recording out as numbered steps, with its staged blocks. */
  applyRecording(recorded: RecordedDraft, keepTitle: boolean): void;
  /** BLK-02: insert a reference pinned to the block's active revision. */
  insertBlock(block: BlockSummary, bindings: Readonly<Record<string, string>>): void;
  /** BLK-04: run this case over the chosen rows of one table revision. */
  bindDataset(binding: DatasetBinding | null): void;
  addSection(name: string): void;
  renameSection(sectionId: string, name: string): void;
  toggleCollapsed(sectionId: string): void;
  toggleSectionEnabled(sectionId: string): void;
  moveSection(sectionId: string, offset: number): void;
  removeSection(sectionId: string): void;
  moveToSection(stepId: string, sectionId: string, index?: number): void;
  dependents(stepId: string): readonly Step[];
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
  const [mode, setModeState] = useState<RecordingMode>("idle");
  const [run, setRun] = useState<RunResult>(EMPTY_RUN);

  const errors = useMemo(() => draftErrors(draft), [draft]);
  const selected = useMemo(
    () => draft.sections.flatMap((section) => section.steps).find((step) => step.id === draft.selectedStepId),
    [draft],
  );

  const setStepOutcome = useCallback((stepId: string, outcome: StepOutcome, observed: string) => {
    setRun((current) => {
      const steps = current.steps.some((result) => result.stepId === stepId)
        ? current.steps.map((result) =>
            result.stepId === stepId ? { stepId, outcome, observed } : result,
          )
        : [...current.steps, { stepId, outcome, observed }];
      // Typing an observation means the run happened: leave idle so the RUN-05
      // summary applies instead of reading "not run yet" beside a failed row.
      const state = current.state === "idle" ? "passed" : current.state;
      return { ...current, state, steps };
    });
  }, []);

  return {
    draft,
    mode,
    run,
    errors,
    selected,
    setTitle: (title) => change((current) => ({ ...current, title, dirty: true })),
    setReqId: (reqId) => change((current) => ({ ...current, reqId, dirty: true })),
    // Selection is not an edit, so it never enters the history.
    select: (stepId) => setDraft((current) => selectStep(current, stepId)),
    add: (step, index) =>
      change((current) =>
        insertStep(current, current.sections.at(-1)?.id ?? "steps", step, index).draft,
      ),
    insertBlock: (block, bindings) =>
      change((current) => {
        // NAV-01: a self-starting block inserted as the first operation supplies
        // the case's start, so the suggested opening navigation gives way to it.
        const nothingYet = current.sections
          .flatMap((section) => section.steps)
          .every((step) => step.provisional === true);
        const base =
          nothingYet && selfStarting((block.steps ?? []) as readonly Step[])
            ? dropProvisionalStart(current)
            : current;
        const inserted = insertStep(base, base.sections.at(-1)?.id ?? "steps", {
          kind: "block",
          blockRef: {
            uuid: block.uuid,
            revisionId: block.activeRevisionId,
            id: block.id,
            name: block.name,
          },
          bindings: Object.fromEntries(
            Object.entries(bindings).filter(([, value]) => value !== ""),
          ),
        });
        // BLK-03: the occurrence is the step's own identity, unique by construction.
        return updateStep(inserted.draft, inserted.stepId, { occurrenceId: inserted.stepId });
      }),
    bindDataset: (binding) =>
      change((current) => {
        const { dataset: _previous, ...rest } = current;
        return binding === null ? rest : { ...rest, dataset: binding };
      }),
    update: (stepId, changes) => change((current) => updateStep(current, stepId, changes)),
    move: (stepId, offset) => change((current) => moveStep(current, stepId, offset)),
    duplicate: (stepId) => change((current) => duplicateStep(current, stepId).draft),
    remove: (stepId) => change((current) => removeStep(current, stepId)),
    addSection: (name) => change((current) => addSection(current, name).draft),
    renameSection: (sectionId, name) => change((current) => updateSection(current, sectionId, { name })),
    toggleCollapsed: (sectionId) =>
      change((current) =>
        updateSection(current, sectionId, {
          collapsed: !(current.sections.find((section) => section.id === sectionId)?.collapsed ?? false),
        }),
      ),
    toggleSectionEnabled: (sectionId) =>
      change((current) =>
        updateSection(current, sectionId, {
          enabled: !(current.sections.find((section) => section.id === sectionId)?.enabled ?? true),
        }),
      ),
    moveSection: (sectionId, offset) => change((current) => moveSection(current, sectionId, offset)),
    removeSection: (sectionId) => change((current) => removeSection(current, sectionId)),
    moveToSection: (stepId, sectionId, index) =>
      change((current) => moveStepToSection(current, stepId, sectionId, index)),
    dependents: (stepId) => dependentSteps(draft, stepId),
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
    setMode: setModeState,
    setRunState: (state) => setRun((current) => ({ ...current, state })),
    setStepOutcome,
    markSaved: () => setDraft((current) => ({ ...current, dirty: false })),
    replace: (next) => {
      setPast([]);
      setFuture([]);
      setDraft(next);
    },
    applyRecording: (recorded, keepTitle) =>
      change((current) => ({
        ...recorded.draft,
        uuid: current.uuid,
        title: keepTitle ? current.title : recorded.draft.title,
        reqId: current.reqId,
        description: current.description,
        preconditions: current.preconditions,
        ...(current.dataset === undefined ? {} : { dataset: current.dataset }),
      })),
  };
}
