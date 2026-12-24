import { useEffect, useState, type ReactNode } from "react";
import {
  instructionFor,
  previewBlock,
  suggestedBindings,
  unlockedInputs,
  type BlockSummary,
  type BlockUpgradedEvent,
  type BlockUsageEntry,
  type Step,
} from "@atomy/core";

export interface BlocksPanelProps {
  readonly blocks: readonly BlockSummary[];
  readonly usage: Readonly<Record<string, readonly BlockUsageEntry[]>>;
  readonly canInsert: boolean;
  /** PROJ-05: an insertion made while recording runs at the live page first. */
  readonly recording?: boolean;
  /** BLK-02: the block a reference asked to open. */
  readonly openBlockUuid?: string | null;
  readonly upgrade?: BlockUpgradedEvent | null;
  onSearch(query: string): void;
  onShowUsage(blockUuid: string): void;
  onInsert(block: BlockSummary, bindings: Record<string, string>): void;
  onUpgrade?(blockUuid: string, toRevisionId: string, caseUuids: readonly string[]): void;
}

const CREDENTIAL_CHOICES = [
  { value: "{credential: qa.username}", label: "The session username" },
  { value: "{credential: qa.password}", label: "The session password" },
];

function defaultsFor(block: BlockSummary): Record<string, string> {
  return suggestedBindings(
    block.inputs.map((input) => ({
      ...input,
      type: input.type as "text" | "number" | "choice" | "credential",
    })),
  );
}

