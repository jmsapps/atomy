import { useRef } from "react";

export interface Change {
  key: string;
  type: string;
  side: "mine" | "theirs" | "both";
  label: string;
  conflict: boolean;
  resolved: boolean;
  included: boolean;
  base?: string;
  mine?: string;
  theirs?: string;
  editable?: boolean;
  options?: { id: string; label: string }[];
}

export interface Item {
  revisionId: string;
  kind: string;
  id: string;
  name: string;
  root: boolean;
  outcome: string;
  choices: string[];
  choice: string | null;
  copyId: string;
  reason: string | null;
  needs: string[];
  archived: boolean;
  followsLocal: string[];
  acceptLocal: boolean;
  changes: Change[];
  combination: { changes: Change[]; preview: string[]; problems: string[]; notices: string[] } | null;
  impact: { following: Affected[]; pinned: Affected[] } | null;
  incoming: string;
  local: string | null;
  placement: { sheet: string; row: number | null; group: string; from: string | null; move: boolean } | null;
}

interface Affected {
  caseUuid: string;
  tcid: string;
  name: string;
  problem: string | null;
}

export interface ImportView {
  id: string;
  basis: string;
  items: Item[];
  suites: {
    revisionId: string;
    id: string;
    isNew: boolean;
    changed: boolean;
    choice: string | null;
    members: { id: string; status: string }[];
  }[];
  missingImages: string[];
  problems: string[];
  ready: boolean;
  migration: string[];
}

export interface ChangeDecision {
  include?: boolean;
  side?: "mine" | "theirs";
  value?: string;
  order?: string[];
}

export interface Decision {
  choice?: string;
  copyId?: string;
  acceptLocal?: boolean;
  unarchive?: boolean;
  move?: boolean;
  combine?: Record<string, ChangeDecision>;
}

export type Decisions = Record<string, Decision>;

const OUTCOMES: Record<string, string> = {
  new: "New",
  unchanged: "Unchanged",
  older: "Older than yours",
  update: "Update",
  "both-edited": "Conflict: both sides edited it",
  "history-unavailable": "Conflict: shared history is unavailable",
  "identity-conflict": "Conflict: identity clash",
  "archived-match": "Archived here",
};

const CHOICES: Record<string, string> = {
  add: "Add",
  skip: "Skip",
  "keep-mine": "Keep mine",
  "use-incoming": "Use incoming",
  combine: "Combine changes",
  copy: "Import as copy",
};

const isConflict = (item: Item): boolean => ["both-edited", "history-unavailable", "identity-conflict"].includes(item.outcome);

const movable = (item: Item): boolean =>
  item.placement !== null && item.placement.from !== null && item.placement.from !== item.placement.group;

const needsAttention = (item: Item): boolean =>
  movable(item) || item.needs.length > 0 || isConflict(item) || (item.outcome !== "unchanged" && (item.root || item.local !== null));

function summary(view: ImportView): string {
  const roots = view.items.filter((item) => item.root);
  const count = (matches: (item: Item) => boolean): number => roots.filter(matches).length;
  return [
    `${count((item) => item.outcome === "unchanged")} unchanged`,
    `${count((item) => item.outcome === "new")} new`,
    `${count((item) => item.outcome === "update")} update(s)`,
    `${count((item) => item.outcome === "older")} older`,
    `${count(isConflict)} conflict(s)`,
    `${count((item) => item.outcome === "archived-match")} archived`,
  ].join(", ");
}

