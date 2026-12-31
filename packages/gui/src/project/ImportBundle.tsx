import type {
  BundleAlternative,
  BundleAnswers,
  BundleDecision,
  BundleKind,
  BundleReceipt,
  BundleReply,
  BundleReview,
  BundleSide,
  EnvironmentFields,
  IncomingEnvironment,
} from "@atomy/core";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { commitImport, openBundle, reviewAnswers, supplyEarlier } from "../manager/bundles.js";

type Stage =
  | { readonly at: "choose" }
  | { readonly at: "summary" }
  | { readonly at: "decision"; readonly index: number }
  | { readonly at: "confirm" }
  | { readonly at: "stale"; readonly reason: string }
  | { readonly at: "done"; readonly receipt: BundleReceipt };

const KIND_NAMES: Readonly<Record<BundleKind, readonly [string, string]>> = {
  block: ["block", "blocks"],
  case: ["case", "cases"],
  dataset: ["table", "tables"],
};
const KINDS = ["dataset", "block", "case"] as const;
const TITLES: Readonly<Record<BundleKind, string>> = { block: "Block", case: "Case", dataset: "Table" };
const EFFECTS = { added: "New", updated: "Updated", combined: "Combined automatically" } as const;
const NOTHING: BundleAnswers = { picks: {}, accepted: [] };

const counted = (count: number, [one, many]: readonly [string, string]): string => `${count} ${count === 1 ? one : many}`;

function byKind(items: readonly { readonly kind: BundleKind }[]): string {
  return KINDS.flatMap((kind) => {
    const count = items.filter((item) => item.kind === kind).length;
    return count === 0 ? [] : [counted(count, KIND_NAMES[kind])];
  }).join(" · ");
}

function answered(review: BundleReview): BundleAnswers["picks"] {
  return Object.fromEntries(
    review.decisions.flatMap(({ key, print, picked }) => (picked === null ? [] : [[key, { side: picked, print }] as const])),
  );
}

