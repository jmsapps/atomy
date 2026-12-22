import type { FieldCandidateMessage, RecorderStep } from "@atomy/core";
import { useState, type ReactNode } from "react";

export interface RecordingPanelProps {
  readonly mode: "idle" | "recording" | "paused" | "stopped";
  readonly kind: "case" | "block";
  readonly kindLocked: boolean;
  onSetKind(kind: "case" | "block"): void;
  readonly steps: readonly RecorderStep[];
  readonly gapFlagged: boolean;
  readonly pauseReason: string | null;
  /** MVP-26: the insertion that stopped, with the action and page that explain it. */
  readonly insertion: {
    readonly blockName: string;
    readonly operationNumber: number;
    readonly instruction: string;
    readonly reason: string;
    readonly url: string;
  } | null;
  readonly credentialsSet: boolean;
  readonly candidates: readonly FieldCandidateMessage[];
  readonly targetOrigin: string | null;
  readonly busy: boolean;
  readonly replacing?: boolean;
  onSetCredentials(username: string, password: string): void;
  onClearCredentials(): void;
  onDiscoverFields(): void;
  onFill(mappings: readonly { selector: string; credential: "qa.username" | "qa.password" }[]): void;
  onApplyEdits(
    edits: readonly { selector: string; kind: string; value?: string; checked?: boolean }[],
  ): void;
  onInsert(): void;
  onDiscard(): void;
}

function pathOf(url: string): string {
  try {
    return new URL(url).pathname;
  } catch {
    return url;
  }
}

