import { generatedInstruction, instructionFor, type SetupPreviewEvent, type Step } from "@atomy/core";
import type { ReactNode } from "react";
import type { CaseEditing } from "../manager/useCaseEditing.js";
import { listed } from "../workspace/ConnectValuesForm.js";
import { stepLabel } from "./labels.js";

const VERBS = {
  before: "Record before",
  after: "Record after",
  replace: "Record over",
  append: "Record at the end",
} as const;

function placeOf(editing: CaseEditing): string {
  const place = editing.recordingAt;
  if (place === null) return "this step";
  const { steps } = editing.workspace;
  const step = steps.find((entry) => entry.instruction.id === place.instructionId);
  return place.boundary === "replace" || step === undefined
    ? stepLabel(steps, place.stepId).toLowerCase()
    : `step ${step.number}`;
}

function RunsFirst({ setup, repeats }: { setup: readonly string[]; repeats: readonly string[] }): ReactNode {
  return (
    <>
      {setup.length > 0 && (
        <ol aria-label="Runs first">
          {setup.map((instruction, at) => <li key={`${instruction}-${at}`}>{instruction}</li>)}
        </ol>
      )}
      {repeats.length > 0 && (
        <p className="notice warn" role="status" id="setup-warning">
          This submits again: {repeats.join(" ")}
        </p>
      )}
    </>
  );
}

export function SetupPane({ editing, busy }: { editing: CaseEditing; busy: boolean }): ReactNode {
  const setup = editing.setup!;
  return (
    <section className="sheet pad stack" id="setup" aria-labelledby="setup-heading">
      <h2 id="setup-heading">{VERBS[setup.boundary]} {placeOf(editing)}</h2>
      <p id="setup-note">
        {setup.setup.length === 0
          ? "Recording starts at the beginning of the case."
          : "Atomy runs these steps first to reach the right page, then starts recording."}
      </p>
      <RunsFirst setup={setup.setup} repeats={setup.repeats} />
      {(setup.asksFor.length > 0 || setup.unlocks) && (
        <p className="notice" id="setup-values">
          {setup.unlocks
            ? "The browser asks you to unlock your saved values first."
            : `The browser asks you to connect ${listed(setup.asksFor)} first.`}
        </p>
      )}
      {setup.blockers.length > 0 && (
        <p className="error" role="alert" id="setup-blocked">
          {setup.blockers.map((blocker) => blocker.detail).join(" ")}
        </p>
      )}
      <div className="split">
        <button type="button" className="ghost" id="cancel-setup" onClick={editing.cancelRecording}>Cancel</button>
        <button
          type="button"
          id="start-prepared-recording"
          disabled={busy || setup.blockers.length > 0}
          onClick={editing.startRecording}
        >
          Start recording
        </button>
      </div>
    </section>
  );
}

export function RecordingPane({ editing, busy }: { editing: CaseEditing; busy: boolean }): ReactNode {
  const { recorder, recordingAt } = editing;
  const insertion = recorder?.insertion ?? null;
  return (
    <section className="sheet pad stack" id="recording-here" aria-labelledby="recording-here-heading">
      <h2 id="recording-here-heading">
        {recorder?.preparing === true ? "Getting the page ready" : "Recording in the browser"}
      </h2>
      <p>
        {recordingAt?.boundary === "replace"
          ? `Do the new version of ${placeOf(editing)} in the browser, then choose Stop.`
          : `Your new steps go ${recordingAt?.boundary} ${placeOf(editing)} when you choose Stop.`}
      </p>
      {insertion !== null && (
        <div className="notice bad" role="alert" id="insertion-stopped">
          <strong>Could not reach the right page.</strong>
          <p>{insertion.instruction} {insertion.reason}</p>
          <p>Put the page right yourself in the browser, then resume.</p>
        </div>
      )}
      <div className="split">
        <button type="button" className="ghost" disabled={busy} onClick={editing.cancelRecording}>Cancel recording</button>
      </div>
    </section>
  );
}

export function ReplacementPane({ editing }: { editing: CaseEditing }): ReactNode {
  const original = editing.workspace.steps
    .flatMap((step) => step.operations)
    .find((operation) => operation.id === editing.recordingAt?.stepId);
  const usable = editing.replacement ?? [];
  return (
    <section className="sheet pad stack" id="replacement" aria-labelledby="replacement-heading">
      <h2 id="replacement-heading">Replace {placeOf(editing)}?</h2>
      <div>
        <strong>Original</strong>
        <p id="replace-original">{original === undefined ? "" : instructionFor(original)}</p>
      </div>
      <div>
        <strong>New</strong>
        {usable.length === 0 ? (
          <p>No replacement actions were captured.</p>
        ) : (
          <ol aria-label="Proposed steps">
            {usable.map((step, at) => (
              <li key={at}>{generatedInstruction({ id: `${at}`, enabled: true, ...step.recorded } as Step)}</li>
            ))}
          </ol>
        )}
      </div>
      <div className="split">
        <button type="button" className="ghost" id="cancel-replacement" onClick={editing.cancelRecording}>
          Keep original
        </button>
        <button type="button" id="accept-replacement" disabled={usable.length === 0} onClick={editing.acceptReplacement}>
          Replace
        </button>
      </div>
    </section>
  );
}

export function RecoveredPane({ editing, busy }: { editing: CaseEditing; busy: boolean }): ReactNode {
  const recovered = editing.recovered!;
  const label = recovered.stepId === null ? "" : stepLabel(editing.workspace.steps, recovered.stepId).toLowerCase();
  return (
    <section className="sheet pad stack" id="recovered-edit" aria-labelledby="recovered-heading">
      <h2 id="recovered-heading">Your recording was interrupted</h2>
      <p>
        You were recording {recovered.boundary === "replace" ? "over" : recovered.boundary} {label}. The case has not
        changed.
      </p>
      {recovered.instructions.length > 0 && (
        <ol aria-label="Steps you had recorded">
          {recovered.instructions.map((text, at) => <li key={`${text}-${at}`}>{text}</li>)}
        </ol>
      )}
      {recovered.sharedBlock && <p>To record it again, open the shared block from this case.</p>}
      <div className="split">
        <button type="button" className="ghost" id="discard-recovered" disabled={busy} onClick={editing.discardRecovered}>
          Discard it
        </button>
        {!recovered.sharedBlock && (
          <button type="button" id="prepare-recovered" disabled={busy} onClick={editing.prepareRecovered}>
            Record it again
          </button>
        )}
      </div>
    </section>
  );
}

export function RangePane({ label, preview, onRun, onCancel }: {
  label: string;
  preview: SetupPreviewEvent | null;
  onRun(): void;
  onCancel(): void;
}): ReactNode {
  return (
    <section className="sheet pad stack" id="range" aria-labelledby="range-heading">
      <h2 id="range-heading">Run to {label.toLowerCase()}</h2>
      <p id="range-note">Runs the case from the start and stops here. A partial run cannot pass the case.</p>
      <RunsFirst setup={preview?.setup ?? []} repeats={preview?.repeats ?? []} />
      <div className="split">
        <button type="button" className="ghost" id="cancel-range" onClick={onCancel}>Cancel</button>
        <button type="button" id="run-range" disabled={preview === null} onClick={onRun}>Run</button>
      </div>
    </section>
  );
}
