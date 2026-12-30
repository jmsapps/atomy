import {
  instructionFor,
  type BlockSummary,
  type BlockUpgradedEvent,
  type BlockUsageEntry,
  type BlockUser,
  type Step,
} from "@atomy/core";
import { useState, type ReactNode } from "react";
import { currentBlockNames } from "../editor/currentBlockNames.js";
import { Icon } from "../recorder/Icon.js";
import { Menu } from "../ui/Menu.js";
import { caseCount, type Refusal } from "./CasesPage.js";
import { ConfirmDelete } from "./ConfirmDelete.js";
import { NameDialog } from "./NameDialog.js";

const SEARCHABLE_FROM = 9;

function stepCount(block: BlockSummary): string {
  const count = (block.steps as readonly Step[]).length;
  return `${count} ${count === 1 ? "step" : "steps"}`;
}

function usedByWording(users: readonly BlockUser[]): string {
  const cases = users.filter((user) => user.kind === "case" && !user.unsaved).length;
  const blocks = users.filter((user) => user.kind === "block").length;
  const drafts = users.filter((user) => user.unsaved).length;
  const parts = [
    ...(cases > 0 || users.length === 0 ? [caseCount(cases)] : []),
    ...(blocks > 0 ? [`${blocks} ${blocks === 1 ? "block" : "blocks"}`] : []),
    ...(drafts > 0 ? [`unsaved changes in ${caseCount(drafts)}`] : []),
  ];
  return `Used by ${parts.join(", ")}`;
}

function userNote({ kind, unsaved, archived }: BlockUser): string | null {
  if (kind === "block") return "Block";
  if (unsaved) return "Unsaved changes";
  return archived ? "Archived" : null;
}

export function BlocksPage({ blocks, usage, upgrade, expanded, busy, onExpand, onEdit, onUpgrade, onRename, onDelete }: {
  blocks: readonly BlockSummary[];
  usage: Readonly<Record<string, readonly BlockUsageEntry[]>>;
  upgrade: BlockUpgradedEvent | null;
  expanded: string | null;
  busy: boolean;
  onExpand(blockUuid: string | null): void;
  onEdit(block: BlockSummary): void;
  onUpgrade(block: BlockSummary, caseUuids: readonly string[]): void;
  onRename(blockUuid: string, name: string): Promise<Refusal>;
  onDelete(blockUuid: string): Promise<Refusal>;
}): ReactNode {
  const [query, setQuery] = useState("");
  const [asking, setAsking] = useState<{ readonly kind: "rename" | "delete"; readonly block: BlockSummary } | null>(null);
  const stop = (): void => setAsking(null);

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
                <small>{stepCount(block)} · {usedByWording(block.users)}</small>
                <button
                  type="button"
                  className="secondary compact"
                  aria-label={`Edit ${block.name}`}
                  disabled={busy}
                  onClick={() => onEdit(block)}
                >
                  Edit
                </button>
                <Menu
                  label="More"
                  name={`More for ${block.name}`}
                  className="ghost compact"
                  disabled={busy}
                  items={[
                    { label: "Rename", onSelect: () => setAsking({ kind: "rename", block }) },
                    {
                      label: "Delete",
                      danger: true,
                      divided: true,
                      disabled: block.users.length > 0,
                      ...(block.users.length > 0 ? { hint: "In use" } : {}),
                      onSelect: () => setAsking({ kind: "delete", block }),
                    },
                  ]}
                />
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
                  blocks={blocks}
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
      {asking?.kind === "rename" && (
        <NameDialog
          title="Rename block"
          label="Block name"
          name={asking.block.name}
          action="Rename"
          onClose={stop}
          onSave={(name) => onRename(asking.block.uuid, name)}
        />
      )}
      {asking?.kind === "delete" && (
        <ConfirmDelete
          title="Delete block?"
          action="Delete block"
          onClose={stop}
          onDelete={() => onDelete(asking.block.uuid)}
        >
          <p>Nothing uses “{asking.block.name}”. Past runs and earlier versions of cases that used it still work.</p>
        </ConfirmDelete>
      )}
    </div>
  );
}

function BlockDetails({ block, blocks, usage, upgrade, busy, onUpgrade }: {
  block: BlockSummary;
  blocks: readonly BlockSummary[];
  usage: readonly BlockUsageEntry[];
  upgrade: BlockUpgradedEvent | null;
  busy: boolean;
  onUpgrade(caseUuids: readonly string[]): void;
}): ReactNode {
  const [chosen, setChosen] = useState<readonly string[]>([]);
  const behind = usage.filter((entry) => entry.behind && entry.occurrences.some((use) => !use.follows));
  const named = currentBlockNames(blocks);

  return (
    <div className="block-details stack">
      <div className="cols">
        <div>
          <h3>What it does</h3>
          <ol>{(block.steps as readonly Step[]).map((step) => <li key={step.id}>{instructionFor(named(step))}</li>)}</ol>
        </div>
        <div>
          <h3>Used by</h3>
          {block.users.length === 0 ? (
            <small>Nothing uses this block yet.</small>
          ) : (
            <ul className="members">
              {block.users.map((user) => (
                <li key={user.uuid}>
                  {user.kind === "case" && <span className="id">{user.id}</span>}
                  {user.name} <small>{userNote(user)}</small>
                </li>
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
