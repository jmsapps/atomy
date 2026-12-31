import type { RunStepMessage } from "@atomy/core";
import { useState, type ReactNode } from "react";
import { Dialog } from "../ui/Dialog.js";

export function screenshotUrl(runId: string, occurrence: string): string {
  return `/run-screenshot?${new URLSearchParams({ run: runId, occurrence })}`;
}

export function RunScreenshotDialog({ runId, steps, occurrence, onShow, onClose }: {
  runId: string;
  steps: readonly RunStepMessage[];
  occurrence: string;
  onShow(occurrence: string): void;
  onClose(): void;
}): ReactNode {
  const at = steps.findIndex((step) => step.occurrence === occurrence);
  const step = steps[at];
  if (step === undefined) return null;

  const show = (offset: number): void => {
    const next = steps[(at + offset + steps.length) % steps.length]?.occurrence;
    if (next !== undefined) onShow(next);
  };

  return (
    <Dialog title={step.instruction} size="picture" onClose={onClose}>
      <Picture
        key={occurrence}
        url={screenshotUrl(runId, occurrence)}
        description={`Screenshot: ${step.instruction}`}
      />
      <div className="cols">
        {step.expected !== undefined && <div><small>Expected</small><p className="multiline">{step.expected}</p></div>}
        {step.observed !== undefined && <div><small>Observed</small><p className="multiline">{step.observed}</p></div>}
      </div>
      <div className="split">
        <div className="flex">
          {steps.length > 1 && (
            <>
              <button type="button" className="secondary" onClick={() => show(-1)}>Previous</button>
              <button type="button" className="secondary" onClick={() => show(1)}>Next</button>
              <small role="status">{at + 1} of {steps.length}</small>
            </>
          )}
        </div>
        <button type="button" data-autofocus onClick={onClose}>Close</button>
      </div>
    </Dialog>
  );
}

function Picture({ url, description }: { url: string; description: string }): ReactNode {
  const [tall, setTall] = useState(false);
  const [missing, setMissing] = useState(false);
  if (missing) return <p className="error" role="alert">This screenshot could not be opened.</p>;
  return (
    <div className={`picture-frame${tall ? " tall" : ""}`} tabIndex={tall ? 0 : undefined}>
      <img
        src={url}
        alt={description}
        onLoad={({ currentTarget }) => setTall(currentTarget.naturalHeight > currentTarget.naturalWidth)}
        onError={() => setMissing(true)}
      />
    </div>
  );
}