export function ImportBundle({ onCancel, onImported }: { onCancel(): void; onImported(): void }): ReactNode {
  const [stage, setStage] = useState<Stage>({ at: "choose" });
  const [review, setReview] = useState<BundleReview | null>(null);
  const [answers, setAnswers] = useState<BundleAnswers>(NOTHING);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const place = stage.at === "decision" ? `decision-${stage.index}` : stage.at;

  useEffect(() => {
    if (stage.at === "choose") return;
    window.scrollTo(0, 0);
    heading.current?.focus({ preventScroll: true });
  }, [place]);

  const receive = async <Result extends object>(asking: Promise<BundleReply<Result>>): Promise<Result | null> => {
    setBusy(true);
    setRefusal(null);
    const reply = await asking;
    setBusy(false);
    if ("error" in reply) setRefusal(reply.error);
    else if ("stale" in reply) setStage({ at: "stale", reason: reply.stale });
    else return reply as Result;
    return null;
  };

  const adopt = (next: BundleReview, accepted: readonly string[]): void => {
    setReview(next);
    setAnswers({ picks: answered(next), accepted });
  };

  const choose = async (file: File | undefined): Promise<void> => {
    if (file === undefined) return;
    const next = await receive(openBundle(file));
    if (next === null) return;
    adopt(next, []);
    setStage({ at: "summary" });
  };

  const addEarlier = async (id: string, file: File | undefined): Promise<void> => {
    if (file === undefined) return;
    const next = await receive(supplyEarlier(id, file));
    if (next !== null) adopt(next, []);
  };

  const showNext = (next: BundleReview): void => {
    const index = next.decisions.findIndex((decision) => decision.picked === null);
    setStage(index === -1 ? { at: "confirm" } : { at: "decision", index });
  };

  const pick = async (held: BundleReview, { key, print }: BundleDecision, side: BundleSide): Promise<void> => {
    const picks = { ...answers.picks, [key]: { side, print } };
    const next = await receive(reviewAnswers(held.id, held.basis, { ...answers, picks }));
    if (next === null) return;
    adopt(next, answers.accepted);
    showNext(next);
  };

  const accept = async (held: BundleReview, key: string, on: boolean): Promise<void> => {
    const accepted = on ? [...answers.accepted, key] : answers.accepted.filter((entry) => entry !== key);
    const next = await receive(reviewAnswers(held.id, held.basis, { ...answers, accepted }));
    if (next !== null) adopt(next, accepted);
  };

  const refresh = async (held: BundleReview): Promise<void> => {
    const next = await receive(reviewAnswers(held.id, null, { ...answers, accepted: [] }));
    if (next === null) return;
    adopt(next, []);
    setStage({ at: "summary" });
  };

  const commit = async (held: BundleReview): Promise<void> => {
    const receipt = await receive(commitImport(held.id, held.basis, answers));
    if (receipt === null) return;
    setStage({ at: "done", receipt });
    onImported();
  };

  const alert = refusal === null ? null : <p className="notice bad multiline" role="alert">{refusal}</p>;
  const cancel = <button type="button" className="ghost" onClick={onCancel}>Cancel</button>;

  if (stage.at === "done") {
    return (
      <section className="sheet stack pad">
        <h2 ref={heading} tabIndex={-1}>Import finished</h2>
        <p role="status" id="import-receipt">{receiptWords(stage.receipt)}</p>
        <div className="split"><span /><button type="button" onClick={onCancel}>Done</button></div>
      </section>
    );
  }

  if (review === null || stage.at === "choose") {
    return (
      <section className="sheet stack pad">
        <p>Choose a bundle someone exported from Atomy. You review every change before anything is imported.</p>
        {alert}
        <label className="stack">
          Project bundle
          <input
            type="file"
            accept=".atomy,.zip"
            disabled={busy}
            onChange={(event) => {
              void choose(event.target.files?.[0]);
              event.target.value = "";
            }}
          />
        </label>
        {busy && <p role="status">Checking the bundle…</p>}
        <div className="split">{cancel}<span /></div>
      </section>
    );
  }

  if (stage.at === "stale") {
    return (
      <section className="sheet stack pad">
        <h2 ref={heading} tabIndex={-1}>The project changed during review</h2>
        <p>{stage.reason} Nothing was imported. Review the updated comparison before confirming.</p>
        {alert}
        <div className="split">
          {cancel}
          <button type="button" disabled={busy} onClick={() => void refresh(review)}>Refresh review</button>
        </div>
      </section>
    );
  }

  if (stage.at === "decision") {
    const decision = review.decisions[stage.index];
    if (decision === undefined) return null;
    return (
      <section className="sheet stack pad">
        <div className="split">
          <h2 ref={heading} tabIndex={-1}>{`${decision.name} · ${TITLES[decision.kind]}`}</h2>
          <span className="badge">{`Decision ${stage.index + 1} of ${review.decisions.length}`}</span>
        </div>
        <p>{decision.context}</p>
        {alert}
        <div className="cols">
          <ChoiceCard title="Current" alternative={decision.current} picked={decision.picked === "current"} busy={busy} onPick={() => void pick(review, decision, "current")} />
          <ChoiceCard title="Incoming" alternative={decision.incoming} picked={decision.picked === "incoming"} busy={busy} onPick={() => void pick(review, decision, "incoming")} />
        </div>
        <div className="split">
          <button
            type="button"
            className="link"
            onClick={() => setStage(stage.index === 0 ? { at: "summary" } : { at: "decision", index: stage.index - 1 })}
          >
            ← Back
          </button>
          {cancel}
        </div>
      </section>
    );
  }

  if (stage.at === "confirm") {
    const last = review.decisions.length - 1;
    return (
      <section className="sheet stack pad">
        <h2 ref={heading} tabIndex={-1}>Review import</h2>
        <p>{confirmWords(review)}</p>
        <EnvironmentNotes environments={review.environments} />
        {review.decisions.map((decision) => (
          <div key={decision.key} className="stack bundle-choice">
            <div className="split">
              <strong>{decision.name}</strong>
              <span>{decision.picked === "incoming" ? "Incoming" : "Current"}</span>
            </div>
            <small className="multiline">{decision[decision.picked ?? "current"].summary}</small>
          </div>
        ))}
        {review.changes.map((change) => (
          <div key={change.key} className="stack bundle-choice">
            <div className="split">
              <strong>{change.name}</strong>
              <span>{EFFECTS[change.effect]}</span>
            </div>
            {change.impact !== null && <small>{change.impact}</small>}
            {change.details.length > 0 && (
              <details>
                <summary>{`Show what changes in ${change.name}`}</summary>
                <ul>{change.details.map((line, index) => <li key={index} className="multiline">{line}</li>)}</ul>
              </details>
            )}
            {change.needsAcceptance && (
              <label className="check">
                <input
                  type="checkbox"
                  checked={answers.accepted.includes(change.key)}
                  disabled={busy}
                  onChange={(event) => void accept(review, change.key, event.target.checked)}
                />
                {`Use the new ${change.name} in those cases`}
              </label>
            )}
          </div>
        ))}
        {alert}
        <div className="split">
          <button
            type="button"
            className="link"
            onClick={() => setStage(last < 0 ? { at: "summary" } : { at: "decision", index: last })}
          >
            ← Back
          </button>
          <div className="flex">
            {cancel}
            <button type="button" disabled={busy || !review.ready} onClick={() => void commit(review)}>Confirm import</button>
          </div>
        </div>
      </section>
    );
  }

  const nothing = review.changes.length + review.decisions.length + addedEnvironments(review).length === 0;
  return (
    <section className="sheet stack pad" aria-label="Bundle summary">
      <h2 ref={heading} tabIndex={-1}>{review.fileName}</h2>
      <p>{nothing ? "Everything in this bundle is already here." : summaryWords(review)}</p>
      <dl className="bundle-counts">
        {tallies(review).map(([label, value]) => (
          <div key={label} className="split"><dt>{label}</dt><dd>{value}</dd></div>
        ))}
        {review.decisions.length > 0 && (
          <div className="split">
            <dt>Decisions needed</dt>
            <dd><span className="badge warn">{byKind(review.decisions)}</span></dd>
          </div>
        )}
      </dl>
      <EnvironmentNotes environments={review.environments} />
      {review.notes.length > 0 && <ul className="small">{review.notes.map((note) => <li key={note}>{note}</li>)}</ul>}
      {review.missingImages.length > 0 && (
        <p className="notice bad" role="alert">
          {`The approved screenshots for ${new Intl.ListFormat("en").format(review.missingImages)} are not in this file. Add the bundle that has them.`}
        </p>
      )}
      {review.needsEarlierBundle && (
        <label className="stack">
          {review.missingImages.length > 0 ? "Bundle with the screenshots" : "Earlier bundle, to compare the changes step by step (optional)"}
          <input
            type="file"
            accept=".atomy,.zip"
            disabled={busy}
            onChange={(event) => {
              void addEarlier(review.id, event.target.files?.[0]);
              event.target.value = "";
            }}
          />
        </label>
      )}
      <p className="small">Your groups, order, suites, settings and selected environment stay as they are.</p>
      {alert}
      <div className="split">
        {cancel}
        {!nothing && (
          <button type="button" disabled={busy || review.missingImages.length > 0} onClick={() => showNext(review)}>Review changes</button>
        )}
      </div>
    </section>
  );
}

