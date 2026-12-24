import {
  createDraft,
  definitionToDraft,
  draftFromRecording,
  draftToDefinition,
  extractBlock,
  newUuid,
  resolveInstructions,
  uniqueId,
  type BlockDefinition,
  type BlockReviewEvent,
  type BlockSummary,
  type CaseDefinition,
  type CaseDraft,
  type CommandBody,
  type OccurrenceExpandedEvent,
  type RecorderBoundaryMessage,
  type RecorderEventMessage,
  type RecorderStep,
  type SetupBoundary,
  type SetupPreviewEvent,
} from "@atomy/core";
import { useCallback, useEffect, useRef, useState } from "react";
import type { Workspace } from "../workspace/useWorkspace.js";
import { refusalOf, useServerEvents, type Reply, type Server } from "./useServer.js";

const AUTOSAVE_MS = 1500;

export interface OpenCase {
  readonly uuid: string;
  readonly tcid: string;
  readonly activeRevisionId: string | null;
  readonly number: number | null;
}

export interface SharedEdit {
  readonly block: BlockDefinition;
  readonly from: { readonly draft: CaseDraft; readonly occurrence: string } | null;
}

export interface RecordingPlace {
  readonly boundary: SetupBoundary;
  readonly instructionId: string | null;
  readonly stepId: string;
}

export interface RecoveredEdit {
  readonly sessionId: string;
  readonly boundary: SetupBoundary;
  readonly stepId: string | null;
  readonly caseUuid: string;
  readonly sharedBlock: boolean;
  readonly instructions: readonly string[];
}

export interface CaseEditing {
  readonly workspace: Workspace;
  readonly openCase: OpenCase | null;
  readonly interrupted: string | null;
  readonly shared: SharedEdit | null;
  readonly blockReview: BlockReviewEvent | null;
  readonly blockError: string;
  readonly expansions: Readonly<Record<string, OccurrenceExpandedEvent>>;
  readonly recorder: RecorderEventMessage | null;
  readonly recordingAt: RecordingPlace | null;
  readonly setup: SetupPreviewEvent | null;
  readonly replacement: readonly RecorderStep[] | null;
  readonly usableReplacement: readonly RecorderStep[];
  readonly recovered: RecoveredEdit | null;
  open(caseUuid: string): Promise<boolean>;
  forget(caseUuid: string): void;
  keepDraft(): Promise<boolean>;
  recoverDraft(): void;
  discardDraft(): void;
  save(): Promise<boolean>;
  definition(draft?: CaseDraft): CaseDefinition;
  expand(occurrenceId: string): void;
  detach(occurrenceId: string): void;
  extract(name: string, stepIds: readonly string[], from?: CaseDraft): void;
  editBlock(summary: BlockSummary, from: { occurrence: string; childStepId?: string } | null): void;
  closeBlock(): void;
  reviewBlock(): void;
  publishBlock(token: string): void;
  cancelBlockReview(): void;
  recordAt(place: RecordingPlace): void;
  previewRange(stepId: string): void;
  startRecording(): void;
  cancelRecording(): void;
  acceptReplacement(): void;
  recoverEdit(sessionId: string): void;
  prepareRecovered(): void;
  discardRecovered(): void;
}