export function ImportReview({ view, decisions, busy, onDecide, onSupply, onConfirm, onCancel }: {
  view: ImportView;
  decisions: Decisions;
  busy: boolean;
  onDecide(next: Decisions): void;
  onSupply(file: File): void;
  onConfirm(): void;
  onCancel(): void;
}) {
  const headings = useRef(new Map<string, HTMLHeadingElement>());
  const position = useRef(-1);
  const shown = view.items.filter(needsAttention);
  const dependencies = view.items.filter((item) => !item.root);
  const open = view.items.filter((item) => item.needs.length > 0);

  const decide = (revisionId: string, patch: Decision): void =>
    onDecide({ ...decisions, [revisionId]: { ...decisions[revisionId], ...patch } });

  return <div aria-busy={busy}>
    <h3>Review import</h3>
    <p id="package-summary">{summary(view)}</p>
    <ul aria-label="Versions and migration" id="package-migration">
      {view.migration.map((line, index) => <li key={index}>{line}</li>)}
    </ul>
    <div className="actions">
      <button type="button" disabled={open.length === 0} onClick={() => {
        position.current = (position.current + 1) % open.length;
        const target = headings.current.get(open[position.current]!.revisionId);
        target?.focus();
        target?.scrollIntoView({ block: "start" });
      }}>Review conflicts ({open.length})</button>
      <button type="button" disabled={busy || open.every((item) => item.choice !== null)} onClick={() => onDecide({
        ...decisions,
        ...Object.fromEntries(view.items.filter((item) => item.choice === null)
          .map((item) => [item.revisionId, { ...decisions[item.revisionId], choice: "keep-mine" }])),
      })}>Skip all unresolved</button>
    </div>

    {shown.map((item) => <article key={item.revisionId} aria-label={`${item.kind} ${item.id}`}>
      <h4 tabIndex={-1} ref={(element) => {
        if (element) headings.current.set(item.revisionId, element);
        else headings.current.delete(item.revisionId);
      }}>{item.id} — {item.name}</h4>
      <p>{OUTCOMES[item.outcome] ?? item.outcome}{item.root ? "" : " (dependency)"}</p>
      {item.placement && <p>{item.placement.row === null
        ? `Group ${item.placement.group} in this package.`
        : `Sheet ${item.placement.sheet}, row ${item.placement.row}${item.placement.from === null ? `. Goes into ${item.placement.group}.` : "."}`}</p>}
      {movable(item) && <label>
        <input name="move" type="checkbox" checked={decisions[item.revisionId]?.move ?? item.placement!.move}
          onChange={(event) => decide(item.revisionId, { move: event.target.checked })} />
        {" "}Move from {item.placement!.from} to {item.placement!.group}
      </label>}
      {item.reason && <p>{item.reason}</p>}
      {item.needs.length > 0 && <ul aria-label="Still needed">
        {item.needs.map((need) => <li key={need}>{need}</li>)}
      </ul>}
      {item.archived && <label>
        <input name="unarchive" type="checkbox" checked={decisions[item.revisionId]?.unarchive ?? false}
          onChange={(event) => decide(item.revisionId, { unarchive: event.target.checked })} /> Unarchive it
      </label>}
      <fieldset>
        <legend>Decision for {item.id}</legend>
        {item.choices.filter((choice) => choice !== "unarchive").map((choice) => <label key={choice}>
          <input type="radio" name={`choice-${item.revisionId}`} checked={(decisions[item.revisionId]?.choice ?? item.choice) === choice}
            onChange={() => decide(item.revisionId, { choice })} /> {CHOICES[choice] ?? choice}
        </label>)}
      </fieldset>
      {item.choice === "copy" && <label>
        Copy ID for {item.id}
        <input name="copy-id" key={item.copyId} defaultValue={item.copyId}
          onBlur={(event) => event.target.value !== item.copyId && decide(item.revisionId, { copyId: event.target.value.trim() })} />
      </label>}
      {item.followsLocal.length > 0 && <div>
        <ul aria-label="Blocks that differ here">{item.followsLocal.map((line) => <li key={line}>{line}</li>)}</ul>
        <label>
          <input name="accept-local" type="checkbox" checked={decisions[item.revisionId]?.acceptLocal ?? item.acceptLocal}
            onChange={(event) => decide(item.revisionId, { acceptLocal: event.target.checked })} /> Accept the local block version
        </label>
      </div>}

      {item.combination === null
        ? item.changes.length > 0 && <table className="grid" aria-label="Changed fields">
          <thead><tr><th>Change</th><th>Yours</th><th>Incoming</th></tr></thead>
          <tbody>{item.changes.map((change) => <tr key={change.key}>
            <th scope="row">{change.label}</th>
            <td>{change.mine ?? "—"}</td>
            <td>{change.theirs ?? "—"}</td>
          </tr>)}</tbody>
        </table>
        : <Combine item={item} combination={item.combination} decisions={decisions[item.revisionId]?.combine ?? {}}
          onDecide={(combine) => decide(item.revisionId, { combine })} />}

      {item.impact && <div>
        <p>Using the incoming block changes {item.impact.following.length} case(s) that follow it.
          {" "}{item.impact.pinned.length} pinned case(s) stay as they are.</p>
        <details>
          <summary>Affected cases</summary>
          <ul aria-label="Following cases">{item.impact.following.map((entry) => <li key={entry.caseUuid}>{entry.tcid} {entry.problem}</li>)}</ul>
          <ul aria-label="Pinned cases">{item.impact.pinned.map((entry) => <li key={entry.caseUuid}>{entry.tcid}</li>)}</ul>
        </details>
      </div>}

      <details>
        <summary>Full definitions</summary>
        <h5>Local revision</h5>
        <pre style={{ overflow: "auto", maxHeight: "24rem" }}>{item.local ?? "Nothing here with this ID."}</pre>
        <h5>Incoming revision</h5>
        <pre style={{ overflow: "auto", maxHeight: "24rem" }}>{item.incoming}</pre>
      </details>
    </article>)}

    {dependencies.length > 0 && <ul aria-label="Resolved dependencies" id="package-blocks">
      {dependencies.map((item) => <li key={item.revisionId}>
        {item.id} — {item.name} — {item.outcome === "new"
          ? "will be added without changing any case already here"
          : item.choice === "use-incoming" || item.choice === "combine"
            ? "the incoming version will become active"
            : item.choice === "copy" ? "will be imported as a copy" : "the version already here stays active"}
      </li>)}
    </ul>}
    {view.suites.map((suite) => <article key={suite.revisionId} aria-label={`suite ${suite.id}`}>
      <h4>{suite.id} — {suite.isNew ? "will be added" : suite.changed ? "differs from your suite" : "unchanged"}</h4>
      <ul aria-label={`Members of ${suite.id}`}>
        {suite.members.map((member) => <li key={member.id}>{member.id}: {member.status}</li>)}
      </ul>
      {suite.changed && <fieldset>
        <legend>Decision for {suite.id}</legend>
        {["keep-mine", "use-incoming"].map((choice) => <label key={choice}>
          <input type="radio" name={`choice-${suite.revisionId}`} checked={(decisions[suite.revisionId]?.choice ?? suite.choice) === choice}
            onChange={() => decide(suite.revisionId, { choice })} /> {CHOICES[choice]}
        </label>)}
      </fieldset>}
    </article>)}
    {view.items.some((item) => item.reason?.includes("is not available")) && <label>
      Supply an earlier ZIP holding the shared version
      <input name="package" type="file" accept=".zip,application/zip" disabled={busy} onChange={(event) => {
        const file = event.currentTarget.files?.[0];
        event.currentTarget.value = "";
        if (file) onSupply(file);
      }} />
    </label>}
    {view.missingImages.length > 0 && <div>
      <p>Baseline images are missing for {view.missingImages.join(", ")}.</p>
      <label>
        Supply the full ZIP holding the images
        <input name="package" type="file" accept=".zip,application/zip" disabled={busy} onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = "";
          if (file) onSupply(file);
        }} />
      </label>
    </div>}
    {view.problems.length > 0 && <ul aria-label="Import problems">
      {view.problems.map((problem) => <li key={problem}>{problem}</li>)}
    </ul>}
    <div className="actions">
      <button type="button" disabled={busy || !view.ready} onClick={onConfirm}>Confirm import</button>
      <button type="button" onClick={onCancel}>Cancel import</button>
    </div>
  </div>;
}