function ChoiceCard({ title, alternative, picked, busy, onPick }: {
  title: string;
  alternative: BundleAlternative;
  picked: boolean;
  busy: boolean;
  onPick(): void;
}): ReactNode {
  return (
    <button
      type="button"
      className="choice sheet stack pad"
      aria-pressed={picked}
      disabled={busy || alternative.problem !== null}
      onClick={(event) => {
        if (event.detail < 2) onPick();
      }}
    >
      <span className="choice-title">{title}</span>
      {alternative.lines.map((line, index) => (
        <span key={index} className={`choice-line${line.changed ? " warn" : ""}`}>
          <small>{line.number ?? ""}</small>
          <span className="multiline">{line.text}</span>
        </span>
      ))}
      {alternative.problem !== null && <span className="choice-problem">{alternative.problem}</span>}
      <strong>{`${alternative.action} →`}</strong>
    </button>
  );
}

function addedEnvironments({ environments }: BundleReview): readonly IncomingEnvironment[] {
  return environments.filter(({ outcome }) => outcome === "added");
}

function addressesOf({ baseUrl, sites }: EnvironmentFields): string {
  return [baseUrl, ...sites].join(", ");
}

function environmentNote({ incoming, outcome, current }: IncomingEnvironment): string | null {
  switch (outcome) {
    case "added":
      return `${incoming.name} will be added at ${addressesOf(incoming)}. Atomy asks you to check it before first use.`;
    case "kept":
      return `${current!.name} stays at ${addressesOf(current!)}. The bundle has ${addressesOf(incoming)}.`;
    case "archived":
      return `${current!.name} stays archived here.`;
    case "same":
      return null;
  }
}