export function RecordingPanel(props: RecordingPanelProps): ReactNode {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [confirmed, setConfirmed] = useState<Record<string, boolean>>({});
  // FORM-04: a typed value stays here, unconfirmed, until it is explicitly applied.
  const [edits, setEdits] = useState<Record<string, { value?: string; checked?: boolean }>>({});

  const fillable = props.candidates.filter((candidate) => candidate.proposed !== null);
  const selected = fillable
    .filter((candidate) => confirmed[candidate.selector] === true)
    .map((candidate) => ({ selector: candidate.selector, credential: candidate.proposed! }));

  // FORM-02: an editable control can take a typed test value even when a session
  // binding is also on offer for it.
  const ordinary = props.candidates.filter((candidate) => candidate.editable);
  const pendingEdits = ordinary
    .filter((candidate) => edits[candidate.selector] !== undefined)
    .map((candidate) => ({ selector: candidate.selector, kind: candidate.kind, ...edits[candidate.selector]! }));

  const setEdit = (selector: string, change: { value?: string; checked?: boolean }): void =>
    setEdits((current) => ({ ...current, [selector]: { ...current[selector], ...change } }));

  return (
    <>
      <section className="panel" aria-labelledby="credentials-heading">
        <div className="panel-head">
          <h2 id="credentials-heading">Session credentials</h2>
          <span className="muted" id="credentials-state">
            {props.credentialsSet ? "Set for this session" : "Not set"}
          </span>
        </div>
        <p className="muted">
          These sign in to the target application. Atomy needs no account of its own. They
          are held in memory for this builder session and never saved.
        </p>
        <div className="field">
          <label htmlFor="session-username">Username / Email</label>
          <input
            id="session-username"
            type="text"
            autoComplete="off"
            value={username}
            onChange={(event) => setUsername(event.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor="session-password">Password</label>
          <input
            id="session-password"
            type="password"
            autoComplete="off"
            data-lpignore="true"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
          />
        </div>
        <div className="actions">
          <button type="button" onClick={() => props.onSetCredentials(username, password)}>
            Use these credentials
          </button>
          <button
            type="button"
            className="secondary"
            onClick={() => {
              setUsername("");
              setPassword("");
              setConfirmed({});
              props.onClearCredentials();
            }}
          >
            Clear credentials
          </button>
        </div>
      </section>

      <section className="panel" aria-labelledby="fields-heading">
        <div className="panel-head">
          <h2 id="fields-heading">Form fields</h2>
          <span className="muted" id="fields-origin">
            {props.targetOrigin ?? "No target to inspect"}
          </span>
        </div>
        <div className="actions">
          <button type="button" className="secondary" disabled={props.busy} onClick={props.onDiscoverFields}>
            Find form fields
          </button>
        </div>

        {props.candidates.length === 0 ? (
          <p className="muted" id="fields-empty">
            Focus or pick a control in the target, then find its form fields.
          </p>
        ) : (
          <table className="grid">
            <caption className="muted">Controls grouped by their form owner</caption>
            <thead>
              <tr>
                <th scope="col">Confirm</th>
                <th scope="col">Label</th>
                <th scope="col">Type</th>
                <th scope="col">Proposed binding</th>
                <th scope="col">State</th>
              </tr>
            </thead>
            <tbody>
              {props.candidates.map((candidate) => (
                <tr key={candidate.selector}>
                  <td>
                    <input
                      type="checkbox"
                      aria-label={`Confirm ${candidate.label || candidate.selector}`}
                      disabled={candidate.proposed === null}
                      checked={confirmed[candidate.selector] === true}
                      onChange={(event) =>
                        setConfirmed((current) => ({
                          ...current,
                          [candidate.selector]: event.target.checked,
                        }))
                      }
                    />
                  </td>
                  <td>{candidate.label || candidate.selector}</td>
                  <td>{candidate.inputType}</td>
                  <td>{candidate.proposed ?? "—"}</td>
                  <td className="muted">
                    {[
                      candidate.disabled ? "disabled" : "",
                      candidate.readOnly ? "read-only" : "",
                      candidate.hidden ? "hidden" : "",
                    ]
                      .filter((part) => part !== "")
                      .join(", ") || "editable"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}

        <div className="actions">
          <button
            id="fill-selected"
            type="button"
            disabled={props.busy || selected.length === 0 || !props.credentialsSet}
            onClick={() => props.onFill(selected)}
          >
            Fill selected fields
          </button>
        </div>
        <p className="muted">
          Filling never submits. Click the target's own submit control to record the
          submission.
        </p>
      </section>

      <section className="panel" aria-labelledby="ordinary-heading">
        <div className="panel-head">
          <h2 id="ordinary-heading">Ordinary fields</h2>
          <span className="muted" id="pending-edits">
            {pendingEdits.length === 0
              ? "no unsaved edits"
              : `${pendingEdits.length} unsaved ${pendingEdits.length === 1 ? "edit" : "edits"}`}
          </span>
        </div>

        {ordinary.length === 0 ? (
          <p className="muted" id="ordinary-empty">
            No editable ordinary controls were found on this page.
          </p>
        ) : (
          <table className="grid" aria-label="Ordinary controls">
            <caption className="muted">
              Edits are held here until applied. Applying rechecks the live control.
            </caption>
            <thead>
              <tr>
                <th scope="col">Label</th>
                <th scope="col">Form</th>
                <th scope="col">Value</th>
              </tr>
            </thead>
            <tbody>
              {ordinary.map((candidate) => (
                <tr key={candidate.selector}>
                  <td>{candidate.label || candidate.selector}</td>
                  <td className="muted">{candidate.formName === "" ? "ungrouped" : candidate.formName}</td>
                  <td>
                    {candidate.kind === "select" ? (
                      <select
                        aria-label={`Value for ${candidate.label || candidate.selector}`}
                        value={edits[candidate.selector]?.value ?? ""}
                        onChange={(event) => setEdit(candidate.selector, { value: event.target.value })}
                      >
                        <option value="">Leave unchanged</option>
                        {candidate.options.map((option) => (
                          <option key={option} value={option}>
                            {option}
                          </option>
                        ))}
                      </select>
                    ) : candidate.kind === "checkbox" || candidate.kind === "radio" ? (
                      <input
                        type="checkbox"
                        aria-label={`Value for ${candidate.label || candidate.selector}`}
                        checked={edits[candidate.selector]?.checked ?? candidate.checked}
                        onChange={(event) => setEdit(candidate.selector, { checked: event.target.checked })}
                      />
                    ) : (
                      <input
                        type="text"
                        aria-label={`Value for ${candidate.label || candidate.selector}`}
                        value={edits[candidate.selector]?.value ?? ""}
                        onChange={(event) => setEdit(candidate.selector, { value: event.target.value })}
                      />
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}

        <div className="actions">
          <button
            id="apply-edits"
            type="button"
            disabled={props.busy || pendingEdits.length === 0}
            onClick={() => {
              props.onApplyEdits(pendingEdits);
              setEdits({});
            }}
          >
            Save as test data
          </button>
          <button
            id="discard-edits"
            type="button"
            className="secondary"
            disabled={props.busy || pendingEdits.length === 0}
            onClick={() => setEdits({})}
          >
            Discard edits
          </button>
        </div>
      </section>

      <section className="panel" aria-labelledby="recorded-heading">
        <div className="panel-head">
          <h2 id="recorded-heading">Recorded steps</h2>
          <span className="muted" id="recorded-count">
            {props.steps.length === 1 ? "1 step" : `${props.steps.length} steps`}
          </span>
        </div>

        {props.gapFlagged && (
          <p className="error" role="alert" id="gap-flag">
            Interaction happened while capture was paused. Those actions were not
            recorded. Resume before continuing.
          </p>
        )}
        {props.insertion !== null && (
          <div className="panel-notice" role="alert" id="insertion-stopped">
            <p id="insertion-summary">
              {`${props.insertion.blockName} stopped at action ${props.insertion.operationNumber} · ${props.insertion.instruction}`}
            </p>
            <p id="insertion-reason" className="muted">
              {`${props.insertion.reason} The browser is on ${pathOf(props.insertion.url)}.`}
            </p>
            <p className="muted">
              Nothing was added to this recording. Put the page right yourself, then
              resume when you are ready.
            </p>
          </div>
        )}
        {props.pauseReason !== null && props.insertion === null && (
          <p className="muted" id="pause-reason">
            {props.pauseReason}
          </p>
        )}

        <div className="field">
          <label htmlFor="recording-kind">Recording kind</label>
          <select
            id="recording-kind"
            value={props.kind}
            disabled={props.kindLocked}
            onChange={(event) => props.onSetKind(event.target.value as "case" | "block")}
          >
            <option value="case">Case</option>
            <option value="block">Block</option>
          </select>
        </div>
        {props.kindLocked && (
          <p className="muted" id="kind-locked">
            Save or discard this recording to change what it becomes.
          </p>
        )}

        {props.steps.length === 0 ? (
          <p className="muted" id="recorded-empty">
            Nothing recorded yet.
          </p>
        ) : (
          <ol className="recorded-list">
            {props.steps.map((step, index) => (
              <li key={`${step.action ?? step.kind}-${index}`}>
                <span className="step-kind">{step.action ?? step.kind}</span>{" "}
                {step.targetName ?? step.targetLabel ?? ""} {step.value ?? ""}
              </li>
            ))}
          </ol>
        )}

        {!props.replacing && props.mode === "stopped" && props.steps.length > 0 && (
          <div className="actions">
            <button id="insert-recorded" type="button" onClick={props.onInsert}>
              Insert recorded steps
            </button>
            <button id="discard-recorded" type="button" className="secondary" onClick={props.onDiscard}>
              Discard
            </button>
          </div>
        )}
      </section>
    </>
  );
}
