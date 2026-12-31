import type { StepSummaryView } from "@atomy/core";
import { useAct } from "../form";

export function StepSummary({ step }: { step: StepSummaryView }) {
  const act = useAct();
  const number = step.index + 1;
  return (
    <div className="summary">
      <div className="split top">
        <details>
          <summary>
            {number} · {step.text}
          </summary>
          <ol className="recorded">
            {step.operations.map((operation) => (
              <li key={operation.key}>{operation.text}</li>
            ))}
          </ol>
        </details>
        <button
          type="button"
          className="link"
          aria-label={`Edit step ${number}`}
          onClick={() => act("edit-step", step.index)}
        >
          Edit
        </button>
      </div>
      {step.expected !== "" && <div>Expected · {step.expected}</div>}
      {step.evidence !== "" && <small>Screenshot · {step.evidence}</small>}
      {step.block !== null && <small>Block · {step.block}</small>}
    </div>
  );
}