export function useCaseEditing(
  server: Server,
  workspace: Workspace,
  projectId: string | null,
  onBlockPublished: () => void,
): CaseEditing {
  const [openCase, setOpenCase] = useState<OpenCase | null>(null);
  const [interrupted, setInterrupted] = useState<string | null>(null);
  const [shared, setShared] = useState<SharedEdit | null>(null);
  const [blockReview, setBlockReview] = useState<BlockReviewEvent | null>(null);
  const [blockError, setBlockError] = useState("");
  const [expansions, setExpansions] = useState<Record<string, OccurrenceExpandedEvent>>({});
  const [recorder, setRecorder] = useState<RecorderEventMessage | null>(null);
  const [recordingAt, setRecordingAt] = useState<RecordingPlace | null>(null);
  const [setup, setSetup] = useState<SetupPreviewEvent | null>(null);
  const [replacement, setReplacement] = useState<readonly RecorderStep[] | null>(null);
  const [recovered, setRecovered] = useState<RecoveredEdit | null>(null);
  const opening = useRef<string | null>(null);
  const savedPayload = useRef("");
  const underway = useRef(false);

  const { draft } = workspace;
  const { send, sendQuietly, setError } = server;

  const definition = (from: CaseDraft = draft): CaseDefinition =>
    draftToDefinition(from, {
      uuid: openCase?.uuid ?? from.uuid,
      id: openCase?.tcid ?? from.uuid,
      revisionId: newUuid(),
    }) as CaseDefinition;

  const clear = (): void => {
    setOpenCase(null);
    setInterrupted(null);
    setShared(null);
    setBlockReview(null);
    setBlockError("");
    setExpansions({});
    setSetup(null);
    workspace.replace(createDraft());
  };

  useEffect(clear, [projectId]);

  useServerEvents(server, (event) => {
    switch (event.type) {
      case "case-opened": {
        const requested = event.reason === "opened" && opening.current === event.caseUuid;
        if (!requested && event.caseUuid !== openCase?.uuid) return;
        setOpenCase({
          uuid: event.caseUuid,
          tcid: event.tcid,
          activeRevisionId: event.activeRevisionId,
          number: event.history.at(-1)?.number ?? null,
        });
        if (!requested) return;
        opening.current = null;
        savedPayload.current = event.draftPayload ?? "";
        setInterrupted(event.draftPayload);
        setShared(null);
        setBlockReview(null);
        setExpansions({});
        workspace.replace(
          event.definition === null
            ? createDraft(event.name)
            : definitionToDraft(event.definition as CaseDefinition),
        );
        return;
      }
      case "block-extracted":
        if ((event.definition as CaseDefinition).uuid !== openCase?.uuid) return;
        return workspace.reshape({
          ...definitionToDraft(event.definition as CaseDefinition),
          selectedStepId: event.reason === "detached" ? null : event.occurrenceId,
        });
      case "occurrence-expanded":
        return setExpansions((held) => ({ ...held, [event.occurrenceId]: event }));
      case "block-review":
        return setBlockReview(event);
      case "block-published":
        if (shared === null) return;
        setBlockReview(null);
        setExpansions({});
        setShared(null);
        if (shared.from !== null) return workspace.replace(shared.from.draft);
        workspace.replace(createDraft());
        return onBlockPublished();
      case "checkpoint": {
        const checkpoint = event.checkpoint as { id: string };
        if (event.reason === "captured") return;
        const step = workspace.steps
          .flatMap((entry) => entry.operations)
          .find((operation) => operation.checkpoint?.id === checkpoint.id);
        if (step !== undefined) workspace.update(step.id, { checkpoint: event.checkpoint as never });
        return;
      }
      case "setup-preview":
        return setSetup(event);
      case "recording-recovered":
        return setRecovered(readRecovered(event));
      case "recorder":
        setRecorder(event);
        if (event.mode === "recording" || event.mode === "paused") {
          underway.current = recordingAt !== null && setup === null;
          return;
        }
        if (!underway.current) return;
        underway.current = false;
        if (event.mode === "stopped") finishRecording(event);
        else setRecordingAt(null);
        return;
      default:
        return;
    }
  });

  const keepDraft = async (): Promise<boolean> => {
    const current = shared?.from?.draft ?? draft;
    if (openCase === null || (shared !== null && shared.from === null)) return true;
    if (!current.dirty || interrupted !== null) return true;
    const payload = JSON.stringify(current);
    if (payload === savedPayload.current) return true;
    const reply = await sendQuietly({
      type: "save-draft",
      caseUuid: openCase.uuid,
      payload,
      baseRevisionId: openCase.activeRevisionId,
    });
    if (reply.ok) savedPayload.current = payload;
    else setError(`Your changes are still here but could not be kept: ${reply.error ?? "unknown reason"}`);
    return reply.ok;
  };
  const autosave = useRef(keepDraft);
  autosave.current = keepDraft;

  useEffect(() => {
    if (!draft.dirty || shared !== null) return;
    const timer = window.setTimeout(() => void autosave.current(), AUTOSAVE_MS);
    return () => window.clearTimeout(timer);
  }, [draft, shared]);

  const request = async (body: CommandBody, caseUuid: string): Promise<Reply> => {
    opening.current = caseUuid;
    const reply = await send(body);
    if (!reply.ok) opening.current = null;
    return reply;
  };

  const open = async (caseUuid: string): Promise<boolean> => {
    if (openCase?.uuid === caseUuid && shared === null && (draft.dirty || interrupted !== null)) return true;
    return (await request({ type: "open-case", caseUuid }, caseUuid)).ok;
  };

  const newBlocks = draft.newBlocks === undefined ? {} : { newBlocks: draft.newBlocks };

  const extract = (name: string, stepIds: readonly string[], from = draft): void => {
    const staged = from.newBlocks ?? [];
    const used = from.sections.flatMap((section) => section.steps.map((step) => step.blockRef?.id ?? ""));
    const identity = {
      uuid: newUuid(),
      id: uniqueId(name, new Set([...used, ...staged.map((block) => block.id)]), "block"),
      name,
      revisionId: newUuid(),
    };
    try {
      const extracted = extractBlock(definition(from), stepIds, identity);
      workspace.reshape({
        ...definitionToDraft(extracted.definition),
        newBlocks: [...staged, extracted.block],
        selectedStepId: extracted.occurrenceId,
      });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  const editedBlock = (): BlockDefinition | null => {
    const section = draft.sections[0];
    if (shared === null || section === undefined) return null;
    return {
      ...shared.block,
      steps: section.steps.map(({ provisional: _provisional, ...step }) => step),
      instructions: resolveInstructions(section),
    };
  };

  const sendBlock = (body: CommandBody): void => {
    setBlockError("");
    setBlockReview(null);
    void sendQuietly(body).then((reply) =>
      setBlockError(refusalOf(reply, "That block could not be saved.") ?? ""),
    );
  };

  const occurrenceOf = (stepId: string | null): { occurrence?: string } =>
    shared?.from == null || stepId === null ? {} : { occurrence: `${shared.from.occurrence}/${stepId}` };

  const prepare = (place: RecordingPlace, caseUuid: string, confirm: boolean): void => {
    setRecordingAt(place);
    if (confirm) setSetup(null);
    void send({
      type: "prepare-position",
      caseUuid,
      boundary: place.boundary,
      stepId: place.stepId,
      ...occurrenceOf(place.stepId),
      ...(confirm ? { confirm } : {}),
    }).then((reply) => {
      if (reply.ok) return;
      setSetup(null);
      setRecordingAt(null);
    });
  };

  const finishRecording = (event: RecorderEventMessage): void => {
    if (event.steps.length === 0) {
      setRecordingAt(null);
      setError("Nothing was recorded, so the case has not changed.");
    } else if (recordingAt?.boundary === "replace") {
      setReplacement(event.steps);
      return;
    } else {
      insertRecording(event.steps, event.boundaries);
      setRecordingAt(null);
    }
    void sendQuietly({ type: "cancel-recording" });
  };

  const insertRecording = (
    steps: readonly RecorderStep[],
    boundaries: readonly RecorderBoundaryMessage[],
  ): void => {
    const anchor = workspace.steps.find((entry) => entry.instruction.id === recordingAt?.instructionId);
    const section = draft.sections.find((entry) => entry.id === anchor?.sectionId);
    const edge = recordingAt?.boundary === "before" ? anchor?.operations[0] : anchor?.operations.at(-1);
    const at = section?.steps.findIndex((step) => step.id === edge?.id) ?? -1;
    const landed = draftFromRecording(
      steps.map((step) => ({
        sequences: step.boundary === undefined ? [] : [step.boundary],
        step: { ...step.recorded, ...(step.provisional === true ? { provisional: true } : {}) },
      })) as never,
      boundaries.map(({ block: _block, ...boundary }, index) => ({ from: index, to: index, ...boundary })),
      draft.title,
      draft,
      at === -1
        ? undefined
        : { sectionId: section!.id, index: recordingAt?.boundary === "before" ? at : at + 1 },
    );
    workspace.applyRecording(landed, true, { dirty: true });
    const [first] = landed.instructionIds;
    if (first !== undefined) workspace.selectInstruction(first);
    const block = boundaries.find((boundary) => boundary.block !== undefined)?.block;
    if (block === undefined || first === undefined || shared !== null) return;
    const stepIds = landed.draft.sections
      .flatMap((entry) => entry.instructions ?? [])
      .find((instruction) => instruction.id === first)?.operationIds;
    extract(block.name, stepIds ?? [], landed.draft);
  };

  const replacesScreenshot =
    workspace.steps
      .flatMap((entry) => entry.operations)
      .find((operation) => operation.id === recordingAt?.stepId)?.kind === "screenshot";
  const usableReplacement = (replacement ?? []).filter((step) => replacesScreenshot || step.kind !== "screenshot");

  return {
    workspace,
    openCase,
    interrupted,
    shared,
    blockReview,
    blockError,
    expansions,
    recorder,
    recordingAt,
    setup,
    replacement,
    usableReplacement,
    recovered,
    open,
    forget: (caseUuid) => {
      if (openCase?.uuid === caseUuid) clear();
    },
    keepDraft,
    recoverDraft: () => {
      if (interrupted === null) return;
      workspace.replace({ ...(JSON.parse(interrupted) as CaseDraft), selectedStepId: null, dirty: true });
      setInterrupted(null);
    },
    discardDraft: () => {
      if (openCase !== null) void request({ type: "discard-draft", caseUuid: openCase.uuid }, openCase.uuid);
    },
    save: async () => {
      if (openCase === null) return false;
      const reply = await send({
        type: "save-case",
        caseUuid: openCase.uuid,
        definition: definition(),
        ...newBlocks,
        expectedActiveRevisionId: openCase.activeRevisionId,
      });
      if (reply.ok) {
        savedPayload.current = "";
        workspace.markSaved();
      }
      return reply.ok;
    },
    definition,
    expand: (occurrenceId) =>
      void sendQuietly({ type: "expand-occurrence", occurrenceId, definition: definition(), ...newBlocks }),
    detach: (occurrenceId) =>
      void send({ type: "detach-block", occurrenceId, definition: definition(), ...newBlocks }),
    extract,
    editBlock: (summary, from) => {
      const block = summary.definition as BlockDefinition;
      void keepDraft();
      setBlockError("");
      setBlockReview(null);
      setShared({ block, from: from === null ? null : { draft, occurrence: from.occurrence } });
      if (from === null) setOpenCase(null);
      const blockDraft = definitionToDraft({
        uuid: block.uuid,
        name: block.name,
        sections: [
          {
            id: "block",
            name: block.name,
            steps: block.steps,
            ...(block.instructions === undefined ? {} : { instructions: block.instructions }),
          },
        ],
      });
      const childStepId = from?.childStepId;
      workspace.replace(
        childStepId !== undefined && block.steps.some((step) => step.id === childStepId)
          ? { ...blockDraft, selectedStepId: childStepId }
          : blockDraft,
      );
    },
    closeBlock: () => {
      workspace.replace(shared?.from?.draft ?? createDraft());
      setShared(null);
      setBlockReview(null);
      setBlockError("");
    },
    reviewBlock: () => {
      const block = editedBlock();
      if (block !== null) sendBlock({ type: "review-block", block });
    },
    publishBlock: (token) => {
      const block = editedBlock();
      if (block !== null) sendBlock({ type: "publish-block", block, token });
    },
    cancelBlockReview: () => setBlockReview(null),
    recordAt: (place) => {
      if (openCase !== null) prepare(place, openCase.uuid, false);
    },
    previewRange: (stepId) => {
      setRecordingAt(null);
      setSetup(null);
      if (openCase !== null) {
        void send({ type: "prepare-position", caseUuid: openCase.uuid, boundary: "before", stepId });
      }
    },
    startRecording: () => {
      if (openCase !== null && recordingAt !== null) prepare(recordingAt, openCase.uuid, true);
    },
    cancelRecording: () => {
      underway.current = false;
      setSetup(null);
      setRecordingAt(null);
      setReplacement(null);
      if (recorder !== null && recorder.mode !== "idle") void send({ type: "cancel-recording" });
    },
    acceptReplacement: () => {
      if (recordingAt === null || replacement === null) return;
      const broken = workspace.replaceRange(
        [recordingAt.stepId],
        usableReplacement.map((step) => step.recorded),
      );
      if (broken.length > 0) {
        setError("Evidence that followed the old step has lost its link. Use Go to first issue to fix it.");
      }
      setReplacement(null);
      setRecordingAt(null);
      void sendQuietly({ type: "cancel-recording" });
    },
    recoverEdit: (sessionId) => void send({ type: "recover-recording", sessionId }),
    prepareRecovered: () => {
      if (recovered === null || recovered.stepId === null) return;
      const { sessionId, stepId, boundary, caseUuid } = recovered;
      const anchor = workspace.steps.find((entry) =>
        entry.operations.some((operation) => operation.id === stepId),
      );
      setRecovered(null);
      void sendQuietly({ type: "discard-recording", sessionId });
      prepare({ boundary, stepId, instructionId: anchor?.instruction.id ?? null }, caseUuid, false);
    },
    discardRecovered: () => {
      if (recovered === null) return;
      setRecovered(null);
      void send({ type: "discard-recording", sessionId: recovered.sessionId });
    },
  };
}

function readRecovered(event: { sessionId: string; payload: string }): RecoveredEdit | null {
  const checkpoint = JSON.parse(event.payload) as {
    boundaries: readonly { text?: string; expectedResult?: string }[];
    steps: readonly { step: unknown; sequences: readonly number[] }[];
    edit?: { caseUuid: string; boundary: SetupBoundary; stepId: string | null; occurrence?: string } | null;
  };
  if (checkpoint.edit == null) return null;
  const { draft } = draftFromRecording(
    checkpoint.steps as never,
    checkpoint.boundaries.map((boundary, index) => ({ from: index, to: index, ...boundary })),
  );
  return {
    sessionId: event.sessionId,
    boundary: checkpoint.edit.boundary,
    stepId: checkpoint.edit.stepId,
    caseUuid: checkpoint.edit.caseUuid,
    sharedBlock: checkpoint.edit.occurrence !== undefined,
    instructions: draft.sections
      .flatMap((section) => section.instructions ?? [])
      .map((instruction) => instruction.text ?? instruction.id),
  };
}