export function BlocksPanel(props: BlocksPanelProps): ReactNode {
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const [bindings, setBindings] = useState<Record<string, string>>({});
  const [consumers, setConsumers] = useState<readonly string[]>([]);
  const requested = props.openBlockUuid ?? null;
  const [served, setServed] = useState<string | null>(null);

  const block = props.blocks.find((entry) => entry.uuid === (selected ?? requested)) ?? null;
  const missing =
    block === null
      ? []
      : block.inputs.filter(
          (input) => input.required && (bindings[input.name] ?? input.default ?? "") === "",
        );

  const choose = (entry: BlockSummary): void => {
    setSelected(entry.uuid);
    setBindings(defaultsFor(entry));
    setConsumers([]);
    props.onShowUsage(entry.uuid);
  };

  // BLK-02: a reference asked for its source block, so open it without a second click.
  const onShowUsage = props.onShowUsage;
  useEffect(() => {
    if (requested === null || requested === served) return;
    const found = props.blocks.find((entry) => entry.uuid === requested);
    if (found === undefined) return;
    setServed(requested);
    setBindings(defaultsFor(found));
    onShowUsage(found.uuid);
  }, [requested, served, props.blocks, onShowUsage]);

  const behind = block === null ? [] : (props.usage[block.uuid] ?? []).filter((entry) => entry.behind);

  return (
    <section className="panel" aria-labelledby="blocks-heading">
      <div className="panel-head">
        <h2 id="blocks-heading">Blocks</h2>
        <span className="muted" id="block-count">
          {props.blocks.length === 1 ? "1 block" : `${props.blocks.length} blocks`}
        </span>
      </div>

      <div className="field">
        <label htmlFor="block-search">Search blocks</label>
        <input
          id="block-search"
          type="search"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            props.onSearch(event.target.value);
          }}
        />
      </div>

      {props.blocks.length === 0 ? (
        <p className="muted" id="blocks-empty">
          No blocks yet. Select steps in a case and choose “Make a block” to share them.
        </p>
      ) : (
        <table className="grid" aria-label="Shared blocks">
          <thead>
            <tr>
              <th scope="col">Block ID</th>
              <th scope="col">Name</th>
              <th scope="col">Revision</th>
              <th scope="col">Used by</th>
              <th scope="col" />
            </tr>
          </thead>
          <tbody>
            {props.blocks.map((entry) => (
              <tr key={entry.uuid}>
                <td>{entry.id}</td>
                <td>{entry.name}</td>
                <td>{entry.activeNumber === null ? "—" : `v${entry.activeNumber}`}</td>
                <td>{`${entry.usedBy} ${entry.usedBy === 1 ? "case" : "cases"}`}</td>
                <td>
                  <button type="button" className="secondary" onClick={() => choose(entry)}>
                    {`Open ${entry.id}`}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {block !== null && (
        <section aria-labelledby="block-detail-heading" id="block-detail">
          <h3 id="block-detail-heading">{block.name}</h3>

          {unlockedInputs(block.inputs).length === 0 ? (
            <p className="muted">This block takes no inputs.</p>
          ) : (
            unlockedInputs(block.inputs).map((input) => (
              <div className="field" key={input.name}>
                <label htmlFor={`block-input-${input.name}`}>
                  {`${input.label ?? input.name}${input.required ? " (required)" : ""}`}
                </label>
                {input.type === "choice" || input.type === "credential" ? (
                  <select
                    id={`block-input-${input.name}`}
                    value={bindings[input.name] ?? ""}
                    onChange={(event) =>
                      setBindings({ ...bindings, [input.name]: event.target.value })
                    }
                  >
                    <option value="">Not bound</option>
                    {(input.type === "credential"
                      ? CREDENTIAL_CHOICES
                      : (input.allowed ?? []).map((value) => ({ value, label: value }))
                    ).map((choice) => (
                      <option key={choice.value} value={choice.value}>
                        {choice.label}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    id={`block-input-${input.name}`}
                    type={input.type === "number" ? "number" : "text"}
                    value={bindings[input.name] ?? ""}
                    onChange={(event) =>
                      setBindings({ ...bindings, [input.name]: event.target.value })
                    }
                  />
                )}
              </div>
            ))
          )}

          <h4>What it will do</h4>
          <ol id="block-preview">
            {previewBlock(
              {
                schemaVersion: 1,
                kind: "block",
                uuid: block.uuid,
                id: block.id,
                name: block.name,
                revisionId: block.activeRevisionId,
                inputs: block.inputs.map((input) => ({
                  ...input,
                  type: input.type as "text" | "number" | "choice" | "credential",
                })),
                steps: block.steps as readonly Step[],
              },
              bindings,
            ).map((step) => (
              <li key={step.id}>{instructionFor(step)}</li>
            ))}
          </ol>

          <h4>Used by</h4>
          {(props.usage[block.uuid] ?? []).length === 0 ? (
            <p className="muted" id="block-usage-empty">
              No case references this block yet.
            </p>
          ) : (
            <ul id="block-usage">
              {(props.usage[block.uuid] ?? []).map((entry) => (
                <li key={entry.caseUuid}>
                  {`${entry.tcid} v${entry.caseRevisionNumber} — ${entry.occurrences.length} ${
                    entry.occurrences.length === 1 ? "occurrence" : "occurrences"
                  }`}
                </li>
              ))}
            </ul>
          )}

          {behind.length > 0 && props.onUpgrade !== undefined && block !== null && (
            <section id="block-upgrade" aria-labelledby="block-upgrade-heading">
              <h4 id="block-upgrade-heading">Cases behind this revision</h4>
              <p className="muted">
                An upgrade creates a new revision of each case you choose. The rest keep the
                revision they pinned.
              </p>
              <ul id="block-upgrade-diff">
                {(behind[0]?.changes ?? []).map((change) => (
                  <li key={`${change.kind}-${change.detail}`}>{`${change.kind}: ${change.detail}`}</li>
                ))}
              </ul>
              {behind.map((entry) => (
                <div className="field" key={entry.caseUuid}>
                  <label htmlFor={`upgrade-${entry.tcid}`}>{`Upgrade ${entry.tcid}`}</label>
                  <input
                    id={`upgrade-${entry.tcid}`}
                    type="checkbox"
                    checked={consumers.includes(entry.caseUuid)}
                    onChange={(event) =>
                      setConsumers(
                        event.target.checked
                          ? [...consumers, entry.caseUuid]
                          : consumers.filter((uuid) => uuid !== entry.caseUuid),
                      )
                    }
                  />
                </div>
              ))}
              <div className="actions">
                <button
                  id="publish-upgrade"
                  type="button"
                  disabled={consumers.length === 0}
                  onClick={() => {
                    props.onUpgrade?.(block.uuid, block.activeRevisionId, consumers);
                    setConsumers([]);
                  }}
                >
                  Publish to the selected cases
                </button>
              </div>
            </section>
          )}

          {props.upgrade != null && props.upgrade.blockUuid === block.uuid && (
            <div className="panel-notice" id="block-upgrade-result" role="status">
              <p>
                {props.upgrade.upgraded.length === 0
                  ? "No case was upgraded."
                  : `Upgraded ${props.upgrade.upgraded
                      .map((entry) => `${entry.tcid} to v${entry.revisionNumber}`)
                      .join(", ")}.`}
              </p>
              {props.upgrade.declined.length > 0 && (
                <p className="muted" id="block-upgrade-declined">
                  {`Unchanged: ${props.upgrade.declined.join(", ")}.`}
                </p>
              )}
              {props.upgrade.problems.map((problem) => (
                <p className="error" key={problem}>
                  {problem}
                </p>
              ))}
            </div>
          )}

          {missing.length > 0 && (
            <p className="error" role="alert" id="block-binding-error">
              {`Bind ${missing.map((input) => input.label ?? input.name).join(", ")} before inserting this block.`}
            </p>
          )}

          {props.recording === true && (
            <p className="muted" id="insert-live">
              Atomy runs this block in the browser and adds it to the recording only
              if every operation succeeds.
            </p>
          )}

          <div className="actions">
            <button
              id="insert-block"
              type="button"
              disabled={!props.canInsert || missing.length > 0}
              onClick={() => props.onInsert(block, bindings)}
            >
              Insert this block
            </button>
          </div>
        </section>
      )}
    </section>
  );
}