function EnvironmentNotes({ environments }: { environments: BundleReview["environments"] }): ReactNode {
  const notes = environments.flatMap((entry) => environmentNote(entry) ?? []);
  if (notes.length === 0) return null;
  return (
    <div className="stack" aria-label="Environments" role="group">
      <strong>Environments</strong>
      <ul className="small">{notes.map((note) => <li key={note}>{note}</li>)}</ul>
    </div>
  );
}

function tallies({ unchanged, changes, newerHere, archivedHere, keptSeparate }: BundleReview): readonly (readonly [string, string])[] {
  const effects = (effect: keyof typeof EFFECTS): string => byKind(changes.filter((change) => change.effect === effect));
  const same = KINDS.flatMap((kind) => (unchanged[kind] === 0 ? [] : [counted(unchanged[kind], KIND_NAMES[kind])])).join(" · ");
  const items = (count: number): string => (count === 0 ? "" : counted(count, ["item", "items"]));
  return ([
    ["Unchanged", same],
    ["New", effects("added")],
    ["Updated", effects("updated")],
    ["Automatic combinations", effects("combined")],
    ["Already newer here", items(newerHere)],
    ["Archived or deleted here", items(archivedHere)],
    ["Kept separate earlier", items(keptSeparate)],
  ] as const).filter(([, value]) => value !== "");
}

function summaryWords({ highlights, decisions }: BundleReview): string {
  const needed = decisions.length === 0
    ? "Nothing conflicts with your work."
    : `${decisions.length === 1 ? "One change needs" : `${decisions.length} changes need`} your decision.`;
  return [...highlights, needed].join(" ");
}

function confirmWords({ decisions, changes }: BundleReview): string {
  const combined = changes.filter((change) => change.effect === "combined");
  return [
    ...(combined.length === 0 ? [] : [`${byKind(combined)} will combine automatically.`]),
    ...(decisions.length === 0 ? [] : [`You made ${decisions.length === 1 ? "one decision" : `${decisions.length} decisions`}.`]),
    ...(changes.length === combined.length ? [] : ["The other changes below apply when you confirm."]),
  ].join(" ");
}

function receiptWords({ environments, added, updated, combined, kept }: BundleReceipt): string {
  const parts = ([["added", added], ["updated", updated], ["combined", combined], ["kept as they were", kept]] as const)
    .filter(([, names]) => names.length > 0)
    .map(([word, names]) => `${names.length} ${word}`);
  if (environments.length > 0) parts.push(`${counted(environments.length, ["environment", "environments"])} added`);
  return parts.length === 0 ? "Nothing changed." : `${parts.join(", ")}.`;
}
