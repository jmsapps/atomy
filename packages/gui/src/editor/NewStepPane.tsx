import {
  defaultCheckpoint,
  draftErrors,
  generatedInstruction,
  newUuid,
  suggestedBindings,
  type BlockSummary,
  type CaseDraft,
  type CredentialEntry,
  type NewStep,
  type Step,
} from "@atomy/core";
import { useState, type ReactNode } from "react";
import type { Workspace } from "../workspace/useWorkspace.js";
import { OperationFields } from "./OperationFields.js";

const DEFAULT_CAPTION = "the current view";

function newScreenshot(): NewStep {
  return {
    kind: "screenshot",
    caption: DEFAULT_CAPTION,
    checkpoint: {
      ...defaultCheckpoint(newUuid(), DEFAULT_CAPTION),
      viewport: { width: 1280, height: 720 },
      landmarks: [],
      recordedScroll: { x: 0, y: 0 },
    },
  };
}

const UNFINISHED: Record<Step["kind"], string> = {
  action: "New action",
  assert: "New check",
  screenshot: "New screenshot",
  block: "Block",
  manual: "New step",
};

export type Placement = "before" | "after";

interface Pending {
  readonly key: number;
  readonly step: NewStep;
}

export function NewStepPane({ workspace, placement, blocks, values, reusable, busy, onExtract, onClose }: {
  workspace: Workspace;
  placement: Placement;
  blocks: readonly BlockSummary[];
  values: readonly CredentialEntry[];
  reusable: boolean;
  busy: boolean;
  onExtract(name: string, stepIds: readonly string[], draft: CaseDraft): void;
  onClose(): void;
}): ReactNode {
  const [anchor] = useState(workspace.selectedStep);
  const [pending, setPending] = useState<readonly Pending[]>([]);
  const [current, setCurrent] = useState<number | null>(null);
  const [text, setText] = useState("");
  const [expected, setExpected] = useState("");
  const [asBlock, setAsBlock] = useState(false);
  const [blockName, setBlockName] = useState("");

  const asStep = ({ key, step }: Pending): Step => ({ id: `new-${key}`, enabled: true, ...step }) as Step;
  const problemsOf = (entry: Pending) => {
    const draft = { ...workspace.draft, sections: [{ id: "new", name: "", steps: [asStep(entry)] }] };
    return draftErrors(draft).get(asStep(entry).id) ?? [];
  };
  const problem = pending.flatMap(problemsOf)[0]?.message;
  const suggested = problem === undefined ? pending.map((entry) => generatedInstruction(asStep(entry))).join(" ") : "";
  const taken = asBlock && blocks.some((block) => block.name.toLowerCase() === blockName.trim().toLowerCase());
  const ready =
    pending.length > 0 &&
    problem === undefined &&
    (!asBlock || (blockName.trim() !== "" && !taken));

  const add = (step: NewStep): void => {
    const key = (pending.at(-1)?.key ?? 0) + 1;
    setPending([...pending, { key, step }]);
    setCurrent(step.kind === "block" ? null : key);
  };

  const save = (): void => {
    const sectionId = anchor?.sectionId ?? workspace.draft.sections.at(-1)?.id ?? "steps";
    const steps = workspace.draft.sections.find((section) => section.id === sectionId)?.steps ?? [];
    const edge = placement === "before" ? anchor?.operations[0] : anchor?.operations.at(-1);
    const at = steps.findIndex((step) => step.id === edge?.id);
    const landed = workspace.insertNumberedStep(
      pending.map((entry) => entry.step),
      {
        sectionId,
        ...(at === -1 ? {} : { index: placement === "before" ? at : at + 1 }),
        ...(text.trim() === "" ? {} : { text: text.trim() }),
        ...(expected.trim() === "" ? {} : { expectedResult: expected.trim() }),
      },
    );
    if (asBlock) onExtract(blockName.trim(), landed.operationIds, landed.draft);
    onClose();
  };

  return (
    <section className="sheet pad stack" id="new-step" aria-labelledby="new-step-heading">
      <h2 id="new-step-heading">
        {anchor === undefined ? "New step" : `New step ${placement} step ${anchor.number}`}
      </h2>
      <div className="flex">
        <button
          type="button"
          className="secondary compact"
          onClick={() => add({ kind: "action", action: "click", target: { name: "" } })}
        >
          Add action
        </button>
        <button
          type="button"
          className="secondary compact"
          onClick={() => add({ kind: "assert", property: "visibility", operator: "visible", target: { name: "" } })}
        >
          Add check
        </button>
        <button
          type="button"
          className="secondary compact"
          onClick={() => add(newScreenshot())}
        >
          Add screenshot
        </button>
      </div>
      {reusable && blocks.length > 0 && (
        <label>
          Insert block
          <select
            value=""
            onChange={(event) => {
              const block = blocks.find((entry) => entry.uuid === event.target.value);
              if (block === undefined) return;
              add({
                kind: "block",
                blockRef: {
                  uuid: block.uuid,
                  revisionId: block.activeRevisionId,
                  id: block.id,
                  name: block.name,
                  follow: "latest",
                },
                bindings: suggestedBindings(block.inputs as Parameters<typeof suggestedBindings>[0]),
              });
            }}
          >
            <option value="">Choose a block…</option>
            {blocks.map((block) => <option key={block.uuid} value={block.uuid}>{block.name}</option>)}
          </select>
        </label>
      )}
      {pending.length > 0 && (
        <ol className="pending" aria-label="What this step does">
          {pending.map((entry, at) => {
            const step = asStep(entry);
            const unfinished = problemsOf(entry).length > 0;
            const change = (changes: Partial<Omit<Step, "id">>): void =>
              setPending(
                pending.map((other) =>
                  other.key === entry.key ? { ...other, step: { ...other.step, ...changes } as NewStep } : other,
                ),
              );
            return (
              <li key={entry.key} className="stack">
                <div className="split">
                  <button
                    type="button"
                    className="link"
                    aria-expanded={current === entry.key}
                    onClick={() => setCurrent(current === entry.key ? null : entry.key)}
                  >
                    {unfinished ? UNFINISHED[step.kind] : generatedInstruction(step)}
                  </button>
                  <button
                    type="button"
                    className="link danger"
                    aria-label={`Remove item ${at + 1}`}
                    onClick={() => setPending(pending.filter((other) => other.key !== entry.key))}
                  >
                    Remove
                  </button>
                </div>
                {current === entry.key && (
                  <>
                    {step.kind === "screenshot" && (
                      <label>
                        Evidence caption
                        <input
                          type="text"
                          value={step.caption ?? ""}
                          onChange={(event) => change({ caption: event.target.value })}
                        />
                      </label>
                    )}
                    <OperationFields
                      step={step}
                      steps={workspace.steps}
                      errors={[]}
                      values={values}
                      onChange={change}
                    />
                  </>
                )}
              </li>
            );
          })}
        </ol>
      )}
      {pending.length > 0 && (
        <>
          <label>
            Instruction
            <textarea rows={2} value={text} placeholder={suggested} onChange={(event) => setText(event.target.value)} />
          </label>
          <label>
            Expected result
            <textarea rows={2} value={expected} placeholder="Optional" onChange={(event) => setExpected(event.target.value)} />
          </label>
          {reusable && (
            <label className="check">
              <input type="checkbox" checked={asBlock} onChange={(event) => setAsBlock(event.target.checked)} />
              Save as Block
            </label>
          )}
          {asBlock && (
            <label>
              Block name
              <input type="text" value={blockName} aria-invalid={taken} onChange={(event) => setBlockName(event.target.value)} />
              {taken && <span className="error" role="alert">A block already has that name.</span>}
            </label>
          )}
        </>
      )}
      {problem !== undefined && <small role="status">{problem}</small>}
      <div className="split">
        <button type="button" className="ghost" onClick={onClose}>Cancel</button>
        <button type="button" disabled={busy || !ready} onClick={save}>Save Step</button>
      </div>
    </section>
  );
}
