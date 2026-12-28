import type { DockEdge, PanelView, PickModifier, RecoverableView, TimelineScreen } from "@atomy/core";
import { send } from "../channel";
import { useAct } from "../form";
import { OperationList } from "./Operations";
import { StepSummary } from "./StepSummary";

const MODIFIER_LABELS: Readonly<Record<PickModifier, string>> = {
  ctrlKey: "Ctrl + click",
  altKey: "Alt + click",
  metaKey: "Command + click",
};

const EDGE_LABELS: Readonly<Record<DockEdge, string>> = {
  top: "Top",
  right: "Right",
  bottom: "Bottom",
  left: "Left",
};

function RecorderOptions({ view }: { view: PanelView }) {
  return (
    <details className="small">
      <summary>Recorder options</summary>
      <div className="cols">
        <label>
          Strip position
          <select name="dock" value={view.dock} onChange={(event) => send({ type: "dock", edge: event.target.value as DockEdge })}>
            {Object.entries(EDGE_LABELS).map(([edge, label]) => (
              <option key={edge} value={edge}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label>
          Pick an element with
          <select
            name="pick-modifier"
            value={view.pickModifier}
            onChange={(event) => send({ type: "pick-modifier", modifier: event.target.value as PickModifier })}
          >
            {Object.entries(MODIFIER_LABELS).map(([modifier, label]) => (
              <option key={modifier} value={modifier}>
                {label}
              </option>
            ))}
          </select>
        </label>
      </div>
      <small>Alt + Shift + A moves to the recorder. Alt + Shift + P picks the focused element.</small>
    </details>
  );
}

export function Idle({ view, recordings }: { view: PanelView; recordings: readonly RecoverableView[] }) {
  const act = useAct();
  return (
    <>
      <p>Nothing is captured until you choose Record.</p>
      <label>
        Record as
        <select
          name="record-as"
          value={view.kind}
          onChange={(event) => send({ type: "set-kind", kind: event.target.value === "block" ? "block" : "case" })}
        >
          <option value="case">Case</option>
          <option value="block">Block</option>
        </select>
      </label>
      {recordings.length > 0 && <h3>Unsaved recordings</h3>}
      {recordings.map((recording) => (
        <div className="summary" key={recording.sessionId}>
          <strong>{recording.label}</strong>
          <small>{recording.detail}</small>
          <div className="flex">
            <button type="button" onClick={() => act("recover", recording.sessionId)}>
              Recover
            </button>
            <button type="button" className="ghost danger" onClick={() => act("forget", recording.sessionId)}>
              Discard
            </button>
          </div>
        </div>
      ))}
      <RecorderOptions view={view} />
    </>
  );
}

export function Timeline({ view, screen }: { view: PanelView; screen: TimelineScreen }) {
  const act = useAct();
  const paused = view.activity === "paused";
  return (
    <>
      <div className="flex tools">
        <button type="button" disabled={paused || !screen.canInsert} onClick={() => act("insert")}>
          Insert
        </button>
        <button type="button" disabled={paused} onClick={() => act("pick")}>
          Pick element
        </button>
        {!paused && (
          <button type="button" onClick={() => send({ type: "pause" })}>
            Pause
          </button>
        )}
      </div>
      {paused && screen.reason !== null && <p className="notice warn">{screen.reason}</p>}
      {screen.gap && (
        <p className="notice warn">The page was used while capture was off. Those interactions are not recorded.</p>
      )}
      <hr />
      {screen.steps.map((step) => (
        <StepSummary key={step.index} step={step} />
      ))}
      <h3>
        Step {screen.currentNumber} · {screen.operations.length === 0 ? "Not started" : "In progress"}
      </h3>
      {screen.operations.length === 0 ? (
        <small>{paused ? "Resume to record this step." : "Use the page. Your actions appear here."}</small>
      ) : (
        <OperationList operations={screen.operations} />
      )}
      <hr />
      {screen.confirmingCancel ? (
        <div className="notice bad stack" role="alert">
          <span>Cancel this recording? Everything recorded in it will be discarded.</span>
          <div className="flex">
            <button type="button" onClick={() => act("keep")}>
              Keep recording
            </button>
            <button type="button" className="danger" onClick={() => act("discard")}>
              Cancel recording
            </button>
          </div>
        </div>
      ) : (
        <button type="button" className="ghost danger start" onClick={() => act("cancel")}>
          Cancel recording
        </button>
      )}
      <RecorderOptions view={view} />
    </>
  );
}
