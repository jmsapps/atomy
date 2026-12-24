import {
  ASSERT_PROPERTIES,
  OPERATOR_LABELS,
  PROPERTY_LABELS,
  credentialReferenceId,
  isLegacyAlias,
  isPageProperty,
  needsExpected,
  operatorsFor,
  type AssertProperty,
  type CredentialEntry,
  type FieldError,
  type NumberedStep,
  type Step,
} from "@atomy/core";
import type { ReactNode } from "react";
import { ACTION_LABELS, VALUE_LABELS, stepLabel } from "./labels.js";

const TARGET_ROLES = [
  "button",
  "link",
  "textbox",
  "checkbox",
  "radio",
  "combobox",
  "option",
  "heading",
  "tab",
  "menuitem",
  "cell",
  "row",
  "listitem",
  "img",
  "alert",
  "status",
] as const;

const TARGETLESS: ReadonlySet<Step["action"]> = new Set(["goto", "press"]);

export interface OperationFieldsProps {
  readonly step: Step;
  readonly steps: readonly NumberedStep[];
  readonly errors: readonly FieldError[];
  readonly values: readonly CredentialEntry[];
  onChange(changes: Partial<Omit<Step, "id">>): void;
}

export function OperationFields(props: OperationFieldsProps): ReactNode {
  const { step } = props;
  if (step.kind === "action") return <ActionFields {...props} />;
  if (step.kind === "assert") return <CheckFields {...props} />;
  if (step.kind === "screenshot") return <EvidenceLink {...props} />;
  return null;
}

function Field({ label, field, errors, children }: {
  label: string;
  field: string;
  errors: readonly FieldError[];
  children: (invalid: { id: string; "aria-invalid": boolean; "aria-describedby": string | undefined }) => ReactNode;
}): ReactNode {
  const message = errors.find((error) => error.field === field)?.message;
  const id = `step-${field}`;
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {children({
        id,
        "aria-invalid": message !== undefined,
        "aria-describedby": message === undefined ? undefined : `${id}-error`,
      })}
      {message !== undefined && <span className="error" id={`${id}-error`}>{message}</span>}
    </div>
  );
}

function ActionFields(props: OperationFieldsProps): ReactNode {
  const { step, errors, onChange } = props;
  const action = step.action ?? "click";
  const valueLabel = VALUE_LABELS[action];
  return (
    <>
      <Field label="Action" field="action" errors={errors}>
        {(attributes) => (
          <select
            {...attributes}
            value={action}
            onChange={(event) => onChange({ action: event.target.value as NonNullable<Step["action"]> })}
          >
            {Object.entries(ACTION_LABELS)
              .filter(([name]) => name !== "scrollUntil" || action === "scrollUntil")
              .map(([name, label]) => <option key={name} value={name}>{label}</option>)}
          </select>
        )}
      </Field>
      {!TARGETLESS.has(action) && <TargetFields {...props} />}
      {valueLabel !== undefined && <ValueField {...props} label={valueLabel} />}
      <MoreOptions {...props} />
    </>
  );
}

function CheckFields(props: OperationFieldsProps): ReactNode {
  const { step, errors, onChange } = props;
  const property = (step.property ?? "visibility") as AssertProperty;
  const operators = operatorsFor(step);
  const known = step.operator !== undefined && operators.includes(step.operator);
  return (
    <>
      {!isPageProperty(property) && <TargetFields {...props} />}
      <div className="cols">
        <Field label="Check" field="property" errors={errors}>
          {(attributes) => (
            <select
              {...attributes}
              value={property}
              onChange={(event) => {
                const next = event.target.value as AssertProperty;
                const [operator] = operatorsFor({ ...step, property: next });
                onChange({ property: next, operator: operator as NonNullable<Step["operator"]> });
              }}
            >
              {ASSERT_PROPERTIES.map((name) => <option key={name} value={name}>{PROPERTY_LABELS[name]}</option>)}
            </select>
          )}
        </Field>
        <Field label="Must be" field="operator" errors={errors}>
          {(attributes) => (
            <select
              {...attributes}
              value={step.operator ?? ""}
              onChange={(event) => onChange({ operator: event.target.value as NonNullable<Step["operator"]> })}
            >
              {!known && (
                <option value={step.operator ?? ""} disabled>
                  {step.operator === undefined ? "Choose…" : (OPERATOR_LABELS[step.operator] ?? step.operator)}
                </option>
              )}
              {operators.map((name) => <option key={name} value={name}>{OPERATOR_LABELS[name] ?? name}</option>)}
            </select>
          )}
        </Field>
      </div>
      {needsExpected(step.operator ?? "") && (
        <Field label={property === "options" ? "Expected options, one per line" : "Expected value"} field="expected" errors={errors}>
          {(attributes) =>
            property === "options" ? (
              <textarea
                {...attributes}
                rows={4}
                value={step.expected ?? ""}
                onChange={(event) => onChange({ expected: event.target.value })}
              />
            ) : (
              <input
                {...attributes}
                type="text"
                value={step.expected ?? ""}
                onChange={(event) => onChange({ expected: event.target.value })}
              />
            )
          }
        </Field>
      )}
      {property === "options" && (
        <label className="check">
          <input
            type="checkbox"
            checked={step.requireOrder === true}
            onChange={(event) => onChange({ requireOrder: event.target.checked })}
          />
          Require this order
        </label>
      )}
      <MoreOptions {...props} />
    </>
  );
}

