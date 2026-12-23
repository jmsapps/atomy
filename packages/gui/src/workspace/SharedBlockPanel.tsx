import type { BlockReviewCaseMessage, BlockReviewEvent } from "@atomy/core";
import { useState, type ReactNode } from "react";

function countText(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

export function SharedBlockPanel({
  name,
  review,
  error,
  canSave,
  onSave,
  onConfirm,
  onCancelReview,
  onClose,
}: {
  name: string;
  review: BlockReviewEvent | null;
  error: string;
  canSave: boolean;
  onSave: () => void;
  onConfirm: (token: string) => void;
  onCancelReview: () => void;
  onClose: () => void;
}): ReactNode {
  const [showAffected, setShowAffected] = useState(false);

  const caseRow = (entry: BlockReviewCaseMessage, policy: string): ReactNode => (
    <li key={entry.caseUuid}>
      {`${entry.tcid} · ${entry.name} · ${policy}`}
      {entry.problem !== null && <span className="error">{` — ${entry.problem}`}</span>}
    </li>
  );
  const broken = review?.following.filter((entry) => entry.problem !== null).length ?? 0;

  return (
    <section className="panel" aria-labelledby="shared-block-heading">
      <div className="panel-head">
        <h2 id="shared-block-heading">{`Editing shared block · ${name}`}</h2>
      </div>
      <p className="muted">
        Changes here reach every case that follows this block. Your case draft is kept as you left it.
      </p>
      {error !== "" && (
        <p className="error" role="alert" id="shared-block-error">
          {error}
        </p>
      )}
      <div className="actions">
        <button id="save-shared-block" type="button" disabled={!canSave} onClick={onSave}>
          Save block
        </button>
        <button id="close-shared-block" type="button" className="secondary" onClick={onClose}>
          Back to the case
        </button>
      </div>

      {review !== null && (
        <div role="dialog" aria-labelledby="block-review-heading" id="block-review">
          <h3 id="block-review-heading">{`Save changes to ${name}?`}</h3>
          <p id="block-review-following">
            {`${countText(review.following.length, "case follows", "cases follow")} the latest version and will use this change.`}
          </p>
          <p id="block-review-pinned">
            {`${countText(review.pinned.length, "case is", "cases are")} pinned to an earlier version.`}
          </p>
          {broken > 0 && (
            <p className="error" role="alert" id="block-review-problems">
              {`${countText(broken, "following case needs", "following cases need")} attention after this change.`}
            </p>
          )}
          {showAffected && (
            <ul id="block-review-cases">
              {review.following.map((entry) => caseRow(entry, "follows latest"))}
              {review.pinned.map((entry) => caseRow(entry, "pinned"))}
            </ul>
          )}
          <div className="actions">
            <button type="button" className="secondary" onClick={() => setShowAffected(!showAffected)}>
              View affected cases
            </button>
            <button type="button" className="secondary" onClick={onCancelReview}>
              Cancel
            </button>
            <button id="confirm-shared-block" type="button" onClick={() => onConfirm(review.token)}>
              Save
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
