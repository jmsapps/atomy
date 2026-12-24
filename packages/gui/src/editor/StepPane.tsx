import {
  generatedInstruction,
  isInstructionStale,
  isOverrideStale,
  type CredentialEntry,
  type NumberedStep,
  type Step,
} from "@atomy/core";
import type { ReactNode } from "react";
import type { Workspace } from "../workspace/useWorkspace.js";
import { FramingReview } from "./FramingReview.js";
import { OperationFields } from "./OperationFields.js";
import { WordingField } from "./WordingField.js";
import { stepLabel } from "./labels.js";

export function StepPane({ workspace, step, operation, values, token, canRecapture, blockDetails, onRecapture }: {
  workspace: Workspace;
  step: NumberedStep;
  operation: Step | undefined;
  values: readonly CredentialEntry[];
  token: string;
  canRecapture: boolean;
  blockDetails: ReactNode;
  onRecapture(checkpoint: unknown): Promise<boolean>;
}): ReactNode {
  const { steps } = workspace;
  const alone = step.operations.length === 1;
  const edited = alone ? step.operations[0] : operation;
  const wholeStep = alone || operation === undefined;
  const label = edited === undefined ? `Step ${step.number}` : stepLabel(steps, edited.id);
  const shots = wholeStep
    ? step.operations.filter((entry) => entry.kind === "screenshot")
    : operation.kind === "screenshot"
      ? [operation]
      : [];
  const errors = edited === undefined ? [] : (workspace.errors.get(edited.id) ?? []);

  return (
    <section className="sheet pad stack" id="properties" aria-labelledby="properties-heading">
      <div className="split">
        <h2 id="properties-heading">Properties</h2>
        <span className="badge" id="selected-step-id" data-step-id={edited?.id ?? step.instruction.id}>{label}</span>
      </div>
      <WordingField
        key={`${step.instruction.id} ${edited?.id ?? ""}`}
        id={edited?.id ?? step.instruction.id}
        value={
          (wholeStep ? (step.instruction.text ?? "") : "") ||
          (edited === undefined || (wholeStep && edited.kind === "block") ? "" : (edited.description ?? ""))
        }
        suggested={(edited === undefined ? step.operations : [edited]).map(generatedInstruction).join(" ")}
        stale={
          (wholeStep && isInstructionStale(step.instruction, step.operations)) ||
          (edited !== undefined && isOverrideStale(edited))
        }
        error={errors.find((error) => error.field === "description")?.message}
        onChange={(text) => workspace.setWording(step.instruction.id, edited?.id ?? null, text)}
      />
      {wholeStep && (
        <label>
          Expected result
          <textarea
            id="step-expected-result"
            rows={2}
            value={step.instruction.expectedResult ?? ""}
            onChange={(event) =>
              workspace.updateInstruction(step.instruction.id, { expectedResult: event.target.value })
            }
          />
        </label>
      )}
      {shots.map((shot) => (
        <label key={shot.id}>
          Evidence caption
          <input
            type="text"
            data-evidence={shot.id}
            value={shot.caption ?? ""}
            onChange={(event) => workspace.update(shot.id, { caption: event.target.value })}
          />
        </label>
      ))}
      {edited !== undefined && edited.kind !== "block" && edited.kind !== "manual" && (
        <>
          <hr />
          <OperationFields
            key={edited.id}
            step={edited}
            steps={steps}
            errors={errors}
            values={values}
            onChange={(changes) => workspace.update(edited.id, changes)}
          />
        </>
      )}
      {edited?.checkpoint !== undefined && (
        <FramingReview
          checkpoint={edited.checkpoint}
          token={token}
          canRecapture={canRecapture}
          onChange={(checkpoint) => workspace.update(edited.id, { checkpoint })}
          onRecapture={() => onRecapture(edited.checkpoint)}
        />
      )}
      {edited?.kind === "block" && blockDetails}
    </section>
  );
}
