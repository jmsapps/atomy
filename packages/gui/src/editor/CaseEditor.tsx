import type { BlockDefinition, BlockSummary, CaseDraft, CredentialEntry, Step } from "@atomy/core";
import { useEffect, useState, type ReactNode } from "react";
import type { CaseEditing } from "../manager/useCaseEditing.js";
import type { Server } from "../manager/useServer.js";
import { BackLink } from "../ui/BackLink.js";
import { Dialog } from "../ui/Dialog.js";
import { Menu, type MenuItem } from "../ui/Menu.js";
import { BlockChildPane, BlockUse } from "./BlockUse.js";
import { BlockReviewDialog } from "./BlockReviewDialog.js";
import { CaseDetails } from "./CaseDetails.js";
import { ExtractionPane } from "./ExtractionPane.js";
import { NewStepPane, type Placement } from "./NewStepPane.js";
import { RangePane, RecordingPane, RecoveredPane, ReplacementPane, SetupPane } from "./RecordingPanes.js";
import { StepList, type BlockChild } from "./StepList.js";
import { StepPane } from "./StepPane.js";
import { stepLabel } from "./labels.js";

export interface EditorFocus {
  readonly stepId: string;
  readonly occurrence?: string | undefined;
}

export interface CaseEditorProps {
  readonly server: Server;
  readonly editing: CaseEditing;
  readonly blocks: readonly BlockSummary[];
  readonly values: readonly CredentialEntry[];
  readonly token: string;
  readonly groupName: string;
  readonly back: string;
  readonly windowOpen: boolean;
  readonly running: boolean;
  readonly focus: EditorFocus | null;
  onFocused(): void;
  onBack(): void;
  onChooseData(): void;
  onRunThrough(stepId: string): void;
}

type Pane =
  | { readonly kind: "selection" }
  | { readonly kind: "new-step"; readonly placement: Placement }
  | { readonly kind: "extract"; readonly stepIds: readonly string[] }
  | { readonly kind: "range"; readonly stepId: string };

const SELECTION: Pane = { kind: "selection" };

function focusField(field: string | undefined): void {
  window.requestAnimationFrame(() => {
    const target =
      document.querySelector<HTMLElement>("#properties [aria-invalid='true']") ??
      (field === undefined ? null : document.querySelector<HTMLElement>(`#step-${field}`)) ??
      document.querySelector<HTMLElement>("#properties textarea, #properties input");
    target?.focus();
    target?.scrollIntoView({ block: "nearest" });
  });
}

function unsavedBlock(block: BlockDefinition): BlockSummary {
  return {
    uuid: block.uuid,
    id: block.id,
    name: block.name,
    activeRevisionId: block.revisionId,
    activeNumber: null,
    inputs: block.inputs,
    steps: block.steps,
    usedBy: 0,
    definition: block,
    revisions: [],
  };
}

