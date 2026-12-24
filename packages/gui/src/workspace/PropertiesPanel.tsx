import {
  ASSERT_PROPERTIES,
  unlockedInputs,
  followsLatest,
  generatedInstruction,
  isOverrideStale,
  isPageProperty,
  needsExpected,
  operatorsFor,
  type AssertProperty,
  type BlockSummary,
  type BlockUsageEntry,
  type OccurrenceExpandedEvent,
  type Step,
} from "@atomy/core";
import type { ReactNode } from "react";
import type { BlockChildSelection } from "./StepList.js";
import type { Workspace } from "./useWorkspace.js";

/** PROJ-05: how many cases share this block, counted from its recorded usage. */
function usageOf(
  summary: BlockSummary | undefined,
  usage: Readonly<Record<string, readonly BlockUsageEntry[]>>,
): number {
  if (summary === undefined) return 0;
  const entries = usage[summary.uuid];
  return entries === undefined ? summary.usedBy : entries.length;
}

function usageText(count: number): string {
  return `Used by ${count} ${count === 1 ? "case" : "cases"}`;
}

/** PROJ-05: which revision this use resolves, in the analyst's words. */
function policyText(step: Step): string {
  const binding = step.blockRef;
  if (binding === undefined) return "";
  return followsLatest(binding)
    ? "This case follows the latest version."
    : "This case is pinned to this version.";
}

/**
 * BLK-02: a reference expands read-only. Its inputs are the only thing a case edits,
 * and the pinned revision is shown so a reader knows exactly what will run.
 */
function BlockReference({
  step,
  blocks,
  usage,
  expansion,
  onBind,
  onVersion,
  onDetach,
  onEditShared,
  onOpenSource,
  onSwap,
}: {
  step: Step;
  blocks: readonly BlockSummary[];
  usage: Readonly<Record<string, readonly BlockUsageEntry[]>>;
  expansion: OccurrenceExpandedEvent | undefined;
  onBind: (bindings: Record<string, string>) => void;
  onVersion: (version: string) => void;
  onEditShared?: (blockUuid: string) => void;
  onDetach?: (occurrenceId: string) => void;
  onOpenSource?: (blockUuid: string) => void;
  onSwap?: (occurrenceId: string, blockUuid: string) => void;
}): ReactNode {
  const summary = blocks.find((entry) => entry.uuid === step.blockRef?.uuid);
  const bindings = { ...(step.bindings ?? {}) };
  const pinned = step.blockRef?.revisionId ?? "";
  const upToDate = summary === undefined || summary.activeRevisionId === pinned;

  return (
    <section className="panel" id="properties" aria-labelledby="properties-heading">
      <div className="panel-head">
        <h2 id="properties-heading">Properties</h2>
        <span className="muted" id="selected-step-id">
          {step.id}
        </span>
      </div>

      <p id="block-reference">
        {`This step runs the block “${step.blockRef?.name ?? step.blockRef?.id ?? "shared steps"}”.`}
      </p>
      <p className="muted" id="block-pin">
        {step.blockRef !== undefined && followsLatest(step.blockRef)
          ? "Runs the latest published revision"
          : `Pinned to revision ${pinned}${upToDate ? "" : " — a newer revision of this block exists"}`}
      </p>
      <p className="muted" id="block-usage-count">
        {usageText(usageOf(summary, usage))}
      </p>
      <p className="muted" id="block-policy">
        {policyText(step)}
      </p>
      {summary !== undefined && step.blockRef !== undefined && (
        <div className="field">
          <label htmlFor="block-version">Block version</label>
          <select
            id="block-version"
            value={followsLatest(step.blockRef) ? "latest" : pinned}
            onChange={(event) => onVersion(event.target.value)}
          >
            <option value="latest">Follow latest</option>
            {summary.revisions.map((revision) => (
              <option key={revision.revisionId} value={revision.revisionId}>
                {`Pin version ${revision.number}`}
              </option>
            ))}
          </select>
        </div>
      )}

      {summary === undefined ? (
        <p className="muted" id="block-unavailable">
          Open Blocks to load this block before editing its inputs.
        </p>
      ) : (
        unlockedInputs(summary.inputs).map((input) => (
          <div className="field" key={input.name}>
            <label htmlFor={`bind-${input.name}`}>
              {`${input.label ?? input.name}${input.required ? " (required)" : ""}`}
            </label>
            {input.type === "choice" || input.type === "credential" ? (
              <select
                id={`bind-${input.name}`}
                value={bindings[input.name] ?? ""}
                onChange={(event) => onBind({ ...bindings, [input.name]: event.target.value })}
              >
                <option value="">Not bound</option>
                {(input.type === "credential"
                  ? [
                      { value: "{credential: qa.username}", label: "The session username" },
                      { value: "{credential: qa.password}", label: "The session password" },
                    ]
                  : (input.allowed ?? []).map((value) => ({ value, label: value }))
                ).map((choice) => (
                  <option key={choice.value} value={choice.value}>
                    {choice.label}
                  </option>
                ))}
              </select>
            ) : (
              <input
                id={`bind-${input.name}`}
                type={input.type === "number" ? "number" : "text"}
                value={bindings[input.name] ?? ""}
                onChange={(event) => onBind({ ...bindings, [input.name]: event.target.value })}
              />
            )}
          </div>
        ))
      )}

      <h3>Steps this block runs</h3>
      {expansion?.error != null && expansion.error !== "" ? (
        <p className="error" role="alert" id="block-expanded-error">
          {expansion.error}
        </p>
      ) : (
        <ol id="block-expanded">
          {(expansion?.steps ?? []).map((entry) => (
            <li key={entry.occurrence} style={{ marginLeft: `${(entry.depth - 1) * 1.25}rem` }}>
              {entry.instruction}
            </li>
          ))}
        </ol>
      )}
      <p className="muted" id="block-readonly">
        These steps belong to the block, in the order they will run. Detach this occurrence to
        edit them here.
      </p>

      {onSwap !== undefined && blocks.length > 1 && (
        <div className="field" id="block-swap">
          <label htmlFor="swap-block">Swap for another block</label>
          <select
            id="swap-block"
            value=""
            onChange={(event) => {
              if (event.target.value !== "") {
                onSwap(step.occurrenceId ?? step.id, event.target.value);
              }
            }}
          >
            <option value="">Keep this block</option>
            {blocks
              .filter((entry) => entry.uuid !== step.blockRef?.uuid)
              .map((entry) => (
                <option key={entry.uuid} value={entry.uuid}>
                  {entry.name}
                </option>
              ))}
          </select>
        </div>
      )}

      <div className="actions">
        <button
          id="detach-occurrence"
          type="button"
          onClick={() => onDetach?.(step.occurrenceId ?? step.id)}
        >
          Detach from block
        </button>
        <button
          id="edit-shared-block"
          type="button"
          className="secondary"
          disabled={summary === undefined}
          onClick={() => onEditShared?.(step.blockRef!.uuid)}
        >
          Edit shared block
        </button>
        <button
          id="open-source-block"
          type="button"
          className="secondary"
          disabled={step.blockRef === undefined}
          onClick={() => onOpenSource?.(step.blockRef!.uuid)}
        >
          Open the source block
        </button>
      </div>
    </section>
  );
}