function TargetFields({ step, errors, onChange }: OperationFieldsProps): ReactNode {
  return (
    <>
      <Field label="Element" field="target" errors={errors}>
        {(attributes) => (
          <input
            {...attributes}
            type="text"
            value={step.target?.name ?? step.target?.label ?? ""}
            onChange={(event) => onChange({ target: { ...step.target, name: event.target.value } })}
          />
        )}
      </Field>
      {step.ambiguous === true && (
        <div className="notice warn" id="ambiguous-target">
          <Field label="Inside which section?" field="scope" errors={errors}>
            {(attributes) => (
              <input
                {...attributes}
                type="text"
                value={step.scope?.name ?? ""}
                onChange={(event) => onChange({ scope: { role: "group", name: event.target.value } })}
              />
            )}
          </Field>
        </div>
      )}
    </>
  );
}

function ValueField({ step, errors, values, label, onChange }: OperationFieldsProps & { label: string }): ReactNode {
  const reference = credentialReferenceId(step.value);
  const saved = values.filter(
    (entry, at) => entry.stored && values.findIndex((other) => other.referenceId === entry.referenceId) === at,
  );

  if (reference !== null) {
    const entry = values.find((candidate) => candidate.referenceId === reference);
    return (
      <div className="field">
        <span className="field-label">{label}</span>
        <div className="split locked-value">
          <span>
            Saved value{entry === undefined ? (isLegacyAlias(reference) ? ` · ${reference.endsWith("password") ? "Password" : "Username"}` : "") : ` · ${entry.localName}`}
          </span>
          <button type="button" className="link" onClick={() => onChange({ value: "", unresolved: false })}>
            Type a value instead
          </button>
        </div>
      </div>
    );
  }

  return (
    <>
      <Field label={label} field="value" errors={errors}>
        {(attributes) => (
          <input
            {...attributes}
            type="text"
            value={step.value ?? ""}
            onChange={(event) => onChange({ value: event.target.value })}
          />
        )}
      </Field>
      {step.unresolved === true && (
        <div className="notice warn stack" role="status" id="unresolved-value">
          <strong>You typed this while recording. Should it be saved with the case?</strong>
          <div className="flex">
            <button type="button" onClick={() => onChange({ unresolved: false })}>Save as test data</button>
            <button type="button" className="ghost" onClick={() => onChange({ value: "", unresolved: false })}>
              Discard value
            </button>
          </div>
        </div>
      )}
      {step.action === "fill" && saved.length > 0 && (
        <label>
          Or use a saved value
          <select
            value=""
            onChange={(event) => onChange({ value: `{credential: ${event.target.value}}`, unresolved: false })}
          >
            <option value="">Choose…</option>
            {saved.map((entry) => (
              <option key={entry.referenceId} value={entry.referenceId}>{entry.localName} · {entry.site}</option>
            ))}
          </select>
        </label>
      )}
    </>
  );
}

function EvidenceLink({ step, steps, errors, onChange }: OperationFieldsProps): ReactNode {
  const checks = steps.flatMap((entry) => entry.operations).filter((operation) => operation.kind === "assert");
  const missing = step.after !== undefined && step.after !== "" && !checks.some((check) => check.id === step.after);
  return (
    <Field label="Shows the result of" field="after" errors={errors}>
      {(attributes) => (
        <select {...attributes} value={step.after ?? ""} onChange={(event) => onChange({ after: event.target.value })}>
          <option value="">No check in particular</option>
          {missing && <option value={step.after} disabled>A check that was removed</option>}
          {checks.map((check) => <option key={check.id} value={check.id}>{stepLabel(steps, check.id)}</option>)}
        </select>
      )}
    </Field>
  );
}

function MoreOptions({ step, onChange }: OperationFieldsProps): ReactNode {
  const hasTarget = !(step.kind === "action" && TARGETLESS.has(step.action)) &&
    !(step.kind === "assert" && isPageProperty((step.property ?? "visibility") as AssertProperty));
  return (
    <details className="more">
      <summary>More options</summary>
      <div className="stack">
        {hasTarget && (
          <label>
            Element type
            <select
              id="step-target-role"
              value={step.target?.role ?? ""}
              onChange={(event) => {
                const { role: _role, ...target } = step.target ?? {};
                onChange({ target: event.target.value === "" ? target : { ...target, role: event.target.value } });
              }}
            >
              <option value="">Any element with that name</option>
              {TARGET_ROLES.map((role) => <option key={role} value={role}>{role}</option>)}
            </select>
          </label>
        )}
        {step.kind === "assert" && (step.property ?? "visibility") === "text" && (
          <>
            <label className="check">
              <input
                type="checkbox"
                checked={step.caseSensitive ?? true}
                onChange={(event) => onChange({ caseSensitive: event.target.checked })}
              />
              Match upper and lower case
            </label>
            <label className="check">
              <input
                type="checkbox"
                checked={step.normalizeWhitespace ?? true}
                onChange={(event) => onChange({ normalizeWhitespace: event.target.checked })}
              />
              Ignore extra spaces
            </label>
          </>
        )}
        <label className="check">
          <input
            type="checkbox"
            checked={step.pauseBefore === true}
            onChange={(event) => onChange({ pauseBefore: event.target.checked })}
          />
          Pause here when I use Run to here
        </label>
      </div>
    </details>
  );
}
