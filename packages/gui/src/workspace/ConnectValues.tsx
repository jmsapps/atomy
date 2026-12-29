import {
  isConnected,
  valueRequest,
  type CredentialEntry,
  type MissingBinding,
  type ValueConnection,
  type ValueRequest,
} from "@atomy/core";
import { useLayoutEffect, useReducer, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Dialog } from "../ui/Dialog.js";
import { ConnectValuesFields, listed, readAnswers } from "./ConnectValuesForm.js";
import type { VaultView } from "./VaultNotice.js";

type Connect = (values: readonly ValueConnection[]) => Promise<string | null>;

interface Shared {
  readonly needs: readonly MissingBinding[];
  readonly entries: readonly CredentialEntry[];
  readonly vault: VaultView;
  readonly vaultNotice: ReactNode;
  readonly busy: boolean;
  onConnect: Connect;
}

function keyOf({ referenceId, site }: MissingBinding): string {
  return `${referenceId} ${site}`;
}

function ValuesForm({ needs, entries, vault, vaultNotice, busy, required, action, cancel, onConnect, onDone, onCancel }: Shared & {
  required: boolean;
  action: string;
  cancel: string;
  onDone(): void;
  onCancel(): void;
}): ReactNode {
  const form = useRef<HTMLFormElement>(null);
  const [, noteInput] = useReducer((count: number) => count + 1, 0);
  const [complete, setComplete] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const waiting = needs.filter((need) => !isConnected(need, entries));
  const requests: readonly ValueRequest[] = waiting.map((need) => valueRequest(keyOf(need), need, entries));

  useLayoutEffect(() => {
    if (form.current === null) return;
    const answered = required || requests.length === 0 || readAnswers(form.current, requests).length > 0;
    setComplete(answered && form.current.checkValidity());
  });

  const submit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (requests.length === 0) return onDone();
    const answers = readAnswers(event.currentTarget, requests);
    const problem = await onConnect(
      answers.map(({ key, source }) => {
        const { referenceId, site } = waiting.find((need) => keyOf(need) === key)!;
        return { referenceId, site, source };
      }),
    );
    setRefusal(problem);
    if (problem === null) onDone();
  };

  return (
    <form ref={form} className="stack connect-values" onInput={noteInput} onSubmit={(event) => void submit(event)}>
      {vaultNotice}
      {refusal !== null && <p className="error" role="alert">{refusal}</p>}
      {requests.length === 0 ? (
        <p>These values are connected.</p>
      ) : (
        <ConnectValuesFields requests={requests} required={required} disabled={busy || vault.state !== "ready"} />
      )}
      <div className="split form-actions">
        <button type="button" className="ghost" onClick={onCancel}>{cancel}</button>
        <button type="submit" disabled={busy || vault.state !== "ready" || !complete}>{action}</button>
      </div>
    </form>
  );
}

export function ConnectValuesDialog({ onClose, ...shared }: Shared & { onClose(): void }): ReactNode {
  const sites = new Set(shared.needs.map(({ site }) => site));
  return (
    <Dialog title="Connect saved values" onClose={onClose}>
      <ValuesForm
        {...shared}
        required={false}
        action={sites.size > 1 ? "Confirm for these sites" : "Confirm for this site"}
        cancel="Cancel"
        onDone={onClose}
        onCancel={onClose}
      />
    </Dialog>
  );
}

export function RunValuesPanel({ onRun, onCancel, ...shared }: Shared & {
  onRun(): void;
  onCancel(): void;
}): ReactNode {
  return (
    <section className="panel" aria-labelledby="missing-values-title">
      <h2 id="missing-values-title">Saved values this run needs</h2>
      <p>These aren’t in your vault for this site. Connecting them here fixes every test that uses them.</p>
      <ValuesForm {...shared} required action="Continue run" cancel="Cancel run" onDone={onRun} onCancel={onCancel} />
    </section>
  );
}

export function neededCount(needs: readonly MissingBinding[]): string {
  return `Needs ${needs.length} ${needs.length === 1 ? "value" : "values"}`;
}

export function ValuesNotice({ needs, usesValues, vaultNotice, busy, onConnect }: {
  needs: readonly MissingBinding[];
  usesValues: boolean;
  vaultNotice: ReactNode;
  busy: boolean;
  onConnect(): void;
}): ReactNode {
  if (needs.length === 0 && !(usesValues && vaultNotice !== null)) return null;
  const blocks = new Set(needs.flatMap((need) => need.blocks));
  const [only] = blocks;
  const owner = only !== undefined && blocks.size === 1 && needs.every((need) => need.blocks.length === 1) ? only : "This case";
  return (
    <div className="values-notice">
      {vaultNotice}
      {needs.length > 0 && (
        <div className="notice warn split" role="status" aria-label="Missing saved values">
          <div className="grow">
            <strong>{owner} needs {listed(needs.map(({ field }) => field))}</strong>
            <p>{listed(needs.map(({ site }) => site))} · Used by {listed(needs.flatMap(({ usedBy }) => usedBy))}</p>
          </div>
          <button type="button" className="secondary compact" disabled={busy} onClick={onConnect}>Connect values</button>
        </div>
      )}
    </div>
  );
}
