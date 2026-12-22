import { useEffect, useState, type ReactNode } from "react";

export interface PendingStepReview {
  readonly number: number;
  readonly operations: readonly { kind: string; action?: string; instruction: string }[];
  readonly values: readonly { sequence: number; field: string; value: string }[];
  readonly checkpoints: readonly { id: string; caption: string }[];
  /** PROJ-05: the wording an inserted block saved, offered for this step. */
  readonly suggestion?: string;
}

export interface SaveStepDialogProps {
  readonly review: PendingStepReview | null;
  /** REC-03: a Block records one standalone definition, so it offers no checkbox. */
  readonly kind: "case" | "block";
  readonly busy: boolean;
  onCancel(): void;
  onConfirm(details: {
    text: string;
    expectedResult: string;
    captions: Record<string, string>;
    confirmedValues: readonly number[];
    block?: { name: string; start: "recorded" | "current" };
  }): void;
}

function summarise(review: PendingStepReview): string {
  const counts = new Map<string, number>();
  for (const operation of review.operations) {
    const name = operation.kind === "action" ? "action" : operation.kind;
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return [...counts]
    .map(([name, count]) => `${count} ${count === 1 ? name : `${name}s`}`)
    .join(" · ");
}

export function SaveStepDialog(props: SaveStepDialogProps): ReactNode {
  const review = props.review;
  const [text, setText] = useState("");
  const [expected, setExpected] = useState("");
  const [captions, setCaptions] = useState<Record<string, string>>({});
  const [confirmed, setConfirmed] = useState<Record<number, boolean>>({});
  const [expanded, setExpanded] = useState(false);
  const [asBlock, setAsBlock] = useState(false);
  const [blockName, setBlockName] = useState("");
  const [blockStart, setBlockStart] = useState<"recorded" | "current">("recorded");

  useEffect(() => {
    if (review === null) return;
    // PROJ-05: a step that is one inserted block opens with the block's wording.
    setText(review.suggestion ?? "");
    setExpected("");
    setConfirmed({});
    setExpanded(false);
    setAsBlock(false);
    setBlockName("");
    setBlockStart("recorded");
    setCaptions(Object.fromEntries(review.checkpoints.map((entry) => [entry.id, entry.caption])));
  }, [review]);

  if (review === null) return null;

  return (
    <section className="panel" role="dialog" aria-label="Save Step" aria-modal="true">
      <div className="panel-head">
        <h2 id="save-step-heading">Save Step {review.number}</h2>
        <span className="muted" id="save-step-summary">
          {summarise(review)}
        </span>
      </div>

      <button
        type="button"
        className="secondary"
        aria-expanded={expanded}
        onClick={() => setExpanded((open) => !open)}
      >
        {expanded ? "Hide operations" : "Show operations"}
      </button>
      {expanded && (
        <ol className="recorded-list" id="save-step-operations">
          {review.operations.map((operation, index) => (
            <li key={`${operation.kind}-${index}`}>{operation.instruction}</li>
          ))}
        </ol>
      )}

      <div className="field">
        <label htmlFor="step-instruction">Instruction</label>
        <input
          id="step-instruction"
          type="text"
          autoComplete="off"
          value={text}
          onChange={(event) => setText(event.target.value)}
        />
      </div>
      <div className="field">
        <label htmlFor="step-expected">Expected result</label>
        <input
          id="step-expected"
          type="text"
          autoComplete="off"
          value={expected}
          onChange={(event) => setExpected(event.target.value)}
        />
      </div>

      {review.checkpoints.map((checkpoint) => (
        <div className="field" key={checkpoint.id}>
          <label htmlFor={`caption-${checkpoint.id}`}>Evidence caption</label>
          <input
            id={`caption-${checkpoint.id}`}
            type="text"
            autoComplete="off"
            value={captions[checkpoint.id] ?? ""}
            onChange={(event) =>
              setCaptions((current) => ({ ...current, [checkpoint.id]: event.target.value }))
            }
          />
        </div>
      ))}

      {review.values.length > 0 && (
        <>
          <table className="grid" aria-label="Test data in this step">
            <caption className="muted">
              Confirmed test data travels with the case. Anything left unconfirmed keeps
              its marker and loses its text.
            </caption>
            <thead>
              <tr>
                <th scope="col">Save as test data</th>
                <th scope="col">Field</th>
                <th scope="col">Value</th>
              </tr>
            </thead>
            <tbody>
              {review.values.map((proposal) => (
                <tr key={proposal.sequence}>
                  <td>
                    <input
                      type="checkbox"
                      aria-label={`Save ${proposal.field} as test data`}
                      checked={confirmed[proposal.sequence] === true}
                      onChange={(event) =>
                        setConfirmed((current) => ({
                          ...current,
                          [proposal.sequence]: event.target.checked,
                        }))
                      }
                    />
                  </td>
                  <td>{proposal.field}</td>
                  <td>{proposal.value}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}

      {props.kind === "case" && (
        <>
          <div className="field">
            <label htmlFor="save-as-block">Save as Block</label>
            <input
              id="save-as-block"
              type="checkbox"
              checked={asBlock}
              onChange={(event) => setAsBlock(event.target.checked)}
            />
          </div>
          {asBlock && (
            <>
              <div className="field">
                <label htmlFor="block-name">Block name</label>
                <input
                  id="block-name"
                  type="text"
                  autoComplete="off"
                  value={blockName}
                  onChange={(event) => setBlockName(event.target.value)}
                />
              </div>
              <div className="field">
                <label htmlFor="block-start">Start</label>
                <select
                  id="block-start"
                  value={blockStart}
                  onChange={(event) =>
                    setBlockStart(event.target.value as "recorded" | "current")
                  }
                >
                  <option value="recorded">Open the recorded page</option>
                  <option value="current">Start on current page</option>
                </select>
              </div>
            </>
          )}
        </>
      )}

      <div className="actions">
        <button type="button" className="secondary" id="cancel-save-step" onClick={props.onCancel}>
          Cancel
        </button>
        <button
          type="button"
          id="confirm-save-step"
          disabled={props.busy || text.trim() === "" || (asBlock && blockName.trim() === "")}
          onClick={() =>
            props.onConfirm({
              text: text.trim(),
              expectedResult: expected.trim(),
              captions,
              confirmedValues: review.values
                .filter((proposal) => confirmed[proposal.sequence] === true)
                .map((proposal) => proposal.sequence),
              ...(asBlock ? { block: { name: blockName.trim(), start: blockStart } } : {}),
            })
          }
        >
          Save Step
        </button>
      </div>
      <p className="muted" id="save-step-note">
        Cancel keeps every operation and carries on recording.
      </p>
    </section>
  );
}