function Combine({ item, combination, decisions, onDecide }: {
  item: Item;
  combination: NonNullable<Item["combination"]>;
  decisions: Record<string, ChangeDecision>;
  onDecide(next: Record<string, ChangeDecision>): void;
}) {
  const set = (key: string, decision: ChangeDecision): void => onDecide({ ...decisions, [key]: decision });

  return <div>
    <ul aria-label="Changes to combine">
      {combination.changes.map((change) => {
        const decision = decisions[change.key] ?? {};
        const name = `${item.revisionId}-${change.key}`;
        if (change.type === "order") {
          const options = change.options ?? [];
          const order = decision.order ?? options.map((option) => option.id);
          return <li key={change.key}>
            <fieldset>
              <legend>{change.label}{change.resolved ? "" : " (needs a decision)"}</legend>
              <ol>{order.map((id, index) => {
                const label = options.find((option) => option.id === id)?.label ?? id;
                return <li key={id}>
                  {label}{" "}
                  {index > 0 && <button type="button" onClick={() => {
                    const next = [...order];
                    [next[index - 1], next[index]] = [next[index]!, next[index - 1]!];
                    set(change.key, { order: next });
                  }}>Move earlier: {label}</button>}
                </li>;
              })}</ol>
              {!change.resolved && <button type="button" onClick={() => set(change.key, { order })}>Keep this order</button>}
            </fieldset>
          </li>;
        }
        if (change.type === "link") {
          return <li key={change.key}>
            <label>
              {change.label}
              <select name="chosen-value" value={decision.value ?? "?"} onChange={(event) => set(change.key, { value: event.target.value })}>
                <option value="?" disabled>Choose a repair</option>
                {change.options?.map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}
              </select>
            </label>
          </li>;
        }
        if (change.conflict) {
          return <li key={change.key}>
            <fieldset>
              <legend>{change.label}{change.resolved ? "" : " (needs a decision)"}</legend>
              {(["mine", "theirs"] as const).map((side) => <label key={side}>
                <input type="radio" name={name} checked={decision.side === side && decision.value === undefined}
                  onChange={() => set(change.key, { side })} />
                {" "}{side === "mine" ? "Yours" : "Incoming"}
                {change[side] === undefined ? "" : `: ${change[side]}`}
              </label>)}
              {change.editable && <label>
                Edit the value
                <input name="edited-value" defaultValue={decision.value ?? ""} onBlur={(event) => {
                  if (event.target.value !== "" && event.target.value !== decision.value) set(change.key, { value: event.target.value });
                }} />
              </label>}
            </fieldset>
          </li>;
        }
        return <li key={change.key}>
          <label>
            <input name="include-change" type="checkbox" checked={decision.include ?? change.included}
              onChange={(event) => set(change.key, { include: event.target.checked })} />
            {" "}{change.label} ({change.side === "both" ? "both" : change.side === "mine" ? "yours" : "incoming"})
          </label>
        </li>;
      })}
    </ul>
    <h5>Combined result</h5>
    <ol aria-label="Combined result">{combination.preview.map((line, index) => <li key={index}>{line}</li>)}</ol>
    {combination.notices.length > 0 && <ul aria-label="Combine notices">
      {combination.notices.map((notice) => <li key={notice}>{notice}</li>)}
    </ul>}
  </div>;
}