/**
 * PROJ-05: one of a block's own steps, read inside the case that uses it. It names
 * the block it belongs to, how widely that block is shared and which revision this
 * use resolves. Nothing here is editable: changing it is a separate, explicit choice.
 */
function BlockChild({
  child,
  step,
  blocks,
  usage,
  onDetach,
  onEditShared,
}: {
  child: BlockChildSelection;
  step: Step;
  blocks: readonly BlockSummary[];
  usage: Readonly<Record<string, readonly BlockUsageEntry[]>>;
  onDetach?: (occurrenceId: string) => void;
  onEditShared?: (blockUuid: string) => void;
}): ReactNode {
  // A nested reference means the step belongs to the inner block, not the one the
  // case named, so the owner is read from the expansion rather than the reference.
  const owner = blocks.find((entry) => entry.uuid === child.blockUuid);
  const named = owner?.name ?? step.blockRef?.name ?? step.blockRef?.id ?? "shared steps";

  return (
    <section className="panel" id="properties" aria-labelledby="properties-heading">
      <div className="panel-head">
        <h2 id="properties-heading">Properties</h2>
        <span className="muted" id="selected-step-id">
          {child.number}
        </span>
      </div>

      <p id="block-child">{child.instruction}</p>
      <p className="muted" id="block-child-owner">
        {`Part of “${named}” · ${usageText(usageOf(owner, usage))}`}
      </p>
      <p className="muted" id="block-child-policy">
        {policyText(step)}
      </p>
      <p className="muted" id="block-child-readonly">
        This step belongs to the block. Detach this use to edit it here, or edit the
        shared block to change it for every case that follows it.
      </p>

      <div className="actions">
        <button
          id="edit-shared-block"
          type="button"
          disabled={owner === undefined}
          onClick={() => onEditShared?.(owner!.uuid)}
        >
          Edit shared block
        </button>
        <button
          id="detach-from-block"
          type="button"
          onClick={() => onDetach?.(child.occurrenceId)}
        >
          Detach from block
        </button>
      </div>
    </section>
  );
}