export function CaseEditor(props: CaseEditorProps): ReactNode {
  const { server, editing, values } = props;
  const { workspace, openCase, shared } = editing;
  const { draft, steps, selected, selectedStep } = workspace;
  const blocks = [
    ...props.blocks,
    ...(draft.newBlocks ?? []).filter((block) => !props.blocks.some((entry) => entry.uuid === block.uuid)).map(unsavedBlock),
  ];
  const [pane, setPane] = useState<Pane>(SELECTION);
  const [child, setChild] = useState<BlockChild | null>(null);
  const [reveal, setReveal] = useState<string | null>(null);
  const [leaving, setLeaving] = useState(false);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [cursor, setCursor] = useState(0);

  const issues = steps.flatMap((step) =>
    step.operations.flatMap((operation) =>
      (workspace.errors.get(operation.id) ?? []).map((problem) => ({ stepId: operation.id, ...problem })),
    ),
  );
  const goToIssue = (at: number): void => {
    const issue = issues[at % Math.max(issues.length, 1)];
    if (issue === undefined) return;
    setCursor((at % issues.length) + 1);
    setPane(SELECTION);
    setChild(null);
    workspace.select(issue.stepId);
    focusField(issue.field);
  };

  const { focus, onFocused } = props;
  useEffect(() => {
    if (focus === null || editing.interrupted !== null || (openCase === null && shared === null)) return;
    onFocused();
    const path = focus.occurrence?.split("#")[0]?.split("/") ?? [];
    if (path.length > 3) return setReveal(path.join("/"));
    if (!steps.some((step) => step.operations.some((operation) => operation.id === focus.stepId))) {
      return server.setError("This case no longer has that step.");
    }
    workspace.select(focus.stepId);
    focusField(undefined);
  }, [focus, openCase, editing.interrupted]);

  const occurrenceId = selected?.kind === "block" ? (selected.occurrenceId ?? selected.id) : null;
  const version = `${selected?.blockRef?.follow} ${selected?.blockRef?.revisionId}`;
  useEffect(() => {
    if (occurrenceId !== null) editing.expand(occurrenceId);
  }, [occurrenceId, version]);

  const select = (): void => setPane((held) => (held.kind === "extract" ? held : SELECTION));
  const showDetails = (): void => {
    setPane(SELECTION);
    setChild(null);
    workspace.selectInstruction(null);
  };

  const recordingBusy = editing.recorder?.mode === "recording" || editing.recorder?.mode === "paused";
  const canRecord =
    openCase?.activeRevisionId != null && !draft.dirty && shared?.from?.draft.dirty !== true && !server.busy && !recordingBusy;
  const recordHint = canRecord ? undefined : draft.dirty ? "Save first" : undefined;

  const recordAt = (boundary: Placement | "replace"): void => {
    if (selectedStep === undefined) return;
    const operation =
      boundary === "replace"
        ? (selected ?? selectedStep.operations[0])
        : boundary === "before"
          ? selectedStep.operations[0]
          : selectedStep.operations.at(-1);
    if (operation === undefined) return;
    setPane(SELECTION);
    editing.recordAt({ boundary, instructionId: selectedStep.instruction.id, stepId: operation.id });
  };

  const extract = (name: string, stepIds: readonly string[], from?: CaseDraft): void => {
    setPane(SELECTION);
    editing.extract(name, stepIds, from);
  };

  const remove = (instructionId: string): void => {
    if (workspace.stepDependents(instructionId).length > 0) setDeleting(instructionId);
    else workspace.removeNumberedStep(instructionId);
  };

  const editBlock = (block: BlockSummary): void => {
    if (openCase === null || selected === undefined || selectedStep === undefined) return;
    const chain =
      child === null
        ? [selectedStep.sectionId, selected.occurrenceId ?? selected.id]
        : child.occurrence.split("/").slice(1, -1);
    const childStepId = child?.occurrence.split("/").at(-1);
    setChild(null);
    editing.editBlock(block, {
      occurrence: [openCase.uuid, ...chain].join("/"),
      ...(childStepId === undefined ? {} : { childStepId }),
    });
  };

  const detach = (occurrence: string): void => {
    setChild(null);
    editing.detach(occurrence);
  };

  const swap = (occurrence: string, blockUuid: string): void => {
    setChild(null);
    void server.send({ type: "swap-block", occurrenceId: occurrence, blockUuid, definition: editing.definition() });
  };

  const insertItems: readonly MenuItem[] =
    selectedStep === undefined
      ? [
          {
            label: steps.length === 0 ? "Add step" : "Add step at the end",
            onSelect: () => {
              const last = steps.at(-1);
              if (last !== undefined) workspace.selectInstruction(last.instruction.id);
              setPane({ kind: "new-step", placement: "after" });
            },
          },
        ]
      : [
          ...(shared === null || shared.from !== null
            ? (["before", "after"] as const).map((placement) => ({
                label: `Record ${placement}`,
                hint: recordHint,
                disabled: !canRecord || shared !== null,
                onSelect: () => recordAt(placement),
              }))
            : []),
          ...(["before", "after"] as const).map((placement, at) => ({
            label: `Add ${placement}`,
            divided: at === 0,
            onSelect: () => setPane({ kind: "new-step", placement }),
          })),
        ];

  const inside = selected !== undefined && selectedStep !== undefined && selectedStep.operations.length > 1;
  const wholeGroup = selected === undefined && selectedStep !== undefined && selectedStep.operations.length > 1;
  const acting = selected ?? selectedStep?.operations[0];
  const actionItems: readonly MenuItem[] =
    selectedStep === undefined || acting === undefined
      ? []
      : [
          ...(shared === null || shared.from !== null
            ? [{ label: "Record over", hint: wholeGroup ? "Choose one part" : recordHint, disabled: wholeGroup || !canRecord, onSelect: () => recordAt("replace") }]
            : []),
          ...(shared === null
            ? [
                {
                  label: "Run to here",
                  hint: recordHint,
                  disabled: openCase?.activeRevisionId == null || draft.dirty || props.running,
                  onSelect: () => {
                    const stepId = (selected ?? selectedStep.operations.at(-1)!).id;
                    editing.previewRange(stepId);
                    setPane({ kind: "range", stepId });
                  },
                },
                {
                  label: "Extract block",
                  onSelect: () =>
                    setPane({ kind: "extract", stepIds: selectedStep.operations.map((operation) => operation.id) }),
                },
              ]
            : []),
          {
            label: "Duplicate step",
            divided: true,
            onSelect: () => workspace.duplicateNumberedStep(selectedStep.instruction.id),
          },
          ...draft.sections
            .filter((section) => section.id !== selectedStep.sectionId)
            .map((section) => ({
              label: `Move to ${section.name}`,
              onSelect: () => workspace.moveStepToSection(selectedStep.instruction.id, section.id),
            })),
          ...(shared === null
            ? [{ label: "Add section", onSelect: () => workspace.addSection(`Section ${draft.sections.length + 1}`) }]
            : []),
          {
            label: acting.enabled ? "Turn off" : "Turn on",
            onSelect: () => workspace.setEnabled((inside ? [acting] : selectedStep.operations).map((entry) => entry.id), !acting.enabled),
          },
          ...(inside
            ? [
                { label: `Move ${stepLabel(steps, acting.id)} up`, divided: true, onSelect: () => workspace.move(acting.id, -1) },
                { label: `Move ${stepLabel(steps, acting.id)} down`, onSelect: () => workspace.move(acting.id, 1) },
                { label: `Delete ${stepLabel(steps, acting.id)}`, danger: true, onSelect: () => workspace.remove(acting.id) },
              ]
            : []),
          { label: "Delete step", danger: true, divided: true, onSelect: () => remove(selectedStep.instruction.id) },
        ];

  const leave = (): void => {
    if (shared !== null && draft.dirty) setLeaving(true);
    else if (shared !== null && shared.from !== null) editing.closeBlock();
    else props.onBack();
  };

  const save = (): void => {
    if (issues.length > 0) goToIssue(0);
    else if (shared !== null) editing.reviewBlock();
    else void editing.save();
  };

  const rightPane = (): ReactNode => {
    if (editing.recovered !== null) {
      return <RecoveredPane editing={editing} busy={server.busy} />;
    }
    if (editing.setup !== null && editing.recordingAt !== null) return <SetupPane editing={editing} busy={server.busy} />;
    if (editing.replacement !== null) return <ReplacementPane editing={editing} />;
    if (editing.recordingAt !== null && recordingBusy) return <RecordingPane editing={editing} busy={server.busy} />;
    if (pane.kind === "range") {
      return (
        <RangePane
          label={stepLabel(steps, pane.stepId)}
          preview={editing.setup}
          onRun={() => props.onRunThrough(pane.stepId)}
          onCancel={() => setPane(SELECTION)}
        />
      );
    }
    if (pane.kind === "extract") {
      return (
        <ExtractionPane
          workspace={workspace}
          chosen={pane.stepIds}
          blockNames={blocks.map((block) => block.name)}
          busy={server.busy}
          onExtract={extract}
          onCancel={() => setPane(SELECTION)}
        />
      );
    }
    if (pane.kind === "new-step") {
      return (
        <NewStepPane
          key={`${pane.placement} ${workspace.selectedInstructionId}`}
          workspace={workspace}
          placement={pane.placement}
          blocks={blocks}
          values={values}
          reusable={shared === null}
          busy={server.busy}
          onExtract={extract}
          onClose={() => setPane(SELECTION)}
        />
      );
    }
    if (selectedStep === undefined) {
      return shared === null ? (
        <CaseDetails workspace={workspace} onChooseData={props.onChooseData} />
      ) : (
        <section className="sheet pad"><p>Select a step to edit it.</p></section>
      );
    }
    if (child !== null && selected !== undefined) {
      return (
        <BlockChildPane
          child={child}
          step={selected}
          blocks={blocks}
          busy={server.busy}
          onEdit={shared === null ? editBlock : null}
          onDetach={() => detach(child.occurrenceId)}
        />
      );
    }
    const reference: Step | undefined =
      selected ?? (selectedStep.operations.length === 1 ? selectedStep.operations[0] : undefined);
    return (
      <StepPane
        workspace={workspace}
        step={selectedStep}
        operation={selected}
        values={values}
        token={props.token}
        canRecapture={props.windowOpen}
        onRecapture={async (checkpoint) => (await server.send({ type: "recapture-checkpoint", checkpoint })).ok}
        blockDetails={
          reference?.kind === "block" && (
            <BlockUse
              step={reference}
              blocks={blocks}
              expansion={editing.expansions[reference.occurrenceId ?? reference.id]}
              busy={server.busy}
              onChange={(changes) => workspace.update(reference.id, changes)}
              onEdit={shared === null ? editBlock : null}
              onDetach={() => detach(reference.occurrenceId ?? reference.id)}
              onSwap={(blockUuid) => swap(reference.occurrenceId ?? reference.id, blockUuid)}
            />
          )
        }
      />
    );
  };

  const facts =
    shared !== null
      ? ["Shared block"]
      : [openCase?.tcid ?? "", props.groupName, openCase?.number == null ? "Not saved yet" : `v${openCase.number}`];

  return (
    <div className="container editor" id="case-editor">
      <BackLink onClick={leave}>{shared?.from != null ? "Back to the case" : props.back}</BackLink>
      <div className="split page-title editor-head">
        <div className="grow">
          <h1>{shared === null ? draft.title : shared.block.name}</h1>
          <small id="open-case-id">
            {facts.join(" · ")}
            {draft.dirty && <strong id="unsaved-state"> · Unsaved changes</strong>}
          </small>
        </div>
        {editing.interrupted === null && (
          <div className="flex">
            {shared === null && (selectedStep !== undefined || pane.kind !== "selection") && (
              <button type="button" className="ghost" onClick={showDetails}>Case details</button>
            )}
            <button type="button" className="ghost" disabled={!workspace.canUndo} onClick={workspace.undo}>Undo</button>
            <button type="button" className="ghost" disabled={!workspace.canRedo} onClick={workspace.redo}>Redo</button>
            <button
              type="button"
              id={shared === null ? "save-case" : "save-shared-block"}
              disabled={server.busy || (!draft.dirty && issues.length === 0)}
              onClick={save}
            >
              {shared === null ? "Save" : "Save block"}
            </button>
          </div>
        )}
      </div>

      {editing.interrupted !== null ? (
        <section className="sheet pad stack" role="alert" id="draft-recovery">
          <h2>You have unsaved edits to this case</h2>
          <p>Carry on where you left off, or go back to the last saved version.</p>
          <div className="flex">
            <button type="button" id="recover-draft" onClick={editing.recoverDraft}>Continue editing</button>
            <button type="button" className="ghost" id="discard-draft" onClick={editing.discardDraft}>
              Discard edits
            </button>
          </div>
        </section>
      ) : (
        <>
          {editing.blockError !== "" && (
            <p className="notice bad" role="alert" id="shared-block-error">{editing.blockError}</p>
          )}
          {issues.length > 0 && (
            <div className="notice bad split" id="issue-bar" role="status">
              <span id="issue-count">
                <strong>{issues.length === 1 ? "1 thing to fix before saving" : `${issues.length} things to fix before saving`}</strong>
                {cursor > 0 && issues[cursor - 1] !== undefined && (
                  <span>
                    {" "}
                    · {stepLabel(steps, issues[cursor - 1]!.stepId)}: {issues[cursor - 1]!.message}
                  </span>
                )}
              </span>
              <button type="button" className="secondary compact" id="next-issue" onClick={() => goToIssue(cursor)}>
                {cursor === 0 ? "Go to first issue" : "Next issue"}
              </button>
            </div>
          )}
          <div className="editor-columns">
            <StepList
              workspace={workspace}
              blocks={blocks}
              expansions={editing.expansions}
              child={child}
              reveal={reveal}
              extracting={pane.kind === "extract" ? pane.stepIds : null}
              onChild={setChild}
              onSelect={select}
              onExpand={editing.expand}
              onRevealed={(found) => {
                setReveal(null);
                if (found) window.requestAnimationFrame(() => document.getElementById("edit-shared-block")?.focus());
                else server.setError("The block no longer runs that step.");
              }}
              onExtracting={(stepIds) => setPane({ kind: "extract", stepIds })}
              insert={
                pane.kind === "extract" ? null : (
                  <Menu label="Insert step" className="secondary compact accent" items={insertItems} />
                )
              }
              actions={<Menu label="Step actions" className="ghost compact" align="left" items={actionItems} />}
            />
            <div className="editor-pane">{rightPane()}</div>
          </div>
        </>
      )}

      {editing.blockReview !== null && shared !== null && (
        <BlockReviewDialog
          name={shared.block.name}
          review={editing.blockReview}
          busy={server.busy}
          onCancel={editing.cancelBlockReview}
          onConfirm={editing.publishBlock}
        />
      )}
      {leaving && (
        <Dialog title="Discard your changes?" onClose={() => setLeaving(false)}>
          <div className="stack">
            <p>Changes to this block have not been saved.</p>
            <div className="split">
              <button type="button" className="ghost" onClick={() => setLeaving(false)}>Keep editing</button>
              <button
                type="button"
                className="destructive"
                onClick={() => {
                  setLeaving(false);
                  const standalone = shared?.from == null;
                  editing.closeBlock();
                  if (standalone) props.onBack();
                }}
              >
                Discard changes
              </button>
            </div>
          </div>
        </Dialog>
      )}
      {deleting !== null && (
        <Dialog title="Delete this step?" onClose={() => setDeleting(null)}>
          <div className="stack" id="broken-links">
            <p>
              {workspace.stepDependents(deleting).map((step) => stepLabel(steps, step.id)).join(", ")} shows the result
              of this step and will need a new link.
            </p>
            <div className="split">
              <button type="button" className="ghost" onClick={() => setDeleting(null)}>Keep step</button>
              <button
                type="button"
                className="destructive"
                onClick={() => {
                  workspace.removeNumberedStep(deleting);
                  setDeleting(null);
                }}
              >
                Delete step
              </button>
            </div>
          </div>
        </Dialog>
      )}
    </div>
  );
}
