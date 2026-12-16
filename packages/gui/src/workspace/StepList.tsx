import { useRef, type KeyboardEvent, type ReactNode } from "react";
import { instructionFor, type Step } from "@atomy/core";
import type { Workspace } from "./useWorkspace.js";

const KIND_LABEL: Record<Step["kind"], string> = {
  action: "Action",
  assert: "Check",
  screenshot: "Screenshot",
  manual: "Manual",
};

export function StepList({
  workspace,
  onRunToHere,
  canRun,
}: {
  workspace: Workspace;
  onRunToHere: (stepId: string) => void;
  canRun: boolean;
}): ReactNode {
  const steps = workspace.draft.sections.flatMap((section) => section.steps);
  const listRef = useRef<HTMLDivElement>(null);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (steps.length === 0) return;
    const current = steps.findIndex((step) => step.id === workspace.draft.selectedStepId);
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const next = event.key === "ArrowDown" ? Math.min(current + 1, steps.length - 1) : Math.max(current - 1, 0);
      const target = steps[next === -1 ? 0 : next];
      if (target !== undefined) {
        workspace.select(target.id);
        listRef.current?.querySelector<HTMLElement>(`[data-step-id="${target.id}"]`)?.focus();
      }
    }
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
          ref={listRef}
          onKeyDown={onKeyDown}
        >
          {steps.map((step, index) => {
            const selected = step.id === workspace.draft.selectedStepId;
            const invalid = workspace.errors.has(step.id);
            return (
              <div
                key={step.id}
                role="option"
                aria-selected={selected}
                data-step-id={step.id}
                tabIndex={selected ? 0 : -1}
                className={`step-row${selected ? " selected" : ""}${step.enabled ? "" : " disabled"}`}
                onClick={() => workspace.select(step.id)}
                onFocus={() => workspace.select(step.id)}
              >
                <span className="step-index">{index + 1}</span>
                <span className="step-kind">{KIND_LABEL[step.kind]}</span>
                <span className="step-instruction">{instructionFor(step)}</span>
                {invalid && (
                  <span className="error step-flag" aria-label={`${step.id} needs attention`}>
                    Needs attention
                  </span>
                )}
                {step.unresolved === true && (
                  <span className="error step-flag">Needs review</span>
                )}
                {!step.enabled && <span className="muted step-flag">Disabled</span>}
              </div>
            );
          })}
        </div>
      )}

      {workspace.selected !== undefined && (
        <div className="actions">
          <button type="button" className="secondary" onClick={() => workspace.move(workspace.selected!.id, -1)}>
            Move up
          </button>
          <button type="button" className="secondary" onClick={() => workspace.move(workspace.selected!.id, 1)}>
            Move down
          </button>
          <button type="button" className="secondary" onClick={() => workspace.duplicate(workspace.selected!.id)}>
            Duplicate step
          </button>
          <button type="button" className="secondary" onClick={() => workspace.remove(workspace.selected!.id)}>
            Delete step
          </button>
          <button
            id="run-to-here"
            type="button"
            className="secondary"
            disabled={!canRun}
            onClick={() => onRunToHere(workspace.selected!.id)}
          >
            Run to here
          </button>
        </div>
      )}
    </section>
  );
}
