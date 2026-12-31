import type { CheckScreen } from "@atomy/core";
import { CheckField, SelectField, TextField, useAct } from "../form";

export function Check({ screen }: { screen: CheckScreen }) {
  const act = useAct();
  return (
    <>
      <div className="split">
        <strong className="grow">{screen.targetName}</strong>
        <span className={screen.matchCount === 1 ? "badge good" : "badge bad"}>
          {screen.matchCount} {screen.matchCount === 1 ? "match" : "matches"}
        </span>
      </div>
      {screen.targetTitle !== screen.targetName && <p className="small">{screen.targetTitle}</p>}
      <div className="cols">
        <SelectField label="Property" field="property" value={screen.property} choices={screen.properties} />
        <SelectField label="Comparison" field="operator" value={screen.operator} choices={screen.operators} />
      </div>
      {screen.expectedLabel !== null && (
        <TextField label={screen.expectedLabel} field="expected" value={screen.expected} />
      )}
      {screen.options !== null && (
        <fieldset>
          <legend>Expected options</legend>
          {screen.options.map((option, index) => (
            <CheckField key={index} label={option.label} field={`option:${index}`} value={option.checked} />
          ))}
          <hr />
          <CheckField label="Require matching order" field="requireOrder" value={screen.requireOrder} />
        </fieldset>
      )}
      {screen.refinements.length > 0 && (
        <SelectField
          label="Look inside"
          field="within"
          value={screen.within}
          choices={[{ value: "", label: "Whole page" }, ...screen.refinements]}
        />
      )}
      <div className="stack picture">
        <CheckField label="Take a screenshot" field="screenshot" value={screen.screenshot.on} />
        {screen.screenshot.on && (
          <>
            <CheckField label="Full page" field="fullPage" value={screen.screenshot.fullPage} />
            <small>{screen.screenshot.note}</small>
          </>
        )}
      </div>
      {screen.problem !== null && (
        <p className="notice bad" role="alert">
          {screen.problem}
        </p>
      )}
      <hr />
      <div>
        <strong>{screen.instruction}</strong>
        <small>
          Timeout · {screen.timeoutSeconds} {screen.timeoutSeconds === "1" ? "second" : "seconds"}
        </small>
      </div>
      <details className="small">
        <summary>Edit wording and timeout</summary>
        <div className="stack">
          <TextField label="Instruction" field="instruction" value={screen.instruction} />
          <TextField label="Timeout in seconds" field="timeout" value={screen.timeoutSeconds} type="number" />
        </div>
      </details>
      {screen.savedValues && (
        <div className="stack">
          <hr />
          <span className="small">Fill this field instead</span>
          <div className="flex">
            <button type="button" onClick={() => act("use-saved")}>
              Use saved value
            </button>
            <button type="button" onClick={() => act("create-saved")}>
              Create saved value
            </button>
          </div>
        </div>
      )}
    </>
  );
}
