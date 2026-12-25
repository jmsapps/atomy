import type { ScreenshotCheckpoint } from "@atomy/core";
import { useState, type ReactNode } from "react";

export function FramingReview({ checkpoint, token, canRecapture, onChange, onRecapture }: {
  checkpoint: ScreenshotCheckpoint;
  token: string;
  canRecapture: boolean;
  onChange(checkpoint: ScreenshotCheckpoint): void;
  onRecapture(): Promise<boolean>;
}): ReactNode {
  const [missing, setMissing] = useState(false);
  const [taken, setTaken] = useState(0);
  const { landmarks } = checkpoint;
  const change = (at: number, landmark: Partial<(typeof landmarks)[number]>): void =>
    onChange({
      ...checkpoint,
      landmarks: landmarks.map((entry, index) => (index === at ? { ...entry, ...landmark } : entry)),
    });

  const recapture = async (): Promise<void> => {
    if (!(await onRecapture())) return;
    setMissing(false);
    setTaken((count) => count + 1);
  };

  return (
    <details className="more" id="landmark-review">
      <summary>Framing</summary>
      <div className="stack">
        {!missing && (
          <img
            id="checkpoint-preview"
            key={`${checkpoint.id} ${taken}`}
            alt={`Preview of ${checkpoint.caption}`}
            src={`/preview/${checkpoint.id}?token=${encodeURIComponent(token)}&taken=${taken}`}
            onError={() => setMissing(true)}
          />
        )}
        <small id="landmark-count">
          {landmarks.length === 0
            ? "Nothing on the page marks this view."
            : "A replay frames the page around the items marked Must show."}
        </small>
        {landmarks.length > 0 && (
          <table className="grid" aria-label="Detected landmarks">
            <thead>
              <tr>
                <th scope="col">On the page</th>
                <th scope="col">Must show</th>
                <th scope="col">Ignore</th>
              </tr>
            </thead>
            <tbody>
              {landmarks.map((landmark, at) => (
                <tr key={`${landmark.target.name ?? ""}-${at}`}>
                  <td>
                    {landmark.target.name}
                    {landmark.fixed && " (fixed)"}
                  </td>
                  <td>
                    <input
                      type="checkbox"
                      aria-label={`Require ${landmark.target.name}`}
                      checked={landmark.required}
                      onChange={(event) => change(at, { required: event.target.checked })}
                    />
                  </td>
                  <td>
                    <input
                      type="checkbox"
                      aria-label={`Remove ${landmark.target.name}`}
                      checked={landmark.removed}
                      onChange={(event) => change(at, { removed: event.target.checked })}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <button
          type="button"
          className="secondary"
          id="recapture"
          disabled={!canRecapture}
          title={canRecapture ? undefined : "Open the browser at this page first."}
          onClick={() => void recapture()}
        >
          {missing ? "Take it now" : "Take it again"}
        </button>
      </div>
    </details>
  );
}
