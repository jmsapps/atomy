import type { DataScreen } from "@atomy/core";
import { TextField, useAct } from "../form";

export function Data({ screen }: { screen: DataScreen }) {
  const act = useAct();
  return (
    <>
      <p className="notice warn">
        Decide how to use {screen.values.length === 1 ? "this value" : "these values"} before saving the step.
      </p>
      {screen.values.map((entry) => (
        <div className="stack value" key={entry.key}>
          <TextField label={entry.field} field={`value:${entry.key}`} value={entry.value} />
          <div className="flex">
            <button
              type="button"
              aria-expanded={entry.binding}
              onClick={() => act("use-saved", entry.key)}
            >
              Use saved value
            </button>
            <button type="button" className="ghost danger" onClick={() => act("discard", entry.key)}>
              Discard this edit
            </button>
          </div>
          {entry.binding && (
            <div className="choices" role="group" aria-label={`Saved values for ${entry.field}`}>
              {screen.savedValues.length === 0 && <small>No saved values for this site yet.</small>}
              {screen.savedValues.map((choice) => (
                <button type="button" key={choice.value} onClick={() => act("bind", choice.value)}>
                  {choice.label}
                </button>
              ))}
            </div>
          )}
        </div>
      ))}
      <small>Test data travels with the case.</small>
    </>
  );
}
