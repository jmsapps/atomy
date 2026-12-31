import type { BlockReviewCaseMessage, BlockReviewEvent } from "@atomy/core";
import { useState, type ReactNode } from "react";
import { Dialog } from "../ui/Dialog.js";

function counted(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

export function BlockReviewDialog({ name, review, busy, onCancel, onConfirm }: {
  name: string;
  review: BlockReviewEvent;
  busy: boolean;
  onCancel(): void;
  onConfirm(token: string): void;
}): ReactNode {
  const [showing, setShowing] = useState(false);
  const { following, pinned } = review;
  const broken = following.filter((entry) => entry.problem !== null).length;
  const rowsOf = (entries: readonly BlockReviewCaseMessage[], policy: string): ReactNode =>
    entries.map((entry) => (
      <li key={entry.caseUuid}>
        <span className="id">{entry.tcid}</span>
        <span className="grow">
          {entry.name}
          <small>{policy}</small>
          {entry.problem !== null && <small className="error">{entry.problem}</small>}
        </span>
      </li>
    ));

  return (
    <Dialog title={`Save changes to ${name}?`} onClose={onCancel}>
      <div className="stack" id="block-review">
        <p id="block-review-following">
          {following.length === 0
            ? "No case uses the latest version of this block."
            : `${counted(following.length, "case uses", "cases use")} this block and will change.`}
        </p>
        {pinned.length > 0 && (
          <p id="block-review-pinned">
            {counted(pinned.length, "case stays", "cases stay")} on an earlier version.
          </p>
        )}
        {broken > 0 && (
          <p className="error" role="alert" id="block-review-problems">
            {counted(broken, "case needs", "cases need")} attention after this change.
          </p>
        )}
        {following.length + pinned.length > 0 && (
          <button type="button" className="link" aria-expanded={showing} onClick={() => setShowing(!showing)}>
            {showing ? "Hide affected cases" : "View affected cases"}
          </button>
        )}
        {showing && (
          <ul className="members" id="block-review-cases">
            {rowsOf(following, "Will change")}
            {rowsOf(pinned, "Stays as it is")}
          </ul>
        )}
        <div className="split">
          <button type="button" className="ghost" onClick={onCancel}>Cancel</button>
          <button type="button" id="confirm-shared-block" disabled={busy} onClick={() => onConfirm(review.token)}>
            Save block
          </button>
        </div>
      </div>
    </Dialog>
  );
}