/** REC-02: the roles the recorder produces, offered to hand-authored targets too. */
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
  blocks = [],
  usage = {},
  child = null,
  expansion,
  onRecapture,
  onDetach,
  onEditShared,
  onOpenSource,
  onSwap,
}: {
  workspace: Workspace;
  previewUrls?: Record<string, string>;
  token?: string;
  blocks?: readonly BlockSummary[];
  /** PROJ-05: the recorded usage of each block, for the count a reference shows. */
  usage?: Readonly<Record<string, readonly BlockUsageEntry[]>>;
  /** PROJ-05: the block's own step the analyst selected, if any. */
  child?: BlockChildSelection | null;
  expansion?: OccurrenceExpandedEvent | undefined;
  onRecapture?: (checkpoint: unknown) => void;
  onDetach?: (occurrenceId: string) => void;
  onEditShared?: (blockUuid: string) => void;
  onOpenSource?: (blockUuid: string) => void;
  onSwap?: (occurrenceId: string, blockUuid: string) => void;
}): ReactNode {
  const step = workspace.selected;

  if (step === undefined) {
    return (
      <section className="panel" id="properties" aria-labelledby="properties-heading">
        <div className="panel-head">
          <h2 id="properties-heading">Properties</h2>
        </div>
        <p className="muted" id="properties-empty">
          {workspace.selectedStep === undefined
            ? "Select a step to edit it."
            : "Select an operation inside this step to edit what it runs."}
        </p>
      </section>
    );
  }

  const set = (changes: Partial<Omit<Step, "id">>): void => workspace.update(step.id, changes);
  const targetName = step.target?.name ?? step.target?.label ?? "";

  if (step.kind === "block" && child !== null) {
    return (
      <BlockChild
        child={child}
        step={step}
        blocks={blocks}
        usage={usage}
        {...(onDetach === undefined ? {} : { onDetach })}
        {...(onEditShared === undefined ? {} : { onEditShared })}
      />
    );
  }

  if (step.kind === "block") {
    return (
      <BlockReference
        step={step}
        blocks={blocks}
        usage={usage}
        expansion={expansion}
        onBind={(bindings) => set({ bindings })}
        onVersion={(version) => {
          const binding = step.blockRef;
          const summary = blocks.find((entry) => entry.uuid === binding?.uuid);
          if (binding === undefined || summary === undefined) return;
          set({
            blockRef:
              version === "latest"
                ? { ...binding, revisionId: summary.activeRevisionId, follow: "latest" }
                : { ...binding, revisionId: version, follow: "pinned" },
          });
        }}
        {...(onEditShared === undefined ? {} : { onEditShared })}
        {...(onDetach === undefined ? {} : { onDetach })}
        {...(onOpenSource === undefined ? {} : { onOpenSource })}
        {...(onSwap === undefined ? {} : { onSwap })}
      />
    );
  }

  return (
    <section className="panel" id="properties" aria-labelledby="properties-heading">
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
          <>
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
            {/* REC-02: a name alone is ambiguous when a page uses it twice — a
                heading and a button both called "Sign in". Recording captures the
                role; authoring by hand needs a way to say it. */}
            <div className="field">
              <label htmlFor="step-target-role">Target role</label>
              <select
                id="step-target-role"
                value={step.target?.role ?? ""}
                onChange={(event) => {
                  const role = event.target.value;
                  const rest = { ...(step.target ?? {}) };
                  delete (rest as { role?: string }).role;
                  set({ target: role === "" ? rest : { ...rest, role } });
                }}
              >
                <option value="">Any element with that name</option>
                {TARGET_ROLES.map((role) => (
                  <option key={role} value={role}>
                    {role}
                  </option>
                ))}
              </select>
            </div>
          </>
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

      {(step.kind === "action" || step.kind === "assert") && (
        <div className="field">
          <label htmlFor="step-pause-before">Pause before</label>
          <input
            id="step-pause-before"
            type="checkbox"
            checked={step.pauseBefore === true}
            onChange={(event) => set({ pauseBefore: event.target.checked })}
          />
          {/* MVP-32: a breakpoint for interactive diagnostic replay. It adds no step
              and no workbook text, and an ordinary run passes straight through it. */}
          <p className="muted" id="pause-before-note">
            Stops a diagnostic replay in front of this operation. Ordinary runs and suites
            are unaffected.
          </p>
        </div>
      )}

      {step.kind === "screenshot" && (
        <Field id="step-after" label="Linked to check" error={errorFor(workspace, step, "after")}>
          {(describedBy, invalid) => (
            <select
              id="step-after"
              value={step.after ?? ""}
              aria-invalid={invalid}
              aria-describedby={describedBy}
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
