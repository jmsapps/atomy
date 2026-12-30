import type { ReactNode } from "react";
import type { CollectionReview, ImportedReview } from "../manager/useRuns.js";
import { Dialog } from "../ui/Dialog.js";
import { caseCount } from "./CasesPage.js";

export function RunReview({ review, busy, running, missingValues, onApprove, onLaunch, onClose }: {
  review: CollectionReview;
  busy: boolean;
  running: boolean;
  missingValues: ReactNode;
  onApprove(): void;
  onLaunch(saveDrafts: boolean): void;
  onClose(): void;
}): ReactNode {
  const { environment, members, problems, approvals, missing, caseCount: cases, rowCount } = review.preview;
  const drafts = members.some((member) => member.hasDraft);
  const blocked = busy || running || problems.length > 0 || cases === 0;

  if (missing.length > 0) {
    return (
      <Dialog title="Before this run" size="wide" onClose={onClose}>{missingValues}</Dialog>
    );
  }

  return (
    <Dialog title={cases === 1 ? "Review run" : "Review selection"} size="wide" onClose={onClose}>
      <div className="stack" aria-label="Run review">
        <p>
          <strong>{caseCount(cases)}</strong>
          {rowCount !== cases && ` · ${rowCount} data rows`}
          {` · ${environment.name} · ${environment.baseUrl}`}
        </p>
        {problems.map((problem) => <p className="error" role="alert" key={problem}>{problem}</p>)}
        <ul className="members">
          {members.map((member) => (
            <li key={member.caseUuid}>
              <span className="id">{member.tcid}</span>
              <span className="grow">
                {member.name}
                {approvals.length === 0 && member.blockers.map((blocker) => (
                  <small className="error" key={blocker}>{blocker}</small>
                ))}
              </span>
              <small>{member.groupName}{member.rows > 1 && ` · ${member.rows} rows`}</small>
              {member.hasDraft && <span className="badge warn">Unsaved edits</span>}
            </li>
          ))}
        </ul>
        {approvals.length > 0 && (
          <div className="notice warn stack">
            <strong>Imported cases need your approval before they run.</strong>
            {approvals.map((approval) => (
              <p key={approval.origin}>{approval.tcids.join(", ")} will run against {approval.origin}</p>
            ))}
            <button type="button" disabled={busy} onClick={onApprove}>Approve these destinations</button>
          </div>
        )}
        {drafts && <small>Save your edits first, or run each case as it was last saved.</small>}
        <hr />
        <div className="split">
          <button type="button" className="ghost" onClick={onClose}>Back</button>
          <div className="flex">
            <button
              type="button"
              className={drafts ? "secondary" : ""}
              disabled={blocked || approvals.length > 0}
              onClick={() => onLaunch(false)}
            >
              {drafts ? "Run saved revisions" : cases === 1 ? "Run" : "Run selected"}
            </button>
            {drafts && (
              <button type="button" disabled={blocked || approvals.length > 0} onClick={() => onLaunch(true)}>
                Save and run
              </button>
            )}
          </div>
        </div>
      </div>
    </Dialog>
  );
}

export function ImportedRunReview({ review, onApprove, onClose }: {
  review: ImportedReview;
  onApprove(): void;
  onClose(): void;
}): ReactNode {
  return (
    <Dialog title={`Run imported case ${review.target.tcid}?`} onClose={onClose}>
      <div className="stack">
        <p>It will run against {review.origin}.</p>
        {review.mappings.length > 0 && (
          <>
            <p>These fields will be filled with your saved values:</p>
            <ul className="members">
              {review.mappings.map(({ field }) => <li key={field}>{field}</li>)}
            </ul>
          </>
        )}
        <div className="split">
          <button type="button" className="ghost" onClick={onClose}>Cancel</button>
          <button type="button" onClick={onApprove}>Approve and run</button>
        </div>
      </div>
    </Dialog>
  );
}
