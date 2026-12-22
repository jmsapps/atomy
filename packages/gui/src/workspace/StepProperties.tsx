import { generatedInstructionText, instructionFor, isInstructionStale } from "@atomy/core";
import type { ReactNode } from "react";
import type { Workspace } from "./useWorkspace.js";

/**
 * PROJ-02 / PROJ-04: the numbered step itself — the wording an analyst writes, the
 * expected result a reviewer reads and the captions on its evidence. What the step
 * actually runs is edited one operation at a time, in Properties.
 */
export function StepProperties({ workspace }: { workspace: Workspace }): ReactNode {
  const step = workspace.selectedStep;
  if (step === undefined) return null;

  const shots = step.operations.filter((operation) => operation.kind === "screenshot");
  const generated = generatedInstructionText(step.operations);

  return (
    <section className="panel" id="step-properties" aria-labelledby="step-properties-heading">
      <div className="panel-head">
        <h2 id="step-properties-heading">{`Step ${step.number}`}</h2>
        <span className="muted" id="selected-instruction-id">
          {step.instruction.id}
        </span>
      </div>

      <div className="field">
        <label htmlFor="step-instruction-text">Step instruction</label>
        <input
          id="step-instruction-text"
          type="text"
          autoComplete="off"
          value={step.instruction.text ?? ""}
          placeholder={generated}
          onChange={(event) =>
            workspace.updateInstruction(step.instruction.id, { text: event.target.value })
          }
        />
      </div>
      <p className="muted" id="step-generated-instruction">
        {`Generated: ${generated}`}
      </p>
      {isInstructionStale(step.instruction, step.operations) && (
        <p className="error" role="alert" id="stale-instruction">
          This wording was written for a different version of this step. Review it against
          what the step now runs.
        </p>
      )}

      <div className="field">
        <label htmlFor="step-expected-result">Step expected result</label>
        <input
          id="step-expected-result"
          type="text"
          autoComplete="off"
          value={step.instruction.expectedResult ?? ""}
          onChange={(event) =>
            workspace.updateInstruction(step.instruction.id, {
              expectedResult: event.target.value,
            })
          }
        />
      </div>
      <p className="muted" id="step-prose-note">
        Wording is for the person reading this case. Changing it never changes what runs.
      </p>

      <h3>What this step runs</h3>
      <ol id="step-operations">
        {step.operations.map((operation, index) => (
          <li key={operation.id}>
            {`${step.number}.${index + 1} ${instructionFor(operation)}`}
            {operation.kind === "block" && (
              <span className="muted" id={`step-block-${operation.id}`}>
                {" "}
                — these operations belong to the block and are read-only here.
              </span>
            )}
          </li>
        ))}
      </ol>

      {shots.length > 0 && (
        <>
          <h3>Evidence</h3>
          {shots.map((shot) => (
            <div className="field" key={shot.id}>
              <label htmlFor={`step-evidence-${shot.id}`}>{`Evidence caption for ${shot.id}`}</label>
              <input
                id={`step-evidence-${shot.id}`}
                type="text"
                autoComplete="off"
                value={shot.caption ?? ""}
                onChange={(event) => workspace.update(shot.id, { caption: event.target.value })}
              />
            </div>
          ))}
        </>
      )}
    </section>
  );
}
