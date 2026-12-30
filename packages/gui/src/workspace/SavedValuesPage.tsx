import type { CommandBody, CredentialEntry, SavedValueEntry } from "@atomy/core";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { isHidden, ROLE_LABELS } from "../credential-roles.js";

const REVEALED_MS = 30_000;

type Screen =
  | { readonly id: "list"; readonly notice?: string }
  | { readonly id: "locked"; readonly valueId: string; readonly refusal?: string }
  | { readonly id: "manage"; readonly valueId: string; readonly authenticated: boolean }
  | { readonly id: "remove"; readonly valueId: string };

interface SavedValue extends SavedValueEntry {
  readonly sites: readonly string[];
}

export interface SavedValuesPageProps {
  readonly projectName: string;
  readonly environmentName: string | null;
  readonly entries: readonly CredentialEntry[];
  readonly values: readonly SavedValueEntry[];
  readonly ready: boolean;
  readonly authenticates: boolean;
  readonly notice: ReactNode;
  readonly revealed: { readonly valueId: string; readonly value: string } | null;
  onHide(): void;
  send(body: CommandBody): Promise<{ ok: boolean; error?: string } | undefined>;
}

function hostOf(site: string): string {
  return site.replace(/^https?:\/\//, "");
}

function withSites(values: readonly SavedValueEntry[], entries: readonly CredentialEntry[]): readonly SavedValue[] {
  return values.map((value) => ({
    ...value,
    sites: [...new Set(entries.filter(({ valueId }) => valueId === value.valueId).map(({ site }) => hostOf(site)))],
  }));
}

function whereUsed({ usedIn, sites }: SavedValue): string {
  return [...sites, usedIn.length === 0 ? "Not connected" : `Used in ${usedIn.join(", ")}`].join(" · ");
}

export function SavedValuesPage(props: SavedValuesPageProps): ReactNode {
  const { entries, send, onHide } = props;
  const [screen, setScreen] = useState<Screen>({ id: "list" });
  const [waiting, setWaiting] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const opened = useRef(false);
  const values = withSites(props.values, entries);
  const value = screen.id === "list" ? undefined : values.find((entry) => entry.valueId === screen.valueId);
  const shown = value === undefined ? "list" : screen.id;

  useEffect(() => {
    if (opened.current) heading.current?.focus();
    opened.current = true;
  }, [shown]);

  useEffect(
    () => () => {
      onHide();
      void send({ type: "lock-credential" });
    },
    [onHide, send],
  );

  async function ask(body: CommandBody): Promise<string | null> {
    setWaiting(true);
    const result = await send(body);
    setWaiting(false);
    if (result === undefined) return "Atomy is disconnected. Reload this page, then try again.";
    return result.ok ? null : (result.error ?? "That didn’t work. Try again.");
  }

  function backToList(notice?: string): void {
    onHide();
    void send({ type: "lock-credential" });
    setScreen({ id: "list", ...(notice === undefined ? {} : { notice }) });
  }

  async function authenticate(target: SavedValue): Promise<void> {
    const refusal = await ask({ type: "authenticate-credential", valueId: target.valueId });
    setScreen(
      refusal === null
        ? { id: "manage", valueId: target.valueId, authenticated: true }
        : { id: "locked", valueId: target.valueId, refusal },
    );
  }

  if (value === undefined || screen.id === "list") {
    return (
      <section className="panel saved-values" aria-labelledby="saved-values-heading">
        <h2 id="saved-values-heading" ref={heading} tabIndex={-1}>
          Saved values
        </h2>
        <p className="muted">
          {props.projectName} · Encrypted on this computer. Cases and reports never include them.
        </p>
        {props.notice}
        {screen.id === "list" && screen.notice !== undefined && (
          <p className="saved-values-done" role="status">
            {screen.notice}
          </p>
        )}
        {values.length === 0 ? (
          <div className="saved-values-empty">
            <strong>No saved values yet</strong>
            {props.ready && (
              <p className="muted">
                While recording, Ctrl+click a sign-in field and choose Create saved value. Atomy
                fills it whenever the case runs.
              </p>
            )}
          </div>
        ) : (
          <ul className="saved-values-list" aria-label={`Saved values in ${props.projectName}`}>
            {values.map((entry) => (
              <li key={entry.valueId}>
                <strong>{entry.localName}</strong>
                <span className="muted">
                  {whereUsed(entry)} · {ROLE_LABELS[entry.role]}
                </span>
                {!entry.stored && <span className="saved-values-flag">Needs a value</span>}
                <button
                  type="button"
                  className="secondary"
                  aria-label={`Manage ${entry.localName}`}
                  onClick={() =>
                    setScreen(
                      entry.stored && props.authenticates
                        ? { id: "locked", valueId: entry.valueId }
                        : { id: "manage", valueId: entry.valueId, authenticated: false },
                    )
                  }
                >
                  Manage
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    );
  }

  if (screen.id === "locked") {
    return (
      <section className="panel saved-values" aria-labelledby="saved-values-heading">
        <h2 id="saved-values-heading" ref={heading} tabIndex={-1}>
          Saved values are locked
        </h2>
        <p>
          Authenticate to manage {value.localName} for {props.projectName}.
        </p>
        {props.notice}
        {screen.refusal !== undefined && props.ready && (
          <p className="saved-values-refused" role="alert">
            {screen.refusal}
          </p>
        )}
        <p className="muted">
          macOS asks for Touch ID or your Mac password. Its window names <code>osascript</code>, the
          macOS tool Atomy uses to ask.
        </p>
        <div className="actions spread">
          <button type="button" className="secondary" disabled={waiting} onClick={() => backToList()}>
            Cancel
          </button>
          <button type="button" disabled={waiting || !props.ready} onClick={() => void authenticate(value)}>
            {waiting ? "Waiting for macOS…" : screen.refusal === undefined ? "Authenticate" : "Try again"}
          </button>
        </div>
        <button
          type="button"
          className="text-button"
          disabled={waiting}
          onClick={() => setScreen({ id: "manage", valueId: value.valueId, authenticated: false })}
        >
          Rename or remove it without seeing the value
        </button>
      </section>
    );
  }

  if (screen.id === "remove") {
    return (
      <RemoveValue
        value={value}
        heading={heading}
        waiting={waiting}
        onCancel={() => setScreen({ id: "manage", valueId: value.valueId, authenticated: false })}
        onRemove={async () => {
          const problem = await ask({ type: "revoke-credential", valueId: value.valueId });
          if (problem === null) backToList(`${value.localName} was removed.`);
          return problem;
        }}
      />
    );
  }

  return (
    <ManageValue
      key={value.valueId}
      value={value}
      heading={heading}
      waiting={waiting}
      ready={props.ready}
      environmentName={props.environmentName}
      authenticates={props.authenticates}
      notice={props.notice}
      authenticated={screen.authenticated}
      revealed={props.revealed?.valueId === value.valueId ? props.revealed.value : null}
      onHide={onHide}
      ask={ask}
      onAuthenticate={() => setScreen({ id: "locked", valueId: value.valueId })}
      onExpired={(refusal) => setScreen({ id: "locked", valueId: value.valueId, refusal })}
      onRemove={() => {
        onHide();
        setScreen({ id: "remove", valueId: value.valueId });
      }}
      onDone={() => backToList()}
    />
  );
}

type Heading = React.RefObject<HTMLHeadingElement>;

function RemoveValue({ value, heading, waiting, onCancel, onRemove }: {
  value: SavedValue;
  heading: Heading;
  waiting: boolean;
  onCancel(): void;
  onRemove(): Promise<string | null>;
}): ReactNode {
  const [problem, setProblem] = useState<string | null>(null);
  return (
    <section className="panel saved-values" aria-labelledby="saved-values-heading">
      <h2 id="saved-values-heading" ref={heading} tabIndex={-1}>
        Remove {value.localName}?
      </h2>
      <p>
        {value.usedIn.length > 1 && `${value.usedIn.join(", ")} all use it. `}
        Anything filling it now stops, and a browser it was filled into closes. Your steps stay, and
        ask for a value the next time they run.
      </p>
      {problem !== null && <p className="saved-values-refused" role="alert">{problem}</p>}
      <div className="actions spread">
        <button type="button" className="secondary" disabled={waiting} onClick={onCancel}>
          Cancel
        </button>
        <button
          type="button"
          className="destructive"
          disabled={waiting}
          onClick={() => void onRemove().then(setProblem)}
        >
          Remove value
        </button>
      </div>
    </section>
  );
}

function ManageValue(props: {
  value: SavedValue;
  heading: Heading;
  waiting: boolean;
  ready: boolean;
  environmentName: string | null;
  authenticates: boolean;
  notice: ReactNode;
  authenticated: boolean;
  revealed: string | null;
  onHide(): void;
  ask(body: CommandBody): Promise<string | null>;
  onAuthenticate(): void;
  onExpired(refusal: string): void;
  onRemove(): void;
  onDone(): void;
}): ReactNode {
  const { value, waiting, revealed, onHide, ask } = props;
  const [name, setName] = useState(value.localName);
  const [replacement, setReplacement] = useState<string | null>(value.stored ? null : "");
  const [done, setDone] = useState("");
  const [problem, setProblem] = useState("");
  const editable = props.authenticated || !props.authenticates || !value.stored;

  useEffect(() => {
    if (revealed === null) return;
    const timer = window.setTimeout(onHide, REVEALED_MS);
    return () => window.clearTimeout(timer);
  }, [revealed, onHide]);

  async function rename(event: FormEvent): Promise<void> {
    event.preventDefault();
    const refused = await ask({ type: "rename-credential", valueId: value.valueId, localName: name.trim() });
    setProblem(refused ?? "");
    setDone(refused === null ? "Renamed. Every step that uses it still works." : "");
  }

  async function disconnect(): Promise<void> {
    const refused = await ask({ type: "unlink-credential", valueId: value.valueId });
    setProblem(refused ?? "");
    setDone(refused === null ? `Disconnected from ${props.environmentName}. Other environments still use it as before.` : "");
  }

  async function reveal(): Promise<void> {
    const refused = await ask({ type: "reveal-credential", valueId: value.valueId });
    if (refused !== null) props.onExpired(refused);
  }

  async function update(event: FormEvent): Promise<void> {
    event.preventDefault();
    const refused = await ask({
      type: "update-credential",
      valueId: value.valueId,
      value: replacement ?? "",
    });
    if (refused !== null && value.stored && props.authenticates) {
      props.onExpired(refused);
      return;
    }
    setProblem(refused ?? "");
    setReplacement(refused === null ? null : replacement);
    setDone(refused === null ? "Saved. The next run uses the new value." : "");
  }

  return (
    <section className="panel saved-values" aria-labelledby="saved-values-heading">
      <h2 id="saved-values-heading" ref={props.heading} tabIndex={-1}>
        {value.localName}
      </h2>
      <p className="muted">
        {whereUsed(value)} · {ROLE_LABELS[value.role]}
      </p>
      {props.notice}
      {done !== "" && <p className="saved-values-done" role="status">{done}</p>}
      {problem !== "" && <p className="saved-values-refused" role="alert">{problem}</p>}

      <form className="field" onSubmit={(event) => void rename(event)}>
        <label htmlFor="saved-value-rename">Local name</label>
        <div className="inline-field">
          <input
            id="saved-value-rename"
            type="text"
            autoComplete="off"
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
          <button
            type="submit"
            className="secondary"
            disabled={waiting || name.trim() === "" || name.trim() === value.localName}
          >
            Rename
          </button>
        </div>
      </form>

      {!editable ? (
        <div className="field">
          <span className="field-label">Value</span>
          <div className="inline-field">
            <span className="saved-values-hidden">Locked</span>
            <button type="button" className="secondary" onClick={props.onAuthenticate}>
              Authenticate to see or change it
            </button>
          </div>
        </div>
      ) : replacement !== null ? (
        <form className="field" onSubmit={(event) => void update(event)}>
          <label htmlFor="saved-value-replacement">New value</label>
          <div className="inline-field">
            <input
              id="saved-value-replacement"
              type={isHidden(value.role) ? "password" : "text"}
              autoComplete="off"
              data-lpignore="true"
              value={replacement}
              onChange={(event) => setReplacement(event.target.value)}
            />
            <button type="submit" disabled={waiting || !props.ready || replacement === ""}>
              Save new value
            </button>
            {value.stored && (
              <button type="button" className="secondary" onClick={() => setReplacement(null)}>
                Cancel
              </button>
            )}
          </div>
        </form>
      ) : (
        <div className="field">
          <span className="field-label">Value</span>
          <div className="inline-field">
            {revealed === null ? (
              <span className="saved-values-hidden dots" role="img" aria-label="Hidden">••••••••</span>
            ) : (
              <output aria-label={`Value of ${value.localName}`}>{revealed}</output>
            )}
            {props.authenticates && (
              <button
                type="button"
                className="secondary"
                disabled={waiting || !props.ready}
                onClick={() => (revealed === null ? void reveal() : onHide())}
              >
                {revealed === null ? "Show" : "Hide"}
              </button>
            )}
            <button
              type="button"
              className="secondary"
              disabled={waiting || !props.ready}
              onClick={() => {
                onHide();
                setDone("");
                setReplacement("");
              }}
            >
              Change
            </button>
          </div>
          {!props.authenticates && <small className="muted">Atomy can replace this value but can’t show it on this computer.</small>}
        </div>
      )}

      <div className="actions spread">
        <button type="button" className="text-button danger" disabled={waiting} onClick={props.onRemove}>
          Remove value…
        </button>
        {value.connected && (
          <button type="button" className="text-button" disabled={waiting} onClick={() => void disconnect()}>
            Disconnect from {props.environmentName}
          </button>
        )}
        <button type="button" disabled={waiting} onClick={props.onDone}>
          Done
        </button>
      </div>
    </section>
  );
}
