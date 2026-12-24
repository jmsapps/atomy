import type { FramingScreen } from "@atomy/core";
import { CheckField, SelectField, TextField, useAct } from "../form";

export function Framing({ screen }: { screen: FramingScreen }) {
  const act = useAct();
  return (
    <>
      {screen.thumbnail !== null && <img className="preview" src={screen.thumbnail} alt="Captured screenshot" />}
      <TextField label="Caption" field="caption" value={screen.caption} />
      <SelectField
        label="Area"
        field="area"
        value={screen.area}
        choices={[
          { value: "viewport", label: "Current viewport" },
          { value: "fullPage", label: "Full page" },
        ]}
      />
      {screen.landmarks.length > 0 && (
        <details className="small">
          <summary>Elements used to line up the page ({screen.landmarks.filter((entry) => !entry.removed).length})</summary>
          <div className="stack">
            {screen.landmarks.map((landmark, index) => (
              <div className="landmark" key={index}>
                <CheckField label={landmark.name} field={`included:${index}`} value={!landmark.removed} />
                {!landmark.removed && (
                  <CheckField label="Must be visible" field={`required:${index}`} value={landmark.required} />
                )}
              </div>
            ))}
          </div>
        </details>
      )}
      <div className="flex">
        <button type="button" onClick={() => act("retake")}>
          Retake
        </button>
        <button type="button" className="ghost danger" onClick={() => act("remove")}>
          Remove screenshot
        </button>
      </div>
    </>
  );
}
