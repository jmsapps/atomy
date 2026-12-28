import type { OperationView } from "@atomy/core";
import { useAct, SelectField } from "../form";
import { Icon } from "../Icon";

export function OperationIssue({ operation, label }: { operation: OperationView; label?: string }) {
  const act = useAct();
  if (operation.issue === null) return null;
  return (
    <div className="notice bad stack">
      <span>
        {label !== undefined && <strong>{label} · </strong>}
        {operation.issue}
      </span>
      {operation.refinements.length > 0 && (
        <SelectField
          label="Look inside"
          field={`refine:${operation.key}`}
          value=""
          choices={[{ value: "", label: "Choose an area" }, ...operation.refinements]}
        />
      )}
      <button type="button" className="danger" onClick={() => act("discard-operation", operation.key)}>
        Discard this operation
      </button>
    </div>
  );
}

export function ValueSourceNote({ operation }: { operation: OperationView }) {
  const act = useAct();
  switch (operation.source?.kind) {
    case "test-data":
      return <small className="source">Test data · {operation.source.value}</small>;
    case "vault":
      return <small className="source saved">From your vault · {operation.source.name}</small>;
    case "unsaved":
      return (
        <small className="source issue">
          Not saved yet ·{" "}
          <button type="button" className="link" onClick={() => act("save-typed", operation.key)}>
            Save to vault
          </button>
        </small>
      );
    default:
      return null;
  }
}

export function ScreenshotNote({ operation }: { operation: OperationView }) {
  const act = useAct();
  if (!operation.screenshot) return null;
  return (
    <small className="source">
      With a screenshot ·{" "}
      <button
        type="button"
        className="link"
        aria-label={`Remove screenshot from ${operation.text}`}
        onClick={() => act("remove-screenshot", operation.key)}
      >
        Remove
      </button>
    </small>
  );
}

export function OperationList({ operations }: { operations: readonly OperationView[] }) {
  const act = useAct();
  return (
    <ol className="operations">
      {operations.map((operation, index) => (
        <li key={operation.key}>
          <span className="number">{index + 1}</span>
          <span className="grow">
            {operation.text}
            <ValueSourceNote operation={operation} />
            <ScreenshotNote operation={operation} />
            {operation.issue !== null && <small className="issue">{operation.issue}</small>}
          </span>
          <button
            type="button"
            className="ghost compact"
            aria-label={`Discard ${operation.text}`}
            onClick={() => act("discard-operation", operation.key)}
          >
            <Icon name="close" />
          </button>
        </li>
      ))}
    </ol>
  );
}
