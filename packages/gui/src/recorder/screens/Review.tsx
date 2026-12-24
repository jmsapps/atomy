import type { ReviewScreen } from "@atomy/core";
import { SelectField, TextField, useAct } from "../form";
import { Icon } from "../Icon";
import { startChoices } from "./start";
import { StepSummary } from "./StepSummary";

export function Review({ screen, failed }: { screen: ReviewScreen; failed: boolean }) {
  const act = useAct();
  const isCase = screen.kind === "case";
  return (
    <>
      <TextField label={isCase ? "Case name" : "Block name"} field="name" value={screen.name} />
      {isCase ? (
        <>
          <div className="cols">
            <TextField label="Case ID" field="tcid" value={screen.tcid} />
            <SelectField label="Group" field="group" value={screen.group} choices={screen.groups} />
          </div>
          {screen.group === "new" && <TextField label="New group" field="newGroup" value={screen.newGroup} />}
        </>
      ) : (
        <SelectField label="Start" field="start" value={screen.start} choices={startChoices(screen.canOpenRecorded)} />
      )}
      {screen.remedy !== null && (
        <p className="notice bad" role="alert">
          {isCase ? screen.tcid.trim() : screen.name.trim()} is in use.{" "}
          <button type="button" className="link" onClick={() => act("remedy")}>
            Use {screen.remedy}
          </button>
        </p>
      )}
      {screen.blockers.map((blocker, index) => (
        <p className="notice bad" key={index}>
          Step {blocker.step + 1} · {blocker.text}{" "}
          <button type="button" className="link" onClick={() => act("edit-step", blocker.step)}>
            Fix step {blocker.step + 1}
          </button>
        </p>
      ))}
      {screen.missing !== null && !failed && <p className="notice warn">{screen.missing}</p>}
      {(!isCase || screen.canUndo || screen.canRedo) && (
        <div className="split">
          <h3>
            {screen.steps.length} {screen.steps.length === 1 ? "step" : "steps"}
          </h3>
          {(screen.canUndo || screen.canRedo) && (
            <div className="flex tight">
              <button
                type="button"
                className="ghost compact"
                aria-label="Undo"
                disabled={!screen.canUndo}
                onClick={() => act("undo")}
              >
                <Icon name="undo" />
              </button>
              <button
                type="button"
                className="ghost compact"
                aria-label="Redo"
                disabled={!screen.canRedo}
                onClick={() => act("redo")}
              >
                <Icon name="redo" />
              </button>
            </div>
          )}
        </div>
      )}
      {screen.steps.map((step) => (
        <StepSummary key={step.index} step={step} />
      ))}
      {screen.ready !== null && (
        <strong className="notice good" role="status">
          {screen.ready}
        </strong>
      )}
      {screen.confirmingDiscard && (
        <div className="notice bad stack" role="alert">
          <span>Discard this recording? It cannot be recovered.</span>
          <div className="flex">
            <button type="button" onClick={() => act("keep")}>
              Keep it
            </button>
            <button type="button" className="danger" onClick={() => act("discard")}>
              Discard recording
            </button>
          </div>
        </div>
      )}
    </>
  );
}
