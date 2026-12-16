import { useCallback, useMemo, useState } from "react";
import {
  createDraft,
  draftErrors,
  duplicateStep,
  insertStep,
  moveStep,
  removeStep,
  selectStep,
  updateStep,
  type CaseDraft,
  type NewStep,
  type Step,
} from "@atomy/core";
import { EMPTY_RUN, type RunResult, type StepOutcome, type RunState } from "@atomy/core";

/** REC: the editor's own mode, driven by the recorder session over the command channel. */
export type RecordingMode = "idle" | "recording" | "paused" | "stopped" | "disconnected";

export interface Workspace {
  readonly draft: CaseDraft;
  readonly mode: RecordingMode;
  readonly run: RunResult;
  readonly errors: ReadonlyMap<string, readonly { field: string; message: string }[]>;
  readonly selected: Step | undefined;
  setTitle(title: string): void;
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
}

export function useWorkspace(): Workspace {
  const [draft, setDraft] = useState<CaseDraft>(() => createDraft("Untitled case"));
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
    setTitle: (title) => setDraft((current) => ({ ...current, title, dirty: true })),
    select: (stepId) => setDraft((current) => selectStep(current, stepId)),
    add: (step, index) => setDraft((current) => insertStep(current, "steps", step, index).draft),
    update: (stepId, changes) => setDraft((current) => updateStep(current, stepId, changes)),
    move: (stepId, offset) => setDraft((current) => moveStep(current, stepId, offset)),
    duplicate: (stepId) => setDraft((current) => duplicateStep(current, stepId).draft),
    remove: (stepId) => setDraft((current) => removeStep(current, stepId)),
    setMode: setModeState,
    setRunState: (state) => setRun((current) => ({ ...current, state })),
    setStepOutcome,
    markSaved: () => setDraft((current) => ({ ...current, dirty: false })),
    replace: (next) => setDraft(next),
  };
}
