import { instructionFor, type BlockSummary, type BlockUpgradedEvent, type BlockUsageEntry, type Step } from "@atomy/core";
import { useState, type ReactNode } from "react";
import { Icon } from "../recorder/Icon.js";
import { caseCount } from "./CasesPage.js";

const SEARCHABLE_FROM = 9;

function stepCount(block: BlockSummary): string {
  const count = (block.steps as readonly Step[]).length;
  return `${count} ${count === 1 ? "step" : "steps"}`;
}

export function BlocksPage({ blocks, usage, upgrade, expanded, busy, onExpand, onEdit, onUpgrade }: {
  blocks: readonly BlockSummary[];
  usage: Readonly<Record<string, readonly BlockUsageEntry[]>>;
  upgrade: BlockUpgradedEvent | null;
  expanded: string | null;
  busy: boolean;
  onExpand(blockUuid: string | null): void;
  onEdit(block: BlockSummary): void;
  onUpgrade(block: BlockSummary, caseUuids: readonly string[]): void;
}): ReactNode {
  const [query, setQuery] = useState("");

  if (blocks.length === 0) {
    return (
      <section className="sheet pad" id="blocks-empty">
        <h3>No blocks yet</h3>
        <small>Tick Save as Block when you save a step in the browser, and it will be here to reuse.</small>
      </section>
    );
  }

  const listed = blocks.filter((block) => block.name.toLowerCase().includes(query.trim().toLowerCase()));

  return (
    <div className="stack">
      {blocks.length >= SEARCHABLE_FROM && (
        <input
          name="search-blocks"
          type="search"
          className="search"
          aria-label="Search blocks"
          placeholder="Search blocks…"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      )}
      <ul className="sheet rows" aria-label="Blocks">
        {listed.map((block) => {
          const open = expanded === block.uuid;
          return (
            <li key={block.uuid} data-block={block.uuid}>
              <div className="row">
                <strong className="grow">{block.name}</strong>
                <small>{stepCount(block)} · Used by {caseCount(block.usedBy)}</small>
                <button
                  type="button"
                  className="secondary compact"
                  aria-label={`Edit ${block.name}`}
                  disabled={busy}
                  onClick={() => onEdit(block)}
                >
                  Edit
                </button>
                <button
                  type="button"
                  className="ghost compact"
                  aria-label={`Details for ${block.name}`}
                  aria-expanded={open}
                  onClick={() => onExpand(open ? null : block.uuid)}
                >
                  <Icon name={open ? "up" : "down"} />
                </button>
              </div>
              {open && (
                <BlockDetails
                  block={block}
                  usage={usage[block.uuid] ?? []}
                  upgrade={upgrade?.blockUuid === block.uuid ? upgrade : null}
                  busy={busy}
                  onUpgrade={(caseUuids) => onUpgrade(block, caseUuids)}
                />
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function BlockDetails({ block, usage, upgrade, busy, onUpgrade }: {
  block: BlockSummary;
  usage: readonly BlockUsageEntry[];
  upgrade: BlockUpgradedEvent | null;
  busy: boolean;
  onUpgrade(caseUuids: readonly string[]): void;
}): ReactNode {
  const [chosen, setChosen] = useState<readonly string[]>([]);
  const behind = usage.filter((entry) => entry.behind && entry.occurrences.some((use) => !use.follows));

  return (
    <div className="block-details stack">
      <div className="cols">
        <div>
          <h3>What it does</h3>
          <ol>{(block.steps as readonly Step[]).map((step) => <li key={step.id}>{instructionFor(step)}</li>)}</ol>
        </div>
        <div>
          <h3>Used by</h3>
          {usage.length === 0 ? (
            <small>No case uses this block yet.</small>
          ) : (
            <ul className="members">
              {usage.map((entry) => (
                <li key={entry.caseUuid}><span className="id">{entry.tcid}</span>{entry.name}</li>
              ))}
            </ul>
          )}
        </div>
      </div>
      {behind.length > 0 && (
        <div className="notice warn stack">
          <strong>These cases are kept on an earlier version of this block.</strong>
          <ul>
            {(behind[0]?.changes ?? []).map((change) => (
              <li key={`${change.kind}-${change.detail}`}>{`${change.kind}: ${change.detail}`}</li>
            ))}
          </ul>
          {behind.map((entry) => (
            <label className="check" key={entry.caseUuid}>
              <input
                name="update-case"
                type="checkbox"
                aria-label={`Update ${entry.tcid}`}
                checked={chosen.includes(entry.caseUuid)}
                onChange={(event) =>
                  setChosen(
                    event.target.checked
                      ? [...chosen, entry.caseUuid]
                      : chosen.filter((uuid) => uuid !== entry.caseUuid),
                  )
                }
              />
              <span className="id">{entry.tcid}</span>
              {entry.name}
            </label>
          ))}
          <button
            type="button"
            disabled={busy || chosen.length === 0}
            onClick={() => {
              onUpgrade(chosen);
              setChosen([]);
            }}
          >
            Update the ticked cases
          </button>
        </div>
      )}
      {upgrade !== null && (
        <div role="status" id="block-upgrade-result">
          {upgrade.upgraded.length > 0 && (
            <p>
              Updated {upgrade.upgraded.map((entry) => `${entry.tcid} to v${entry.revisionNumber}`).join(", ")}.
            </p>
          )}
          {upgrade.declined.length > 0 && <p>Unchanged: {upgrade.declined.join(", ")}.</p>}
          {upgrade.problems.map((problem) => <p className="error" key={problem}>{problem}</p>)}
        </div>
      )}
    </div>
  );
}
