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

export function OperationList({ operations }: { operations: readonly OperationView[] }) {
  const act = useAct();
  return (
    <ol className="operations">
      {operations.map((operation, index) => (
        <li key={operation.key}>
          <span className="number">{index + 1}</span>
          <span className="grow">
            {operation.text}
            {operation.issue !== null && <small className="issue">{operation.issue}</small>}
          </span>
          {operation.kind === "screenshot" && (
            <button type="button" className="ghost compact" onClick={() => act("framing", operation.key)}>
              Framing
            </button>
          )}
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
