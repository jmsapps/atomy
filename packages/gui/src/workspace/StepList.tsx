import { useRef, useState, type KeyboardEvent, type ReactNode } from "react";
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
  canRecordOver,
  onRecordOver,
}: {
  workspace: Workspace;
  onRunToHere: (stepId: string) => void;
  canRun: boolean;
  canRecordOver: boolean;
  onRecordOver: (stepId: string) => void;
}): ReactNode {
  const steps = workspace.draft.sections.flatMap((section) => section.steps);
  const listRef = useRef<HTMLDivElement>(null);
  const [pendingDelete, setPendingDelete] = useState<string | null>(null);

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
                  {`${section.steps.length} ${section.steps.length === 1 ? "step" : "steps"} hidden`}
                </p>
              ) : (
                section.steps.map((step) => {
                  const selected = step.id === workspace.draft.selectedStepId;
                  const invalid = workspace.errors.has(step.id);
                  const position = steps.findIndex((entry) => entry.id === step.id);
                  return (
                    <div
                      key={step.id}
                      role="option"
                      aria-selected={selected}
                      data-step-id={step.id}
                      tabIndex={selected ? 0 : -1}
                      className={`step-row${selected ? " selected" : ""}${
                        step.enabled && section.enabled !== false ? "" : " disabled"
                      }`}
                      onClick={() => workspace.select(step.id)}
                      onFocus={() => workspace.select(step.id)}
                    >
                      <span className="step-index">{position + 1}</span>
                      <span className="step-kind">{KIND_LABEL[step.kind]}</span>
                      <span className="step-instruction">{instructionFor(step)}</span>
                      {invalid && (
                        <span className="error step-flag" aria-label={`${step.id} needs attention`}>
                          Needs attention
                        </span>
                      )}
                      {step.unresolved === true && <span className="error step-flag">Needs review</span>}
                      {(!step.enabled || section.enabled === false) && (
                        <span className="muted step-flag">Disabled</span>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          ))}
        </div>
      )}

      <div className="actions">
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
            {`Deleting ${pendingDelete} would break ${workspace.dependents(pendingDelete).length} linked step(s): ${workspace
              .dependents(pendingDelete)
              .map((step) => step.id)
              .join(", ")}.`}
          </p>
          <div className="actions">
            <button
              type="button"
              onClick={() => {
                workspace.remove(pendingDelete);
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
          <button
            type="button"
            className="secondary"
            onClick={() => {
              const breaking = workspace.dependents(workspace.selected!.id);
              if (breaking.length > 0) {
                setPendingDelete(workspace.selected!.id);
                return;
              }
              workspace.remove(workspace.selected!.id);
            }}
          >
            Delete step
          </button>
          <select
            aria-label="Move to section"
            value=""
            onChange={(event) => {
              if (event.target.value === "") return;
              workspace.moveToSection(workspace.selected!.id, event.target.value);
            }}
          >
            <option value="">Move to section…</option>
            {workspace.draft.sections.map((section) => (
              <option key={section.id} value={section.id}>
                {section.name}
              </option>
            ))}
          </select>
          <button
            id="record-over"
            type="button"
            className="secondary"
            disabled={!canRecordOver}
            onClick={() => onRecordOver(workspace.selected!.id)}
          >
            Record over this step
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
