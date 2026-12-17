import {
  ASSERT_PROPERTIES,
  generatedInstruction,
  isOverrideStale,
  isPageProperty,
  needsExpected,
  operatorsFor,
  type AssertProperty,
  type Step,
} from "@atomy/core";
import type { ReactNode } from "react";
import type { Workspace } from "./useWorkspace.js";

function errorFor(workspace: Workspace, step: Step, field: string): string | undefined {
  return workspace.errors.get(step.id)?.find((error) => error.field === field)?.message;
}

interface FieldProps {
  readonly id: string;
  readonly label: string;
  readonly error: string | undefined;
  readonly children: (describedBy: string | undefined, invalid: boolean) => ReactNode;
}

function Field({ id, label, error, children }: FieldProps): ReactNode {
  const errorId = `${id}-error`;
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {children(error === undefined ? undefined : errorId, error !== undefined)}
      {error !== undefined && (
        <p className="error field-error" id={errorId} role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

export function PropertiesPanel({
  workspace,
  previewUrls = {},
  token = "",
  onRecapture,
}: {
  workspace: Workspace;
  previewUrls?: Record<string, string>;
  token?: string;
  onRecapture?: (checkpoint: unknown) => void;
}): ReactNode {
  const step = workspace.selected;

  if (step === undefined) {
    return (
      <section className="panel" aria-labelledby="properties-heading">
        <div className="panel-head">
          <h2 id="properties-heading">Properties</h2>
        </div>
        <p className="muted" id="properties-empty">
          Select a step to edit it.
        </p>
      </section>
    );
  }

  const set = (changes: Partial<Omit<Step, "id">>): void => workspace.update(step.id, changes);
  const targetName = step.target?.name ?? step.target?.label ?? "";

  return (
    <section className="panel" aria-labelledby="properties-heading">
      <div className="panel-head">
        <h2 id="properties-heading">Properties</h2>
        <span className="muted" id="selected-step-id">
          {step.id}
        </span>
      </div>

      {step.kind === "action" && (
        <Field id="step-action" label="Action" error={undefined}>
          {() => (
            <select
              id="step-action"
              value={step.action ?? "click"}
              onChange={(event) => set({ action: event.target.value as NonNullable<Step["action"]> })}
            >
              <option value="goto">goto</option>
              <option value="fill">fill</option>
              <option value="click">click</option>
              <option value="select">select</option>
              <option value="check">check</option>
              <option value="uncheck">uncheck</option>
              <option value="press">press</option>
            </select>
          )}
        </Field>
      )}

      {step.kind === "assert" && (
        <Field id="step-property" label="Property" error={errorFor(workspace, step, "property")}>
          {() => (
            <select
              id="step-property"
              value={step.property ?? "visibility"}
              onChange={(event) => {
                const property = event.target.value as AssertProperty;
                // Moving to another property adopts an operator it supports.
                const operators = operatorsFor({ ...step, property });
                set({ property, operator: operators[0] as NonNullable<Step["operator"]> });
              }}
            >
              {ASSERT_PROPERTIES.map((property) => (
                <option key={property} value={property}>
                  {property}
                </option>
              ))}
            </select>
          )}
        </Field>
      )}

      {step.kind !== "manual" &&
        step.kind !== "screenshot" &&
        !(step.kind === "assert" && isPageProperty((step.property ?? "visibility") as AssertProperty)) && (
          <Field id="step-target" label="Target element" error={errorFor(workspace, step, "target")}>
            {(describedBy, invalid) => (
              <input
                id="step-target"
                type="text"
                value={targetName}
                aria-invalid={invalid}
                aria-describedby={describedBy}
                onChange={(event) => set({ target: { ...(step.target ?? {}), name: event.target.value } })}
              />
            )}
          </Field>
        )}

      {step.kind === "assert" && (
        <Field id="step-operator" label="Check" error={errorFor(workspace, step, "operator")}>
          {(describedBy, invalid) => (
            <select
              id="step-operator"
              value={step.operator ?? operatorsFor(step)[0] ?? ""}
              aria-invalid={invalid}
              aria-describedby={describedBy}
              onChange={(event) => set({ operator: event.target.value as NonNullable<Step["operator"]> })}
            >
              {operatorsFor(step).map((operator) => (
                <option key={operator} value={operator}>
                  {operator}
                </option>
              ))}
            </select>
          )}
        </Field>
      )}

      {(step.kind === "action" || (step.kind === "assert" && needsExpected(step.operator ?? ""))) && (
        <Field
          id="step-value"
          label={step.kind === "assert" ? "Expected value" : "Value"}
          error={errorFor(workspace, step, step.kind === "assert" ? "expected" : "value")}
        >
          {(describedBy, invalid) => (
            <input
              id="step-value"
              type="text"
              value={(step.kind === "assert" ? step.expected : step.value) ?? ""}
              aria-invalid={invalid}
              aria-describedby={describedBy}
              onChange={(event) =>
                set(step.kind === "assert" ? { expected: event.target.value } : { value: event.target.value })
              }
            />
          )}
        </Field>
      )}

      {step.kind === "screenshot" && step.checkpoint !== undefined && (
        <section aria-labelledby="landmarks-heading" id="landmark-review">
          <h3 id="landmarks-heading">Framing</h3>
          {previewUrls[step.checkpoint.id] !== undefined && (
            <img
              id="checkpoint-preview"
              alt={`Preview of ${step.checkpoint.caption}`}
              src={`${previewUrls[step.checkpoint.id]}?token=${encodeURIComponent(token)}`}
              style={{ maxWidth: "100%", border: "1px solid var(--line)", borderRadius: "6px" }}
            />
          )}
          <p className="muted" id="landmark-count">
            {`${step.checkpoint.landmarks.length} detected landmarks`}
          </p>
          <table className="grid" aria-label="Detected landmarks">
            <thead>
              <tr>
                <th scope="col">Landmark</th>
                <th scope="col">Required</th>
                <th scope="col">Removed</th>
              </tr>
            </thead>
            <tbody>
              {step.checkpoint.landmarks.map((landmark, index) => (
                <tr key={`${landmark.target.name ?? ""}-${index}`}>
                  <td>
                    {landmark.target.name}
                    {landmark.fixed ? " (fixed)" : ""}
                  </td>
                  <td>
                    <input
                      type="checkbox"
                      aria-label={`Require ${landmark.target.name}`}
                      checked={landmark.required}
                      onChange={(event) =>
                        set({
                          checkpoint: {
                            ...step.checkpoint!,
                            landmarks: step.checkpoint!.landmarks.map((entry, position) =>
                              position === index ? { ...entry, required: event.target.checked } : entry,
                            ),
                          },
                        })
                      }
                    />
                  </td>
                  <td>
                    <input
                      type="checkbox"
                      aria-label={`Remove ${landmark.target.name}`}
                      checked={landmark.removed}
                      onChange={(event) =>
                        set({
                          checkpoint: {
                            ...step.checkpoint!,
                            landmarks: step.checkpoint!.landmarks.map((entry, position) =>
                              position === index ? { ...entry, removed: event.target.checked } : entry,
                            ),
                          },
                        })
                      }
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="actions">
            <button
              id="recapture"
              type="button"
              className="secondary"
              onClick={() => onRecapture?.(step.checkpoint)}
            >
              Recapture
            </button>
          </div>
        </section>
      )}

      {step.kind === "screenshot" && (
        <Field id="step-after" label="Linked to check" error={undefined}>
          {() => (
            <select
              id="step-after"
              value={step.after ?? ""}
              onChange={(event) => set({ after: event.target.value })}
            >
              <option value="">Not linked</option>
              {workspace.draft.sections
                .flatMap((section) => section.steps)
                .filter((candidate) => candidate.kind === "assert")
                .map((candidate) => (
                  <option key={candidate.id} value={candidate.id}>
                    {candidate.id}
                  </option>
                ))}
            </select>
          )}
        </Field>
      )}

      {step.kind === "screenshot" && (
        <Field id="step-caption" label="Caption" error={undefined}>
          {() => (
            <input
              id="step-caption"
              type="text"
              value={step.caption ?? ""}
              onChange={(event) => set({ caption: event.target.value })}
            />
          )}
        </Field>
      )}

      {step.kind === "assert" && (step.property ?? "visibility") === "text" && (
        <>
          <Field id="step-case" label="Case sensitive" error={undefined}>
            {() => (
              <input
                id="step-case"
                type="checkbox"
                checked={step.caseSensitive ?? true}
                onChange={(event) => set({ caseSensitive: event.target.checked })}
              />
            )}
          </Field>
          <Field id="step-whitespace" label="Normalize whitespace" error={undefined}>
            {() => (
              <input
                id="step-whitespace"
                type="checkbox"
                checked={step.normalizeWhitespace ?? true}
                onChange={(event) => set({ normalizeWhitespace: event.target.checked })}
              />
            )}
          </Field>
        </>
      )}

      {step.ambiguous === true && (
        <div className="panel-notice" role="alert" id="ambiguous-target">
          <p>
            This target matched more than one element when it was recorded. Name the section
            that contains the one you mean.
          </p>
          <div className="field">
            <label htmlFor="step-scope">Containing section</label>
            <input
              id="step-scope"
              type="text"
              value={step.scope?.name ?? ""}
              onChange={(event) =>
                set({ scope: { role: "group", name: event.target.value }, ambiguous: event.target.value === "" })
              }
            />
          </div>
        </div>
      )}

      {step.unresolved === true && (
        <div className="panel-notice" role="alert" id="unresolved-value">
          <p>
            This value was captured by typing in the target. Confirm it as test data, bind a
            session credential, or discard it. The case cannot be saved or run until you do.
          </p>
          <div className="actions">
            <button id="confirm-value" type="button" onClick={() => set({ unresolved: false })}>
              Keep this value as test data
            </button>
            <button
              id="bind-username"
              type="button"
              className="secondary"
              onClick={() => set({ value: "{credential: qa.username}", unresolved: false })}
            >
              Use session username
            </button>
            <button
              id="bind-password"
              type="button"
              className="secondary"
              onClick={() => set({ value: "{credential: qa.password}", unresolved: false })}
            >
              Use session password
            </button>
            <button
              id="discard-value"
              type="button"
              className="secondary"
              onClick={() => set({ value: "", unresolved: false })}
            >
              Discard value
            </button>
          </div>
        </div>
      )}

      <Field id="step-description" label="Instruction" error={errorFor(workspace, step, "description")}>
        {(describedBy, invalid) => (
          <input
            id="step-description"
            type="text"
            value={step.description ?? ""}
            placeholder={generatedInstruction(step)}
            aria-invalid={invalid}
            aria-describedby={describedBy}
            onChange={(event) =>
              // EDIT-03: remember what the wording was written for.
              set({ description: event.target.value, descriptionBasis: generatedInstruction(step) })
            }
          />
        )}
      </Field>
      <p className="muted" id="generated-instruction">
        Generated: {generatedInstruction(step)}
      </p>

      {isOverrideStale(step) && (
        <p className="error" role="alert" id="stale-override">
          This wording was written for a different version of the step. Review it, or reset it to
          the generated wording.
        </p>
      )}

      <div className="actions">
        <button
          id="reset-wording"
          type="button"
          className="secondary"
          onClick={() => set({ description: "", descriptionBasis: "" })}
        >
          Reset wording
        </button>
        <button type="button" className="secondary" onClick={() => set({ enabled: !step.enabled })}>
          {step.enabled ? "Disable step" : "Enable step"}
        </button>
      </div>
    </section>
  );
}
