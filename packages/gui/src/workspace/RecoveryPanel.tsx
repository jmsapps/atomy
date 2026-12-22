import type { RecoverableRecording } from "@atomy/core";
import type { ReactNode } from "react";

export interface RecoveryPanelProps {
  readonly recordings: readonly RecoverableRecording[];
  readonly checkpointError: string;
  readonly busy: boolean;
  onRecover(sessionId: string): void;
  onDiscard(sessionId: string): void;
}

export function RecoveryPanel(props: RecoveryPanelProps): ReactNode {
  if (props.recordings.length === 0 && props.checkpointError === "") return null;

  return (
    <section className="panel" role="region" aria-label="Recovered recordings">
      <div className="panel-head">
        <h2 id="recovery-heading">Recovered recordings</h2>
      </div>

      {props.checkpointError !== "" && (
        <p className="error" role="alert" id="checkpoint-failed">
          This step could not be checkpointed: {props.checkpointError} The recording is
          still here — save the step again to retry.
        </p>
      )}

      {props.recordings.map((recording) => (
        <div className="panel-notice" key={recording.sessionId}>
          <p>
            A {recording.kind} recording with {recording.instructions}{" "}
            {recording.instructions === 1 ? "confirmed step" : "confirmed steps"} is waiting
            from {recording.updatedAt}. Recovering it opens the review and runs nothing.
          </p>
          <div className="actions">
            <button
              type="button"
              disabled={props.busy}
              onClick={() => props.onRecover(recording.sessionId)}
            >
              Recover draft
            </button>
            <button
              type="button"
              className="secondary"
              disabled={props.busy}
              onClick={() => props.onDiscard(recording.sessionId)}
            >
              Discard
            </button>
          </div>
        </div>
      ))}
    </section>
  );
}
