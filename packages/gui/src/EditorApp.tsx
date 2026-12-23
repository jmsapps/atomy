import { CasePackagePanel } from "./workspace/CasePackagePanel.js";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type {
  BlockDefinition,
  BrowserInstallation,
  BrowserSettings,
  LibraryGroupRow,
  ProjectRow,
  BlockSummary,
  BlockUpgradedEvent,
  BlockUsageEntry,
  DatasetSummary,
  OccurrenceExpandedEvent,
  CaseDefinition,
  CollectionsEvent,
  BatchesEvent,
  BatchProgressEvent,
  CollectionPreviewEvent,
  CollectionSelection,
  FieldCandidateMessage,
  LibraryCaseRow,
  RecorderBoundaryMessage,
  RecorderEventMessage,
  RecorderStep,
  RecoverableRecording,
  RevisionSummary,
  RunStepMessage,
  RunSummaryMessage,
  ServerEvent,
  SetupBoundary,
  TargetState,
} from "@atomy/core";
import {
  createDraft,
  definitionToDraft,
  resolveInstructions,
  type BlockReviewEvent,
  type CaseDraft,
  draftFromRecording,
  draftToDefinition,
  freezePlan,
  newUuid,
  removeStep,
  slugify,
  stageBlock,
  type MissingBinding,
} from "@atomy/core";
import { connect, type Connection, type ConnectionState } from "./connection.js";
import { useWorkspace, type RecordingMode } from "./workspace/useWorkspace.js";
import { StepList, type BlockChildSelection } from "./workspace/StepList.js";
import { PropertiesPanel } from "./workspace/PropertiesPanel.js";
import { InstructionsPanel } from "./workspace/InstructionsPanel.js";
import { ResultsPanel } from "./workspace/ResultsPanel.js";
import { RecordingPanel } from "./workspace/RecordingPanel.js";
import { LibraryPanel } from "./workspace/LibraryPanel.js";
import { CollectionPanel } from "./workspace/CollectionPanel.js";
import { BatchPanel, type BatchView } from "./workspace/BatchPanel.js";
import { ReportsPanel } from "./workspace/ReportsPanel.js";
import { SharedBlockPanel } from "./workspace/SharedBlockPanel.js";
import { BlocksPanel } from "./workspace/BlocksPanel.js";
import { BrowserPanel } from "./workspace/BrowserPanel.js";
import { SaveStepDialog, type PendingStepReview } from "./workspace/SaveStepDialog.js";
import { StepProperties } from "./workspace/StepProperties.js";
import { StepBuilder } from "./workspace/StepBuilder.js";
import { RecoveryPanel } from "./workspace/RecoveryPanel.js";
import { PublishPanel } from "./workspace/PublishPanel.js";
import {
  SavedValuePanel,
  type PendingCredentialRequest,
  type SavedValueEntry,
} from "./workspace/SavedValuePanel.js";
import { MissingValuesPanel } from "./workspace/MissingValuesPanel.js";
import { DataPanel } from "./workspace/DataPanel.js";

interface SessionInfo {
  readonly editorUrl: string;
  readonly prefillUrl: string | null;
}

const TARGET_WORDING: Record<TargetState, string> = {
  closed: "No target open",
  opening: "Opening the target",
  open: "Target open",
  failed: "The target could not be opened",
};

const MODE_WORDING: Record<RecordingMode, string> = {
  idle: "Not recording",
  recording: "Recording",
  paused: "Paused",
  stopped: "Recording finished",
  disconnected: "Disconnected — capture paused",
};

/** Reserved for later milestones. Each one explains itself rather than going nowhere. */
const RESERVED = [
  { id: "library", label: "Library", note: "Saved cases arrive with local storage." },
  { id: "suites", label: "Suites", note: "Saved case selections." },
  { id: "settings", label: "Settings", note: "Profiles and retention arrive with settings." },
] as const;

type Place = "case" | "reports" | "blocks" | "data" | (typeof RESERVED)[number]["id"];
type Tab = "instructions" | "results";

function instructionOf(workspace: ReturnType<typeof useWorkspace>, stepId: string): string {
  const step = workspace.draft.sections
    .flatMap((section) => section.steps)
    .find((entry) => entry.id === stepId);
  return step === undefined ? "" : (step.description ?? step.id);
}

export function EditorApp({ token }: { token: string }): ReactNode {
  const workspace = useWorkspace();
  const [session, setSession] = useState<SessionInfo | null>(null);
  const [connection, setConnection] = useState<ConnectionState>("connecting");
  const [targetState, setTargetState] = useState<TargetState>("closed");
  const [installations, setInstallations] = useState<readonly BrowserInstallation[]>([]);
  const [browserSettings, setBrowserSettings] = useState<BrowserSettings | null>(null);
  const [platform, setPlatform] = useState("");
  const [browserProblem, setBrowserProblem] = useState<{ reason: string; remedy: string } | null>(null);
  const [openUrl, setOpenUrl] = useState<string | null>(null);
  const [detail, setDetail] = useState("");
  const [error, setError] = useState("");
  const [draftUrl, setDraftUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [place, setPlace] = useState<Place>("case");
  const [recorderSteps, setRecorderSteps] = useState<readonly RecorderStep[]>([]);
  const [gapFlagged, setGapFlagged] = useState(false);
  const [pauseReason, setPauseReason] = useState<string | null>(null);
  const [missingValues, setMissingValues] = useState<{ caseUuid: string; missing: readonly MissingBinding[] } | null>(null);
  const requestedRun = useRef<() => void>(() => undefined);
  const [savedValues, setSavedValues] = useState<readonly SavedValueEntry[]>([]);
  const [vault, setVault] = useState<{ available: boolean; reason: string | null }>({
    available: false,
    reason: null,
  });
  const [pendingCredential, setPendingCredential] = useState<PendingCredentialRequest | null>(null);
  const [stepReview, setStepReview] = useState<PendingStepReview | null>(null);
  const [recorderBoundaries, setRecorderBoundaries] = useState<RecorderBoundaryMessage[]>([]);
  const [recordings, setRecordings] = useState<readonly RecoverableRecording[]>([]);
  const [checkpointError, setCheckpointError] = useState("");
  const [pendingOperations, setPendingOperations] = useState(0);
  // MVP-26: the insertion that stopped, until it is retried or capture resumes.
  const [insertion, setInsertion] = useState<RecorderEventMessage["insertion"]>(null);
  // REC-04: setup is running at the live page; nothing is captured yet.
  const [preparing, setPreparing] = useState(false);
  // OPS-02: which problem the issue cursor is on, so Next issue walks them all.
  const [issueCursor, setIssueCursor] = useState(0);
  // MVP-32: the breakpoint a diagnostic replay is waiting at, if any.
  const [runPaused, setRunPaused] = useState<{ stepId: string; instruction: string } | null>(null);
  // MVP-14: an interrupted edit recovered from a checkpoint, awaiting a decision.
  const [recoveredEdit, setRecoveredEdit] = useState<{
    sessionId: string;
    boundary: SetupBoundary;
    stepId: string | null;
    caseUuid: string;
    replacing: readonly string[];
    sharedBlock: boolean;
    instructions: readonly string[];
  } | null>(null);
  const insertRequests = useRef<number | null>(null);
  const [stopChoice, setStopChoice] = useState(false);
  // REC-03: Save Step from the Stop prompt opens the same dialog, then proceeds
  // to review rather than carrying on recording.
  const [stoppingAfterSave, setStoppingAfterSave] = useState(false);
  const [publishError, setPublishError] = useState("");
  const [recorderSession, setRecorderSession] = useState("");
  const [publishing, setPublishing] = useState(false);
  // PROJ-05: definitions Save as Block staged, published with the case (ST-8.3).
  const [stagedBlocks, setStagedBlocks] = useState<readonly BlockDefinition[]>([]);
  const [revealed, setRevealed] = useState<{ referenceId: string; value: string } | null>(null);
  const [recordingKind, setRecordingKind] = useState<"case" | "block">("case");
  const [kindLocked, setKindLocked] = useState(false);
  const [credentialsSet, setCredentialsSet] = useState(false);
  const [candidates, setCandidates] = useState<readonly FieldCandidateMessage[]>([]);
  // GUI-05: inspection is a mode of its own; Record returns from it.
  const [inspecting, setInspecting] = useState(false);
  const [library, setLibrary] = useState<readonly LibraryCaseRow[]>([]);
  const [collections, setCollections] = useState<CollectionsEvent | null>(null);
  const [collectionPreview, setCollectionPreview] = useState<CollectionPreviewEvent | null>(null);
  const collectionSelection = useRef<CollectionSelection | null>(null);
  const [collectionResult, setCollectionResult] = useState("");
  const [projects, setProjects] = useState<readonly ProjectRow[]>([]);
  const [groups, setGroups] = useState<readonly LibraryGroupRow[]>([]);
  const [ungrouped, setUngrouped] = useState(0);
  const [projectError, setProjectError] = useState("");
  const [capturedCheckpoints, setCapturedCheckpoints] = useState<Record<string, unknown>>({});
  const recordingRef = useRef(false);
  const [blocks, setBlocks] = useState<readonly BlockSummary[]>([]);
  const [blockUsage, setBlockUsage] = useState<Record<string, readonly BlockUsageEntry[]>>({});
  const [sourceBlockUuid, setSourceBlockUuid] = useState<string | null>(null);
  // PROJ-05: one expansion per occurrence, so several block rows can be open at once.
  const [expansions, setExpansions] = useState<Record<string, OccurrenceExpandedEvent>>({});
  /** PROJ-05: the read-only child of a block reference the analyst selected. */
  const [blockChild, setBlockChild] = useState<BlockChildSelection | null>(null);
  const [datasets, setDatasets] = useState<readonly DatasetSummary[]>([]);
  const [upgradeResult, setUpgradeResult] = useState<BlockUpgradedEvent | null>(null);
  const [openCaseUuid, setOpenCaseUuid] = useState<string | null>(null);
  const [openTcid, setOpenTcid] = useState<string>("");
  const [activeRevisionId, setActiveRevisionId] = useState<string | null>(null);
  const [history, setHistory] = useState<readonly RevisionSummary[]>([]);
  const [draftPayload, setDraftPayload] = useState<string | null>(null);
  const [runSteps, setRunSteps] = useState<readonly RunStepMessage[]>([]);
  const [runSummary, setRunSummary] = useState<RunSummaryMessage | null>(null);
  const [runHistory, setRunHistory] = useState<readonly RunSummaryMessage[]>([]);
  const [running, setRunning] = useState(false);
  const [runProgress, setRunProgress] = useState<{ index: number; total: number } | null>(null);
  const [viewingPastRun, setViewingPastRun] = useState(false);
  const [diagnostic, setDiagnostic] = useState(false);
  const [batches, setBatches] = useState<BatchesEvent["batches"]>([]);
  const directRun = useRef(false);
  const [batchProgress, setBatchProgress] = useState<BatchProgressEvent | null>(null);
  const [batchView, setBatchView] = useState<BatchView>({ batchId: null, outcome: "" });
  const [pastRevision, setPastRevision] = useState<number | null>(null);
  const [returnRunId, setReturnRunId] = useState<string | null>(null);
  const [pendingFailure, setPendingFailure] = useState<{ caseUuid: string; stepId: string; occurrence?: string } | null>(null);
  const [previewUrls, setPreviewUrls] = useState<Record<string, string>>({});
  const [exportProgress, setExportProgress] = useState<{ done: number; total: number; tcid: string } | null>(null);
  const [exportResult, setExportResult] = useState<{
    folder: string;
    workbook: string;
    cases: readonly { tcid: string; folder: string; images: number }[];
  } | null>(null);
  // EDIT-02: the step being replaced by the current recording, if any.
  const [replacingStepId, setReplacingStepId] = useState<string | null>(null);
  const [brokenLinks, setBrokenLinks] = useState<readonly { id: string }[]>([]);
  const [rangePreview, setRangePreview] = useState<{
    throughStepId: string;
    setup: readonly string[];
    warnings: readonly string[];
  } | null>(null);
  // REC-04: what preparing the live page would replay, before anything is opened.
  const [setupPreview, setSetupPreview] = useState<{
    boundary: SetupBoundary;
    stepId: string | null;
    setup: readonly string[];
    repeats: readonly string[];
    blockers: readonly { kind: string; detail: string }[];
  } | null>(null);
  // REC-04: where a prepared recording will land once it is finished.
  const [insertAt, setInsertAt] = useState<{
    boundary: SetupBoundary;
    instructionId: string | null;
  } | null>(null);
  const [shared, setShared] = useState<{
    block: BlockDefinition;
    caseDraft: CaseDraft;
    occurrence: string;
  } | null>(null);
  const [reveal, setReveal] = useState<string | null>(null);
  const [focusSharedEdit, setFocusSharedEdit] = useState(false);
  const [blockReview, setBlockReview] = useState<BlockReviewEvent | null>(null);
  const [sharedError, setSharedError] = useState("");
  const sharedRef = useRef(shared);
  sharedRef.current = shared;
  const [tab, setTab] = useState<Tab>("instructions");
  const channel = useRef<Connection | null>(null);
  const prefilled = useRef(false);

  useEffect(() => {
    let cancelled = false;
    void fetch(`/session?token=${encodeURIComponent(token)}`)
      .then(async (response) => (response.ok ? ((await response.json()) as SessionInfo) : null))
      .then((info) => {
        if (cancelled || info === null) return;
        setSession(info);
        if (!prefilled.current && info.prefillUrl !== null) {
          prefilled.current = true;
          setDraftUrl((current) => (current === "" ? (info.prefillUrl ?? "") : current));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [token]);

  const { setMode } = workspace;
  useEffect(() => {
    const handleEvent = (event: ServerEvent): void => {
      if (event.type === "status") {
        setTargetState(event.target);
        setOpenUrl(event.targetUrl);
        setDetail(event.detail ?? "");
        return;
      }
      if (event.type === "fields") {
        setCandidates(event.candidates);
        return;
      }
      if (event.type === "library") {
        setLibrary(event.cases);
        setGroups(event.groups ?? []);
        setUngrouped(event.ungrouped ?? 0);
        void channel.current?.send({ type: "list-collections" });
        void channel.current?.send({ type: "list-batches" });
        return;
      }
      if (event.type === "collections") { setCollections(event); return; }
      if (event.type === "collection-preview") { setCollectionPreview(event); return; }
      if (event.type === "batches") {
        setBatches(event.batches);
        return;
      }
      if (event.type === "batch-progress") {
        if (directRun.current) {
          setPlace("library");
          setBatchView({ batchId: event.batchId, outcome: "" });
        }
        setBatchProgress(event);
        if (event.completed === 0) void channel.current?.send({ type: "list-batches" });
        return;
      }
      if (event.type === "collection-finished") { setBatchProgress(null); setCollectionPreview(null); setCollectionResult(`${event.completed} of ${event.total} rows recorded`); return; }
      if (event.type === "recording-published") {
        setPublishing(false);
        setPublishError("");
        setStagedBlocks([]);
        setOpenCaseUuid(event.caseUuid);
        return;
      }
      if (event.type === "recordings") {
        setRecordings(event.recordings);
        return;
      }
      if (event.type === "checkpoint-failed") {
        setCheckpointError(event.reason);
        return;
      }
      if (event.type === "run-paused") {
        setRunPaused({ stepId: event.stepId, instruction: event.instruction });
        return;
      }
      if (event.type === "setup-preview") {
        setSetupPreview({
          boundary: event.boundary,
          stepId: event.stepId,
          setup: event.setup,
          repeats: event.repeats,
          blockers: event.blockers,
        });
        return;
      }
      if (event.type === "position-prepared") {
        // REC-04: the page is ready and capture is on. What is recorded from here
        // lands at this position when the recording is finished.
        setSetupPreview(null);
        return;
      }
      if (event.type === "recording-recovered") {
        // REC-05: recovery opens the review. Nothing is executed and no target opens.
        const checkpoint = JSON.parse(event.payload) as {
          boundaries: readonly { text?: string; expectedResult?: string }[];
          steps: readonly { step: unknown; sequences: readonly number[] }[];
          edit?: {
            caseUuid: string;
            boundary: SetupBoundary;
            stepId: string | null;
            replacing: readonly string[];
            occurrence?: string;
          } | null;
        };
        const recovered = draftFromRecording(
          checkpoint.steps as never,
          checkpoint.boundaries.map((boundary, index) => ({ from: index, to: index, ...boundary })),
          workspace.draft.title,
        );
        setCheckpointError("");
        // MVP-14 / REC-04: an interrupted edit is reviewed where it belongs rather
        // than becoming a case of its own. The open draft is left exactly as it is
        // until the analyst chooses what to do with the recovered position.
        if (checkpoint.edit != null) {
          setRecoveredEdit({
            sessionId: event.sessionId,
            boundary: checkpoint.edit.boundary,
            stepId: checkpoint.edit.stepId,
            caseUuid: checkpoint.edit.caseUuid,
            replacing: checkpoint.edit.replacing,
            sharedBlock: checkpoint.edit.occurrence !== undefined,
            instructions: recovered.draft.sections
              .flatMap((section) => section.instructions ?? [])
              .map((instruction) => instruction.text ?? instruction.id),
          });
          return;
        }
        workspace.applyRecording(recovered, false);
        setStagedBlocks(recovered.blocks);
        return;
      }
      if (event.type === "credentials") {
        setSavedValues(event.entries);
        setVault({ available: event.store.available, reason: event.store.reason });
        return;
      }
      if (event.type === "credential-revealed") {
        setRevealed({ referenceId: event.referenceId, value: event.value });
        return;
      }
      if (event.type === "credentials-missing") {
        setMissingValues({ caseUuid: event.caseUuid, missing: event.missing });
        return;
      }
      if (event.type === "browsers") {
        setInstallations(event.installations);
        setBrowserSettings(event.settings);
        setPlatform(event.platform);
        setBrowserProblem(event.problem);
        return;
      }
      if (event.type === "projects") {
        setProjects(event.projects);
        return;
      }
      if (event.type === "blocks") {
        setBlocks(event.blocks);
        return;
      }
      if (event.type === "block-usage") {
        setBlockUsage((current) => ({ ...current, [event.blockUuid]: event.entries }));
        return;
      }
      if (event.type === "runs-found") {
        setRunHistory(event.runs);
        return;
      }
      if (event.type === "datasets") {
        setDatasets(event.datasets);
        return;
      }
      if (event.type === "occurrence-expanded") {
        setExpansions((current) => ({ ...current, [event.occurrenceId]: event }));
        return;
      }
      if (event.type === "block-review") {
        setBlockReview(event);
        return;
      }
      if (event.type === "block-published") {
        if (sharedRef.current !== null) workspace.replace(sharedRef.current.caseDraft);
        setShared(null);
        setBlockReview(null);
        setExpansions({});
        return;
      }
      if (event.type === "block-upgraded") {
        setUpgradeResult(event);
        return;
      }
      if (event.type === "block-extracted") {
        // BLK-01 to BLK-03: the draft now holds the reference, the copy it became,
        // or the block that replaced it.
        workspace.replace(definitionToDraft(event.definition as CaseDefinition));
        // Only a new block is worth leaving the case for.
        if (event.reason === "extracted") setPlace("blocks");
        return;
      }
      if (event.type === "case-opened") {
        setOpenCaseUuid(event.caseUuid);
        setOpenTcid(event.tcid);
        setActiveRevisionId(event.activeRevisionId);
        setHistory(event.history);
        setDraftPayload(event.draftPayload);
        setRunHistory(event.runs);
        if (event.reason === "opened") {
          setRunSteps([]);
          setRunSummary(null);
          setViewingPastRun(false);
        }
        if (event.reason === "opened") {
          setShared(null);
          setBlockReview(null);
          const definition = event.definition as CaseDefinition | null;
          // A case with no saved revision yet still opens as its own named draft.
          workspace.replace(
            definition === null ? createDraft(event.name) : definitionToDraft(definition),
          );
        }
        return;
      }
      if (event.type === "export-progress") {
        setExportProgress({ done: event.done, total: event.total, tcid: event.tcid });
        return;
      }
      if (event.type === "export-finished") {
        setExportProgress(null);
        setExportResult({ folder: event.folder, workbook: event.workbook, cases: event.cases });
        return;
      }
      if (event.type === "checkpoint") {
        const checkpoint = event.checkpoint as { id: string; caption: string };
        setPreviewUrls((current) => ({ ...current, [checkpoint.id]: event.previewUrl }));
        if (event.reason === "captured") {
          // REC-03: while recording, the capture already holds its reserved place
          // in the operation stream and is inserted with everything else, in order.
          // Outside a recording it is a standalone checkpoint and goes in directly.
          setCapturedCheckpoints((current) => ({ ...current, [checkpoint.id]: event.checkpoint }));
          // The capture enters the draft straight away, so its framing and preview
          // are reviewable the moment it is taken. While recording it also holds a
          // reserved place in the operation stream, and Insert rebuilds the step
          // list from that stream so it can never precede the action that caused it.
          workspace.add({
            kind: "screenshot",
            caption: checkpoint.caption,
            checkpoint: event.checkpoint as never,
          });
        } else {
          const stepId = workspace.draft.sections
            .flatMap((section) => section.steps)
            .find((step) => step.checkpoint?.id === checkpoint.id)?.id;
          if (stepId !== undefined) {
            workspace.update(stepId, { checkpoint: event.checkpoint as never });
          }
        }
        return;
      }
      if (event.type === "run-progress") {
        setRunning(true);
        setViewingPastRun(false);
        setRunProgress({ index: event.index, total: event.total });
        setRunSteps((current) => [...current.filter((step) => step.stepId !== event.step.stepId), event.step]);
        return;
      }
      if (event.type === "run-finished") {
        setDiagnostic(event.diagnostic);
        setRunning(false);
        setRunPaused(null);
        setRunProgress(null);
        setRunSummary(event.summary);
        setRunSteps(event.steps);
        setViewingPastRun(false);
        return;
      }
      if (event.type === "run-opened") {
        setRunning(false);
        setRunProgress(null);
        setTab("results");
        setRunSummary(event.summary);
        setRunSteps(event.steps);
        setViewingPastRun(true);
        setPastRevision(event.revisionNumber ?? null);
        return;
      }
      if (event.type === "recorder") {
        recordingRef.current = event.mode === "recording";
        setRecorderSteps(event.steps);
        setGapFlagged(event.gapFlagged);
        setPauseReason(event.pauseReason);
        setRecordingKind(event.kind);
        setKindLocked(event.kindLocked);
        setPendingCredential(event.pendingCredential);
        setStepReview(event.review);
        setRecorderBoundaries([...event.boundaries]);
        setPendingOperations(event.pending);
        setInsertion(event.insertion);
        setPreparing(event.preparing);
        // PROJ-05: Insert on the strip opens the block list in the manager. The
        // first snapshot only establishes where the count already was.
        const asked = insertRequests.current;
        insertRequests.current = event.insertRequests;
        if (asked !== null && event.insertRequests > asked) setPlace("blocks");
        setRecorderSession(event.sessionId);
        setCredentialsSet(event.credentialsSet);
        setMode(event.mode === "idle" ? "idle" : event.mode);
      }
    };
    const live = connect(token, {
      onEvent: handleEvent,
      onState: (state) => {
        setConnection(state);
        // GUI-06: losing the connection pauses capture rather than dropping it.
        if (state === "closed") setMode("disconnected");
      },
    });
    channel.current = live;
    return () => {
      channel.current = null;
      live.close();
    };
  }, [token, setMode]);

  const openTarget = useCallback(async (): Promise<void> => {
    setBusy(true);
    setError("");
    // NAV-01: one activation opens the browser whether or not a destination is
    // chosen. With nothing entered it lands on the start page.
    const command =
      draftUrl.trim() === ""
        ? ({ type: "open-start-page" } as const)
        : ({ type: "open-target", url: draftUrl } as const);
    const result = await channel.current?.send(command);
    if (result !== undefined && !result.ok) setError(result.error ?? "The target could not be opened.");
    setBusy(false);
  }, [draftUrl]);

  const closeTarget = useCallback(async (): Promise<void> => {
    setBusy(true);
    setError("");
    await channel.current?.send({ type: "close-target" });
    setBusy(false);
  }, []);

  const goToStep = useCallback(
    (stepId: string, occurrence?: string): void => {
      setTab("results");
      const parts = occurrence?.split("#")[0]?.split("/") ?? [];
      if (parts.length > 3) {
        if (sharedRef.current !== null) {
          setError("Go back to the case before following a result into a block.");
          return;
        }
        const reference = workspace.draft.sections
          .flatMap((section) => section.steps)
          .find((step) => step.kind === "block" && (step.occurrenceId ?? step.id) === parts[2]);
        if (reference === undefined) {
          setError("This case no longer uses the block that step ran in.");
          return;
        }
        setError("");
        setBlockChild(null);
        workspace.select(reference.id);
        setReveal(parts.join("/"));
        return;
      }
      if (!workspace.draft.sections.some((section) => section.steps.some((step) => step.id === stepId))) {
        setError("The current case no longer has that step.");
        return;
      }
      workspace.select(stepId);
      window.requestAnimationFrame(() => {
        const field =
          document.querySelector<HTMLElement>("#properties [aria-invalid='true']") ??
          document.querySelector<HTMLElement>("#step-target") ??
          document.querySelector<HTMLElement>("#step-description");
        field?.focus();
      });
    },
    [workspace],
  );

  const editFailingStep = (stepId: string, occurrence?: string): void => {
    const caseUuid = runSummary?.caseUuid;
    if (!viewingPastRun || caseUuid === undefined) {
      goToStep(stepId, occurrence);
      return;
    }
    setReturnRunId(runSummary!.runId);
    setPendingFailure({ caseUuid, stepId, ...(occurrence === undefined ? {} : { occurrence }) });
    if (caseUuid !== openCaseUuid) void send({ type: "open-case", caseUuid });
  };

  useEffect(() => {
    if (pendingFailure === null || pendingFailure.caseUuid !== openCaseUuid) return;
    setPendingFailure(null);
    goToStep(pendingFailure.stepId, pendingFailure.occurrence);
  }, [pendingFailure, openCaseUuid, goToStep]);

  /**
   * OPS-02: every problem that stops this case being saved, in the order it sits in
   * the list — an unreviewed value, an unusable property or a link to evidence that
   * is no longer there.
   */
  const issues = workspace.draft.sections
    .flatMap((section) => section.steps)
    .flatMap((step) =>
      (workspace.errors.get(step.id) ?? []).map((problem) => ({ stepId: step.id, problem })),
    );

  const goToIssue = useCallback(
    (at: number): void => {
      const issue = issues[at];
      if (issue === undefined) return;
      workspace.select(issue.stepId);
      setError(`${issue.stepId}: ${issue.problem.message}`);
      window.requestAnimationFrame(() => {
        const field =
          document.querySelector<HTMLElement>("#properties [aria-invalid='true']") ??
          document.querySelector<HTMLElement>(`#step-${issue.problem.field}`);
        field?.focus();
      });
    },
    [issues, workspace],
  );

  /**
   * OPS-02: a save that cannot succeed says why in words and puts the caret in the
   * first field that has to change, so the keyboard alone is enough to recover.
   */
  const focusFirstInvalid = useCallback((): boolean => {
    if (issues.length === 0) return false;
    setIssueCursor(1);
    goToIssue(0);
    return true;
  }, [goToIssue, issues]);

  const send = useCallback(async (body: Parameters<NonNullable<typeof channel.current>["send"]>[0]) => {
    setBusy(true);
    setError("");
    const result = await channel.current?.send(body);
    if (result !== undefined && !result.ok) setError(result.error ?? "That command did not succeed.");
    setBusy(false);
    return result;
  }, []);

  const reviewCollectionAgain = (): void => {
    if (collectionSelection.current === null) return;
    setCollectionPreview(null);
    void send({ type: "preview-collection", selection: collectionSelection.current });
  };

  const connected = connection === "open";

  function beginRun(): void {
    setMissingValues(null);
    setRunSteps([]);
    setRunSummary(null);
    setRunning(true);
    setTab("results");
  }

  function runOpenCase(): void {
    if (openCaseUuid === null) return;
    requestedRun.current = runOpenCase;
    beginRun();
    void (async () => {
      const params = new URLSearchParams({ token, case: openCaseUuid });
      const path = "/case-package/run-review?";
      try {
        const response = await fetch(path + params);
        const review = await response.json() as {
          required?: boolean; revisionId: string; origin: string; error?: string;
          credentialSteps: { field: string; reference: string }[];
        };
        if (!response.ok) throw new Error(review.error ?? "Run review failed.");
        if (review.required) {
          const mappings = review.credentialSteps.map(({ field, reference }) => field + " → " + reference);
          if (!window.confirm(["Run imported case against " + review.origin + "?", ...mappings].join("\n"))) return;
          params.set("revision", review.revisionId);
          params.set("origin", review.origin);
          const approval = await fetch(path + params, { method: "POST" });
          if (!approval.ok) throw new Error("The revision or target changed. Review the run again.");
        }
        directRun.current = true;
        await send({ type: "run-case", caseUuid: openCaseUuid });
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : String(cause));
      } finally {
        directRun.current = false;
        setRunning(false);
      }
    })();
  }

  function runThrough(caseUuid: string, throughStepId: string): void {
    requestedRun.current = () => runThrough(caseUuid, throughStepId);
    beginRun();
    void send({ type: "run-case", caseUuid, throughStepId }).then(() => setRunning(false));
  }

  // PROJ-05: a staged block only exists because a step references it. If that step
  // is undone or deleted, the definition goes with it rather than being published.
  const liveStagedBlocks = stagedBlocks.filter((block) =>
    workspace.draft.sections.some((section) =>
      section.steps.some((step) => step.blockRef?.uuid === block.uuid),
    ),
  );

  const selectedOccurrence =
    workspace.selected?.kind === "block"
      ? (workspace.selected.occurrenceId ?? workspace.selected.id)
      : null;
  const draftRef = useRef(workspace.draft);
  draftRef.current = workspace.draft;

  const selectedVersion =
    workspace.selected?.kind === "block"
      ? `${workspace.selected.blockRef?.follow} ${workspace.selected.blockRef?.revisionId}`
      : null;

  useEffect(() => {
    if (!connected || selectedOccurrence === null) return;
    void send({
      type: "expand-occurrence",
      occurrenceId: selectedOccurrence,
      definition: draftToDefinition(draftRef.current, {
        uuid: draftRef.current.uuid,
        id: draftRef.current.uuid,
        revisionId: newUuid(),
      }),
    });
  }, [connected, selectedOccurrence, selectedVersion, send]);

  // PROJ-05: a reference reports how many cases share the block it stands for, so
  // the case editor needs the definitions and their usage without visiting Blocks.
  const selectedBlockUuid =
    workspace.selected?.kind === "block" ? (workspace.selected.blockRef?.uuid ?? null) : null;
  useEffect(() => {
    if (!connected) return;
    void send({ type: "list-blocks" });
  }, [connected, send]);
  useEffect(() => {
    if (!connected || selectedBlockUuid === null) return;
    void send({ type: "block-usage", blockUuid: selectedBlockUuid });
  }, [connected, selectedBlockUuid, send]);

  const editSharedBlock = (blockUuid: string): void => {
    const summary = blocks.find((entry) => entry.uuid === blockUuid);
    const reference = workspace.selected;
    if (summary === undefined || reference === undefined || openCaseUuid === null) return;
    const block = summary.definition as BlockDefinition;
    const sectionId = workspace.draft.sections.find((section) =>
      section.steps.some((step) => step.id === reference.id),
    )?.id;
    const chain =
      blockChild === null
        ? [sectionId, reference.occurrenceId ?? reference.id]
        : blockChild.occurrence.split("/").slice(1, -1);
    setShared({ block, caseDraft: workspace.draft, occurrence: [openCaseUuid, ...chain].join("/") });
    setSharedError("");
    setBlockChild(null);
    const failing = blockChild?.occurrence.split("/").at(-1);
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
    workspace.replace(
      block.steps.some((step) => step.id === failing)
        ? { ...blockDraft, selectedStepId: failing! }
        : blockDraft,
    );
  };

  const editedBlock = (): BlockDefinition | null => {
    const section = workspace.draft.sections[0];
    if (shared === null || section === undefined) return null;
    return {
      ...shared.block,
      steps: section.steps.map(({ provisional: _provisional, ...step }) => step),
      instructions: resolveInstructions(section),
    };
  };

  const sendShared = (command: Parameters<typeof send>[0]): void => {
    setSharedError("");
    setBlockReview(null);
    void send(command).then((result) => {
      if (result?.ok === false) setSharedError(result.error ?? "That block could not be saved.");
    });
  };

  useEffect(() => {
    if (!focusSharedEdit) return;
    const button = document.querySelector<HTMLButtonElement>("#edit-shared-block:enabled");
    if (button === null) return;
    button.focus();
    setFocusSharedEdit(false);
  }, [focusSharedEdit, blockChild, blocks]);

  // A reference the analyst moved away from takes its open child with it.
  useEffect(() => {
    setBlockChild((current) =>
      current === null || current.occurrenceId === selectedOccurrence ? current : null,
    );
  }, [selectedOccurrence]);

  useEffect(() => {
    if (!connected) return;
    if (place === "blocks") {
      void send({ type: "list-blocks" });
      return;
    }
    if (place === "data") {
      void send({ type: "list-datasets" });
      return;
    }
    if (place !== "library" && place !== "suites" && place !== "reports") return;
    void send({ type: "list-cases" });
    void send({ type: "list-collections" });
    void send({ type: "list-projects" });
  }, [connected, place, send]);
  const recordable = connected && targetState === "open";
  const mode = workspace.mode;

  return (
    <div className="editor">
      <header className="editor-header">
        <h1>Atomy</h1>
        <p className="muted" id="editor-url">
          Editor at <code>{session?.editorUrl ?? "…"}</code>
        </p>
        <p className="muted" id="connection-state">
          {connected ? "Connected" : connection === "connecting" ? "Connecting" : "Disconnected"}
        </p>
        <p
          id="recording-mode"
          className={mode === "recording" && !inspecting && !preparing ? "status-recording" : "muted"}
        >
          {/* REC-04: capture is suspended while setup or a block runs, so the
              session says what it is doing rather than claiming to be recording. */}
          {preparing ? "Setting up" : inspecting ? "Inspecting" : MODE_WORDING[mode]}
        </p>
        {workspace.draft.dirty && (
          <p className="muted" id="unsaved-state">
            Unsaved changes
          </p>
        )}
        {error !== "" && (
          <p className="error" role="alert" id="editor-error">
            {error}
          </p>
        )}
      </header>

      <div className="editor-main">
        <nav className="rail" aria-label="Workspace">
          <button
            type="button"
            className={`rail-item${place === "case" ? " current" : ""}`}
            aria-current={place === "case" ? "page" : undefined}
            onClick={() => setPlace("case")}
          >
            Case
          </button>
          <button
            type="button"
            className={`rail-item${place === "blocks" ? " current" : ""}`}
            aria-current={place === "blocks" ? "page" : undefined}
            onClick={() => setPlace("blocks")}
          >
            Blocks
          </button>
          <button
            type="button"
            className={`rail-item${place === "data" ? " current" : ""}`}
            aria-current={place === "data" ? "page" : undefined}
            onClick={() => setPlace("data")}
          >
            Data
          </button>
          <button
            type="button"
            className={`rail-item${place === "reports" ? " current" : ""}`}
            aria-current={place === "reports" ? "page" : undefined}
            onClick={() => setPlace("reports")}
          >
            Reports
          </button>
          {RESERVED.map((item) => (
            <button
              key={item.id}
              type="button"
              className={`rail-item${place === item.id ? " current" : ""}`}
              aria-current={place === item.id ? "page" : undefined}
              onClick={() => setPlace(item.id)}
            >
              {item.label}
            </button>
          ))}
        </nav>

        <main className="editor-body">
          {place !== "case" ? (
            place === "reports" ? (
              <ReportsPanel
                cases={library}
                busy={busy}
                progress={exportProgress}
                result={exportResult}
                onExport={(caseUuids) => {
                  setExportResult(null);
                  void send({ type: "export-report", caseUuids });
                }}
                onInstructions={(caseUuids) => {
                  const params = new URLSearchParams([["token", token], ...caseUuids.map((id) => ["case", id])]);
                  void (async () => {
                    const response = await fetch("/case-package/instructions?" + params);
                    if (!response.ok) {
                      setError(((await response.json()) as { error?: string }).error ?? "The instructions could not be written.");
                      return;
                    }
                    const url = URL.createObjectURL(await response.blob());
                    const link = document.createElement("a");
                    link.href = url;
                    link.download = "Instructions.md";
                    link.click();
                    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
                  })();
                }}
              />
            ) : place === "data" ? (
              <DataPanel
                datasets={datasets}
                binding={workspace.draft.dataset}
                canBind={openCaseUuid !== null}
                onSearch={(query) => void send({ type: "list-datasets", query })}
                onBind={(dataset, rows) => {
                  workspace.bindDataset({
                    uuid: dataset.uuid,
                    revisionId: dataset.activeRevisionId,
                    id: dataset.id,
                    name: dataset.name,
                    rows,
                  });
                  setPlace("case");
                }}
                onUnbind={() => workspace.bindDataset(null)}
              />
            ) : place === "blocks" ? (
              <BlocksPanel
                blocks={blocks}
                usage={blockUsage}
                openBlockUuid={sourceBlockUuid}
                upgrade={upgradeResult}
                canInsert={shared === null && (openCaseUuid !== null || mode === "recording")}
                recording={mode === "recording"}
                onUpgrade={(blockUuid, toRevisionId, caseUuids) => {
                  setUpgradeResult(null);
                  void send({ type: "upgrade-block", blockUuid, toRevisionId, caseUuids });
                }}
                onSearch={(query) => void send({ type: "list-blocks", query })}
                onShowUsage={(blockUuid) => void send({ type: "block-usage", blockUuid })}
                onInsert={(block, bindings) => {
                  // PROJ-05: during a recording the block runs at the live page and
                  // joins the recording only if it succeeds. Outside one it is an
                  // ordinary edit to the open draft.
                  if (mode === "recording") {
                    setPlace("case");
                    void send({
                      type: "insert-block",
                      blockUuid: block.uuid,
                      bindings: Object.fromEntries(
                        Object.entries(bindings).filter(([, value]) => value !== ""),
                      ),
                    }).then((result) => {
                      if (result?.ok === false) setError(result.error ?? "That block was refused.");
                    });
                    return;
                  }
                  workspace.insertBlock(block, bindings);
                  setPlace("case");
                }}
              />
            ) : (place === "library" || place === "suites") ? (
              <>
              <CollectionPanel
                key={projects.find((project) => project.current)?.id ?? "none"}
                data={collections} visible={library} suitesOnly={place === "suites"} preview={collectionPreview} busy={busy || batchProgress !== null}
                onPreview={(selection) => { collectionSelection.current = selection; setCollectionResult(""); setCollectionPreview(null); void send({ type: "preview-collection", selection }); }}
                onLaunch={(token, runSavedDrafts, saveDrafts) => void channel.current?.send({ type: "launch-collection", token, runSavedDrafts, ...(saveDrafts === undefined ? {} : { saveDrafts }) }).then((result) => {
                  setError(result.ok ? "" : result.error ?? "That command did not succeed.");
                  if (saveDrafts && result?.ok && collectionSelection.current !== null) {
                    setCollectionPreview(null);
                    void send({ type: "preview-collection", selection: collectionSelection.current });
                  }
                })}
                onSave={async (name, caseUuids, suiteUuid, expectedRevisionId) => (await send({ type: "save-selection-suite", name, caseUuids, ...(suiteUuid === undefined ? {} : { suiteUuid }), ...(expectedRevisionId === undefined ? {} : { expectedRevisionId }) }))?.ok === true}
                onCancel={() => void channel.current?.send({ type: "cancel-run" })}
                onClearPreview={() => setCollectionPreview(null)}
                onApprove={(token) => void send({ type: "approve-collection", token }).then(reviewCollectionAgain)}
              />
              {collectionPreview !== null && collectionPreview.missing.length > 0 && (
                <MissingValuesPanel
                  missing={collectionPreview.missing}
                  entries={savedValues}
                  available={vault.available}
                  busy={busy}
                  onUse={(entry, fromReferenceId) =>
                    void send({ type: "bind-credential", referenceId: entry.referenceId, fromReferenceId,
                      role: entry.role, site: entry.site, field: entry.field })}
                  onCreate={(entry, localName, value) =>
                    void send({ type: "save-credential", referenceId: entry.referenceId, role: entry.role,
                      site: entry.site, field: entry.field, localName, value })}
                  onRun={reviewCollectionAgain}
                  onCancel={() => setCollectionPreview(null)}
                />
              )}
              {collectionResult !== "" && <p role="status">{collectionResult}</p>}
              <BatchPanel
                batches={batches}
                progress={batchProgress}
                view={batchView}
                onView={setBatchView}
                onOpenRun={(runId) => void send({ type: "open-run", runId }).then(() => setPlace("case"))}
                onCancel={() => void channel.current?.send({ type: "cancel-run" })}
                onExport={(batchId) => {
                  setExportResult(null);
                  void send({ type: "export-report", caseUuids: [], batchId });
                }}
                exportedTo={exportResult?.folder ?? null}
              />
              {place === "library" && <><LibraryPanel
                projects={projects}
                groups={groups}
                ungrouped={ungrouped}
                projectError={projectError}
                onCreateProject={(name) => {
                  setProjectError("");
                  void send({ type: "create-project", name }).then(() =>
                    send({ type: "list-projects" }),
                  );
                }}
                onSwitchProject={(projectId) => {
                  setCollectionPreview(null);
                  setProjectError("");
                  void send({ type: "switch-project", projectId }).then((result) => {
                    // PROJ-01: a refused switch keeps the project, and the draft,
                    // exactly as they were.
                    if (result?.ok === false) setProjectError(result.error ?? "");
                  });
                }}
                onCreateGroup={(name) => {
                  setProjectError("");
                  void send({ type: "create-group", name }).then((result) => {
                    if (result?.ok === false) setProjectError(result.error ?? "");
                  });
                }}
                onMoveCase={(caseUuid, groupId) => void send({ type: "move-case", caseUuid, groupId })}
                onSetProjectUrl={(url) => {
                  void (async () => {
                    const result = await send({ type: "set-project-url", url });
                    setProjectError(result?.ok === false ? result.error ?? "That URL was refused." : "");
                  })();
                }}
                onRemoveGroup={(groupId, destinationGroupId) =>
                  void send({ type: "remove-group", groupId, destinationGroupId })
                }
                cases={library}
                openCaseUuid={openCaseUuid}
                history={history}
                runs={runHistory}
                onFindRuns={(filter) =>
                  void send({
                    type: "find-runs",
                    ...(openCaseUuid === null ? {} : { caseUuid: openCaseUuid }),
                    ...(filter.outcome === "" ? {} : { outcome: filter.outcome }),
                    ...(filter.from === "" ? {} : { from: `${filter.from}T00:00:00.000Z` }),
                    ...(filter.scope === "active" && activeRevisionId !== null
                      ? { revisionId: activeRevisionId }
                      : {}),
                  })
                }
                busy={busy}
                onOpenRun={(runId) => {
                  void send({ type: "open-run", runId }).then(() => setPlace("case"));
                }}
                onSearch={(query, includeArchived) =>
                  void send({ type: "list-cases", query, includeArchived })
                }
                onCreate={(tcid, name) =>
                  send({ type: "create-case", tcid, name }).then((result) => result?.ok !== false)
                }
                onOpen={(caseUuid) => {
                  void send({ type: "open-case", caseUuid }).then(() => setPlace("case"));
                }}
                onArchive={(caseUuid, archived) => void send({ type: "archive-case", caseUuid, archived })}
                onDuplicate={(caseUuid, tcid) => {
                  const source = library.find((row) => row.uuid === caseUuid);
                  void send({
                    type: "duplicate-case",
                    caseUuid,
                    tcid,
                    name: `${source?.name ?? tcid} (copy)`,
                  });
                }}
                onRestore={(revisionId) => {
                  if (openCaseUuid !== null) void send({ type: "restore-revision", caseUuid: openCaseUuid, revisionId });
                }}
              />
              <CasePackagePanel token={token} caseUuid={openCaseUuid} dirty={workspace.draft.dirty}
                onImported={() => void send({ type: "list-cases" })} /></>}
              </>
            ) : (
            <section className="panel" aria-labelledby="reserved-heading">
              <h2 id="reserved-heading">{RESERVED.find((item) => item.id === place)?.label}</h2>
              <p className="muted" id="reserved-note">
                {RESERVED.find((item) => item.id === place)?.note}
              </p>
              <div className="actions">
                <button type="button" onClick={() => setPlace("case")}>
                  Back to the case
                </button>
              </div>
            </section>
            )
          ) : (
            <>
              <section className="panel" aria-labelledby="target-setup-heading">
                <div className="panel-head">
                  <h2 id="target-setup-heading">Target</h2>
                  <span
                    id="target-state"
                    className={targetState === "open" ? "status-open" : "muted"}
                  >
                    {TARGET_WORDING[targetState]}
                  </span>
                </div>
                <p className="muted">
                  Atomy opens this destination in a separate browser window. Opening it does not
                  start recording.
                </p>

                <div className="field">
                  <label htmlFor="target-url">Target URL</label>
                  <input
                    id="target-url"
                    name="target_url"
                    type="text"
                    autoComplete="off"
                    spellCheck={false}
                    value={draftUrl}
                    placeholder="http://127.0.0.1:5174/login"
                    onChange={(event) => setDraftUrl(event.target.value)}
                  />
                </div>

                <div className="actions">
                  <button id="open-target" type="button" disabled={busy || !connected} onClick={() => void openTarget()}>
                    Open browser
                  </button>
                  <button
                    id="close-target"
                    type="button"
                    className="secondary"
                    disabled={busy || !connected || targetState !== "open"}
                    onClick={() => void closeTarget()}
                  >
                    Close target
                  </button>
                </div>

                {openUrl !== null && targetState === "open" && (
                  <p className="muted" id="target-open-url">
                    Showing <code>{openUrl}</code>
                  </p>
                )}
                {detail !== "" && (
                  <p className="muted" id="target-detail">
                    {detail}
                  </p>
                )}
              </section>

              <BrowserPanel
                installations={installations}
                settings={browserSettings}
                platform={platform}
                problem={browserProblem}
                busy={busy}
                onRefresh={() => void send({ type: "refresh-browsers" })}
                onSelect={(chosen) => {
                  void (async () => {
                    const result = await send({ type: "select-browser", ...chosen });
                    if (result !== undefined && !result.ok) {
                      setError(result.error ?? "That browser could not be selected.");
                    }
                  })();
                }}
              />

              {shared !== null && (
                <SharedBlockPanel
                  name={shared.block.name}
                  review={blockReview}
                  error={sharedError}
                  canSave={!busy && replacingStepId === null}
                  onSave={() => {
                    const block = editedBlock();
                    if (block !== null) sendShared({ type: "review-block", block });
                  }}
                  onConfirm={(reviewed) => {
                    const block = editedBlock();
                    if (block !== null) sendShared({ type: "publish-block", block, token: reviewed });
                  }}
                  onCancelReview={() => setBlockReview(null)}
                  onClose={() => {
                    workspace.replace(shared.caseDraft);
                    setShared(null);
                    setBlockReview(null);
                  }}
                />
              )}

              <section className="panel" aria-labelledby="case-heading">
                <div className="panel-head">
                  <h2 id="case-heading">{shared === null ? "Case" : "Recording controls"}</h2>
                </div>
                {shared === null && (
                  <>
                {openCaseUuid !== null && (
                  <p className="muted" id="open-case-id">
                    {openTcid}
                    {activeRevisionId === null ? " (unsaved)" : ` (v${history.at(-1)?.number ?? 1})`}
                  </p>
                )}
                {draftPayload !== null && (
                  <div className="panel-notice" role="alert" id="draft-recovery">
                    <p>A recovered draft of this case is waiting. Recover it or discard it.</p>
                    <div className="actions">
                      <button
                        type="button"
                        id="recover-draft"
                        onClick={() => {
                          const recovered = JSON.parse(draftPayload) as Parameters<
                            typeof workspace.replace
                          >[0];
                          workspace.replace({ ...recovered, dirty: true });
                          setDraftPayload(null);
                        }}
                      >
                        Recover draft
                      </button>
                      <button
                        type="button"
                        id="discard-draft"
                        className="secondary"
                        onClick={() => {
                          if (openCaseUuid !== null) void send({ type: "discard-draft", caseUuid: openCaseUuid });
                          setDraftPayload(null);
                        }}
                      >
                        Discard draft
                      </button>
                    </div>
                  </div>
                )}
                <div className="field">
                  <label htmlFor="case-title">Case title</label>
                  <input
                    id="case-title"
                    type="text"
                    value={workspace.draft.title}
                    onChange={(event) => workspace.setTitle(event.target.value)}
                  />
                </div>
                <div className="field">
                  <label htmlFor="case-req-id">Req ID</label>
                  <input
                    id="case-req-id"
                    type="text"
                    value={workspace.draft.reqId ?? ""}
                    onChange={(event) => workspace.setReqId(event.target.value)}
                  />
                  <p className="muted">
                    The workbook requirement this case proves. A report row needs it.
                  </p>
                </div>
                {issues.length > 0 && (
                  <div className="actions" id="issue-bar">
                    <span className="error" id="issue-count">
                      {issues.length === 1 ? "1 issue to fix" : `${issues.length} issues to fix`}
                    </span>
                    <button
                      id="next-issue"
                      type="button"
                      className="secondary"
                      onClick={() => {
                        // The first activation goes to the first problem; each one
                        // after that moves on, wrapping when the last is reached.
                        const at = issueCursor % issues.length;
                        setIssueCursor(at + 1);
                        goToIssue(at);
                      }}
                    >
                      {issueCursor === 0 ? "Go to first issue" : "Next issue"}
                    </button>
                  </div>
                )}
                  </>
                )}
                <div className="actions" id="case-actions">
                  {shared === null && (
                    <>
                  <button
                    id="save-case"
                    type="button"
                    disabled={busy || openCaseUuid === null}
                    onClick={() => {
                      if (openCaseUuid === null) return;
                      if (focusFirstInvalid()) return;
                      void send({
                        type: "save-case",
                        caseUuid: openCaseUuid,
                        definition: draftToDefinition(workspace.draft, {
                          uuid: openCaseUuid,
                          id: openTcid,
                          revisionId: newUuid(),
                        }),
                        expectedActiveRevisionId: activeRevisionId,
                      }).then((result) => {
                        if (result?.ok === true) workspace.markSaved();
                      });
                    }}
                  >
                    Save
                  </button>
                  <button
                    id="autosave"
                    type="button"
                    className="secondary"
                    disabled={busy || openCaseUuid === null}
                    onClick={() => {
                      if (openCaseUuid === null) return;
                      void send({
                        type: "save-draft",
                        caseUuid: openCaseUuid,
                        payload: JSON.stringify(workspace.draft),
                        baseRevisionId: activeRevisionId,
                      });
                    }}
                  >
                    Autosave draft
                  </button>
                  <button
                    id="run-case"
                    type="button"
                    disabled={busy || running || openCaseUuid === null}
                    onClick={runOpenCase}
                  >
                    Run
                  </button>
                  <button
                    id="cancel-run"
                    type="button"
                    className="secondary"
                    disabled={!running}
                    onClick={() => void send({ type: "cancel-run" })}
                  >
                    Cancel run
                  </button>
                    </>
                  )}
                  <button
                    id="record"
                    type="button"
                    disabled={busy || preparing || !recordable || (mode === "recording" && !inspecting)}
                    onClick={() => {
                      setInspecting(false);
                      void send({ type: mode === "paused" ? "resume-recording" : "start-recording" });
                    }}
                  >
                    {mode === "paused" ? "Resume" : "Record"}
                  </button>
                  <button
                    id="pause"
                    type="button"
                    className="secondary"
                    disabled={busy || preparing || mode !== "recording"}
                    onClick={() => void send({ type: "pause-recording" })}
                  >
                    Pause
                  </button>
                  <button
                    id="save-step"
                    type="button"
                    className="secondary"
                    disabled={busy || preparing || mode !== "recording"}
                    onClick={() => void send({ type: "save-step" })}
                  >
                    Save Step
                  </button>
                  <button
                    id="finish"
                    type="button"
                    className="secondary"
                    disabled={busy || preparing || (mode !== "recording" && mode !== "paused")}
                    onClick={() => {
                      // REC-03: operations left over at Stop are never silently
                      // turned into a final step. REC-04: a replacement is already
                      // one step, and Stop returns to its own review.
                      if (pendingOperations > 0 && replacingStepId === null) {
                        setStopChoice(true);
                        return;
                      }
                      void send({ type: "finish-recording" });
                    }}
                  >
                    Finish
                  </button>
                  <button
                    id="cancel-recording"
                    type="button"
                    className="secondary"
                    disabled={busy || (mode !== "recording" && mode !== "paused")}
                    onClick={() => {
                      setRecorderSteps([]);
                      void send({ type: "cancel-recording" });
                    }}
                  >
                    Cancel recording
                  </button>
                  <button
                    id="screenshot"
                    type="button"
                    className="secondary"
                    disabled={busy || preparing || targetState !== "open"}
                    onClick={() => void send({ type: "capture-checkpoint" })}
                  >
                    Screenshot
                  </button>
                  <button
                    id="inspect"
                    type="button"
                    className="secondary"
                    disabled={busy || preparing || targetState !== "open" || inspecting}
                    onClick={() => {
                      setInspecting(true);
                      void send({ type: "inspect" });
                    }}
                  >
                    Inspect
                  </button>
                </div>
              </section>

              {replacingStepId !== null && (mode === "recording" || mode === "paused") && (
                <p role="status">Recording a replacement for {instructionOf(workspace, replacingStepId)}.
                  Perform the replacement in the target browser, then click Finish and review it here.</p>
              )}
              {replacingStepId !== null && mode === "stopped" && (
                <section className="panel" aria-labelledby="replace-heading">
                  <div className="panel-head">
                    <h2 id="replace-heading">Replace {replacingStepId}</h2>
                  </div>
                  <div className="workspace-columns">
                    <div>
                      <h3>Original</h3>
                      <p id="replace-original">
                        {workspace.draft.sections
                          .flatMap((section) => section.steps)
                          .find((step) => step.id === replacingStepId)?.description ??
                          instructionOf(workspace, replacingStepId)}
                      </p>
                    </div>
                    <div>
                      <h3>Proposed</h3>
                      {recorderSteps.length === 0 && <p>No replacement actions were captured. Cancel to keep the original step.</p>}
                      <ol className="recorded-list" aria-label="Proposed steps">
                        {recorderSteps.map((step, index) => (
                          <li key={`${step.action ?? step.kind}-${index}`}>
                            {`${step.action ?? step.kind} ${step.targetName ?? step.targetLabel ?? ""} ${step.value ?? ""}`}
                          </li>
                        ))}
                      </ol>
                    </div>
                  </div>

                  {brokenLinks.length > 0 && (
                    <p className="error" role="alert" id="replace-links">
                      {`${brokenLinks.length} linked step(s) pointed at what you replaced: ${brokenLinks
                        .map((step) => step.id)
                        .join(", ")}. Re-link them before saving.`}
                    </p>
                  )}

                  <div className="actions">
                    <button
                      id="accept-replacement"
                      type="button"
                      disabled={!recorderSteps.some((step) => step.kind !== "screenshot")}
                      onClick={() => {
                        const broken = workspace.replaceRange(
                          [replacingStepId],
                          recorderSteps
                            .filter((step) => step.kind !== "screenshot")
                            .map((step) => ({
                              kind: step.kind === "manual" ? ("manual" as const) : ("action" as const),
                              ...(step.action === undefined ? {} : { action: step.action as never }),
                              ...(step.targetName === undefined && step.targetLabel === undefined
                                ? {}
                                : {
                                    target: {
                                      ...(step.targetRole === undefined ? {} : { role: step.targetRole }),
                                      ...(step.targetName === undefined ? {} : { name: step.targetName }),
                                      ...(step.targetLabel === undefined ? {} : { label: step.targetLabel }),
                                    },
                                  }),
                              ...(step.value === undefined ? {} : { value: step.value }),
                              ...(step.unresolved === true ? { unresolved: true } : {}),
                            })),
                        );
                        setBrokenLinks(broken.map((step) => ({ id: step.id })));
                        setRecorderSteps([]);
                        setReplacingStepId(null);
                      }}
                    >
                      Accept the replacement
                    </button>
                    <button
                      id="cancel-replacement"
                      type="button"
                      className="secondary"
                      onClick={() => {
                        setReplacingStepId(null);
                        setRecorderSteps([]);
                        void send({ type: "cancel-recording" });
                      }}
                    >
                      Cancel
                    </button>
                  </div>
                </section>
              )}

              {stopChoice && (
                <section className="panel" role="dialog" aria-label="Unfinished operations">
                  <p id="unfinished-operations">
                    {pendingOperations}{" "}
                    {pendingOperations === 1 ? "operation has" : "operations have"} not been saved
                    as a step yet.
                  </p>
                  <div className="actions">
                    <button
                      type="button"
                      id="stop-save-step"
                      onClick={() => {
                        setStopChoice(false);
                        setStoppingAfterSave(true);
                        void send({ type: "save-step" });
                      }}
                    >
                      Save Step
                    </button>
                    <button
                      type="button"
                      className="secondary"
                      id="stop-continue"
                      onClick={() => setStopChoice(false)}
                    >
                      Continue recording
                    </button>
                    <button
                      type="button"
                      className="secondary"
                      id="stop-discard-pending"
                      onClick={() => {
                        setStopChoice(false);
                        void (async () => {
                          await send({ type: "discard-pending" });
                          await send({ type: "finish-recording" });
                        })();
                      }}
                    >
                      Discard these operations
                    </button>
                  </div>
                </section>
              )}

              {/* REC-03: a recording that has no case yet is published from its own
                  review. One already open is saved through the case editor. */}
              {openCaseUuid === null && (
              <PublishPanel
                draft={workspace.draft}
                blocks={liveStagedBlocks}
                groups={groups}
                kind={recordingKind}
                busy={busy}
                saving={publishing}
                error={publishError}
                onPublish={(details) => {
                  setPublishing(true);
                  setPublishError("");
                  void (async () => {
                    const published = await send({
                      type: "publish-recording",
                      kind: recordingKind,
                      tcid: details.tcid,
                      name: details.name,
                      groupId: details.groupId,
                      ...(details.newGroupName === "" ? {} : { newGroupName: details.newGroupName }),
                      definition: draftToDefinition(
                        { ...workspace.draft, title: details.name },
                        { uuid: workspace.draft.uuid, id: details.tcid, revisionId: newUuid() },
                      ),
                      blocks: liveStagedBlocks,
                    });
                    if (published?.ok === false) {
                      setPublishing(false);
                      setPublishError(published.error ?? "That recording could not be saved.");
                    }
                  })();
                }}
                onDiscard={() => {
                  // REC-03: a discard removes the recording and its staged blocks
                  // together, including the checkpoint it was recovered from.
                  setStagedBlocks([]);
                  setPublishError("");
                  workspace.replace(createDraft("Untitled case"));
                  if (recorderSession !== "") {
                    void send({ type: "discard-recording", sessionId: recorderSession });
                  }
                }}
              />
              )}

              <RecoveryPanel
                recordings={recordings}
                checkpointError={checkpointError}
                busy={busy}
                onRecover={(sessionId) => void send({ type: "recover-recording", sessionId })}
                onDiscard={(sessionId) => void send({ type: "discard-recording", sessionId })}
              />

              <SaveStepDialog
                review={stepReview}
                kind={recordingKind}
                busy={busy}
                onCancel={() => {
                  setStoppingAfterSave(false);
                  void send({ type: "cancel-save-step" });
                }}
                onConfirm={(details) => {
                  void (async () => {
                    const saved = await send({
                      type: "confirm-save-step",
                      text: details.text,
                      expectedResult: details.expectedResult,
                      captions: details.captions,
                      confirmedValues: details.confirmedValues,
                      ...(details.block === undefined ? {} : { block: details.block }),
                    });
                    if (saved?.ok === false) {
                      setError(saved.error ?? "That step could not be saved.");
                      return;
                    }
                    if (stoppingAfterSave) {
                      setStoppingAfterSave(false);
                      await send({ type: "finish-recording" });
                    }
                  })();
                }}
              />

              <SavedValuePanel
                request={pendingCredential}
                entries={savedValues}
                store={vault}
                busy={busy}
                revealed={revealed}
                onCancel={() => {
                  setRevealed(null);
                  void send({ type: "cancel-credential-request" });
                }}
                onSave={(details) => {
                  if (pendingCredential === null) return;
                  void (async () => {
                    const saved = await send({
                      type: "save-credential",
                      referenceId: null,
                      role: details.role,
                      site: pendingCredential.site,
                      field: pendingCredential.field,
                      localName: details.localName,
                      value: details.value,
                    });
                    if (saved?.ok === false) setError(saved.error ?? "That value could not be saved.");
                  })();
                }}
                onUse={(referenceId) => {
                  void (async () => {
                    const filled = await send({ type: "fill-credential", referenceId });
                    if (filled?.ok === false) setError(filled.error ?? "That field could not be filled.");
                  })();
                }}
                onRename={(referenceId, localName) =>
                  void send({ type: "rename-credential", referenceId, localName })
                }
                onReveal={(referenceId) => void send({ type: "reveal-credential", referenceId })}
                onRevoke={(referenceId) => {
                  setRevealed(null);
                  void send({ type: "revoke-credential", referenceId });
                }}
              />

              <RecordingPanel
                mode={mode === "disconnected" ? "paused" : mode}
                kind={recordingKind}
                kindLocked={kindLocked}
                onSetKind={(kind) => {
                  void (async () => {
                    const result = await send({ type: "set-recording-kind", kind });
                    if (result !== undefined && !result.ok) {
                      setError(result.error ?? "That recording kind was refused.");
                    }
                  })();
                }}
                steps={recorderSteps}
                replacing={replacingStepId !== null}
                gapFlagged={gapFlagged}
                pauseReason={pauseReason}
                insertion={insertion}
                credentialsSet={credentialsSet}
                candidates={candidates}
                targetOrigin={openUrl === null ? null : new URL(openUrl).origin}
                busy={busy}
                onSetCredentials={(username, password) =>
                  void send({ type: "set-credentials", username, password })
                }
                onClearCredentials={() => {
                  setCandidates([]);
                  void send({ type: "clear-credentials" });
                }}
                onDiscoverFields={() => void send({ type: "discover-fields" })}
                onFill={(mappings) => void send({ type: "fill-fields", mappings })}
                onApplyEdits={(edits) => {
                  void send({ type: "apply-field-edits", edits }).then((result) => {
                    // Only refresh on success: a chained command would clear the error.
                    if (result?.ok === true) void send({ type: "discover-fields" });
                  });
                }}
                onInsert={() => {
                  // SHOT-01: a capture already sitting in the draft for preview is
                  // dropped, so the stream decides where it lands.
                  const streamed = new Set(
                    recorderSteps
                      .map((step) => step.checkpointId)
                      .filter((id): id is string => id !== undefined),
                  );
                  let base = workspace.draft;
                  for (const existing of base.sections.flatMap((section) => section.steps)) {
                    const id = existing.checkpoint?.id;
                    if (id !== undefined && streamed.has(id)) {
                      base = removeStep(base, existing.id);
                    }
                  }

                  // REC-03: the recording becomes the draft's numbered steps, in the
                  // order the stream reports, with each Save Step boundary as one
                  // instruction and anything staged as a block standing as a reference.
                  const reduced = recorderSteps.map((step) => {
                    const sequences = step.boundary === undefined ? [] : [step.boundary];
                    if (step.kind === "screenshot") {
                      const held =
                        step.checkpointId === undefined
                          ? undefined
                          : capturedCheckpoints[step.checkpointId];
                      return {
                        sequences,
                        step: {
                          kind: "screenshot" as const,
                          ...(step.caption === undefined ? {} : { caption: step.caption }),
                          ...(held === undefined ? {} : { checkpoint: held as never }),
                        },
                      };
                    }
                    // PROJ-05: an executed insertion is one reference, already bound.
                    if (step.kind === "block") {
                      return {
                        sequences,
                        step: {
                          kind: "block" as const,
                          ...(step.blockRef === undefined ? {} : { blockRef: step.blockRef }),
                          ...(step.bindings === undefined ? {} : { bindings: step.bindings }),
                          ...(step.occurrenceId === undefined
                            ? {}
                            : { occurrenceId: step.occurrenceId }),
                        },
                      };
                    }
                    if (step.kind === "manual") {
                      return {
                        sequences,
                        step: {
                          kind: "manual" as const,
                          ...(step.value === undefined ? {} : { description: step.value }),
                        },
                      };
                    }
                    const target = {
                      ...(step.targetRole === undefined ? {} : { role: step.targetRole }),
                      ...(step.targetName === undefined ? {} : { name: step.targetName }),
                      ...(step.targetLabel === undefined ? {} : { label: step.targetLabel }),
                    };
                    return {
                      sequences,
                      step: {
                        kind: (step.kind === "assert" ? "assert" : "action") as never,
                        ...(step.provisional === true ? { provisional: true } : {}),
                        ...(step.action === undefined ? {} : { action: step.action as never }),
                        ...(Object.keys(target).length === 0 ? {} : { target }),
                        ...(step.value === undefined ? {} : { value: step.value }),
                        ...(step.unresolved === true ? { unresolved: true } : {}),
                      },
                    };
                  });

                  // REC-04: a prepared recording lands at the position it was
                  // prepared for; an ordinary one follows what is already there.
                  const anchor =
                    insertAt === null
                      ? undefined
                      : workspace.steps.find(
                          (entry) => entry.instruction.id === insertAt.instructionId,
                        );
                  let placement: { sectionId: string; index: number } | undefined;
                  if (anchor !== undefined && insertAt !== null) {
                    const section = base.sections.find((entry) => entry.id === anchor.sectionId);
                    const index =
                      insertAt.boundary === "before"
                        ? (section?.steps.findIndex(
                            (step) => step.id === anchor.operations[0]!.id,
                          ) ?? -1)
                        : (section?.steps.findIndex(
                            (step) => step.id === anchor.operations.at(-1)!.id,
                          ) ?? -1) + 1;
                    if (index >= 0) placement = { sectionId: anchor.sectionId, index };
                  }

                  const recorded = draftFromRecording(
                    reduced as never,
                    recorderBoundaries.map((boundary, index) => ({
                      from: index,
                      to: index,
                      ...boundary,
                    })),
                    base.title,
                    base,
                    placement,
                  );
                  workspace.applyRecording(recorded, true, {
                    dirty: openCaseUuid !== null,
                  });
                  // REC-04: the new step is selected, so the analyst sees where it landed.
                  const landed = recorded.instructionIds[0];
                  if (insertAt !== null && landed !== undefined) workspace.selectInstruction(landed);
                  setInsertAt(null);
                  setStagedBlocks((current) => [...current, ...recorded.blocks]);
                  setRecorderSteps([]);
                  // REC-01: the recording is now the draft's, so the kind is free again.
                  void send({ type: "cancel-recording" });
                }}
                onDiscard={() => {
                  setRecorderSteps([]);
                  void send({ type: "cancel-recording" });
                }}
              />

              <div className="workspace-columns">
                <StepList
                blocks={blocks}
                expansions={expansions}
                selectedChild={blockChild}
                onSelectChild={setBlockChild}
                reveal={reveal}
                onRevealed={(found) => {
                  setReveal(null);
                  if (!found) {
                    setError("The block no longer runs that step.");
                    return;
                  }
                  setFocusSharedEdit(true);
                }}
                onExpandOccurrence={(occurrenceId) =>
                  void send({
                    type: "expand-occurrence",
                    occurrenceId,
                    definition: draftToDefinition(draftRef.current, {
                      uuid: draftRef.current.uuid,
                      id: openTcid ?? draftRef.current.uuid,
                      revisionId: activeRevisionId ?? newUuid(),
                    }),
                  })
                }
                {...(shared !== null ? {} : { onExtractBlock: (blockId: string, name: string, stepIds: readonly string[]) =>
                  void send({
                    type: "extract-block",
                    blockId,
                    name,
                    stepIds,
                    definition: draftToDefinition(workspace.draft, {
                      uuid: workspace.draft.uuid,
                      id: openTcid ?? workspace.draft.uuid,
                      revisionId: activeRevisionId ?? newUuid(),
                    }),
                  }) })}
                  workspace={workspace}
                  canRecordOver={
                    recordable &&
                    !busy &&
                    replacingStepId === null &&
                    mode !== "recording" &&
                    mode !== "paused" &&
                    !(openCaseUuid !== null && workspace.draft.dirty) &&
                    !(shared !== null && shared.caseDraft.dirty)
                  }
                  onRecordOver={(stepId) => {
                    setReplacingStepId(stepId);
                    setBrokenLinks([]);
                    setInspecting(false);
                    setError("");
                    if (openCaseUuid === null) {
                      // An unsaved draft has no revision to replay, so the old
                      // behaviour stands: record from the page as it is.
                      void send({ type: "start-recording" }).then((result) => {
                        if (result?.ok !== true) setReplacingStepId(null);
                      });
                      return;
                    }
                    // REC-04: the page is put in front of the step being replaced
                    // before any of it is recorded over.
                    void send({
                      type: "prepare-position",
                      caseUuid: openCaseUuid,
                      boundary: "replace",
                      stepId,
                      ...(shared === null ? {} : { occurrence: `${shared.occurrence}/${stepId}` }),
                    }).then((result) => {
                      if (result?.ok !== true) setReplacingStepId(null);
                    });
                  }}
                  canRun={shared === null && openCaseUuid !== null && targetState === "open" && !running}
                  onRunToHere={(stepId) => {
                    const plan = freezePlan(
                      draftToDefinition(workspace.draft, {
                        uuid: openCaseUuid ?? workspace.draft.uuid,
                        id: openTcid,
                        revisionId: activeRevisionId ?? newUuid(),
                      }),
                      { baseUrl: openUrl ?? "http://127.0.0.1", range: { throughStepId: stepId } },
                    );
                    setRangePreview({
                      throughStepId: stepId,
                      setup: plan.setupStepIds.map(
                        (id) => plan.steps.find((planned) => planned.stepId === id)?.instruction ?? id,
                      ),
                      warnings: plan.repeatedSubmissions.map((entry) => entry.instruction),
                    });
                  }}
                />
                <div className="step-side">
                  {/* PROJ-02: Insert step in the editor. Record before and Record
                      after belong to the browser and are offered while recording. */}
                  {shared === null && mode !== "recording" && mode !== "paused" && (
                    <StepBuilder
                      workspace={workspace}
                      blocks={blocks}
                      kind={recordingKind}
                      busy={busy}
                      stageBlocks={openCaseUuid === null}
                      canRecord={
                        openCaseUuid !== null && targetState === "open" && !workspace.draft.dirty
                      }
                      onRecordAt={(placement) => {
                        const anchor = workspace.selectedStep;
                        if (openCaseUuid === null || anchor === undefined) return;
                        // REC-04: the position is named, nothing is replayed yet.
                        setInsertAt({ boundary: placement, instructionId: anchor.instruction.id });
                        setError("");
                        void send({
                          type: "prepare-position",
                          caseUuid: openCaseUuid,
                          boundary: placement,
                          stepId: anchor.operations[placement === "before" ? 0 : anchor.operations.length - 1]!.id,
                        }).then((result) => {
                          if (result?.ok !== true) setInsertAt(null);
                        });
                      }}
                      newBlockIdentity={(name) => ({
                        uuid: newUuid(),
                        id: slugify(name),
                        name,
                      })}
                      onStaged={(block) => setStagedBlocks((current) => [...current, block])}
                      onExtract={(name, operationIds, next) => {
                        // PROJ-05: the same Save as Block the recorder offers. In an
                        // open case it publishes the block and leaves one reference.
                        void send({
                          type: "extract-block",
                          blockId: slugify(name),
                          name,
                          stepIds: operationIds,
                          definition: draftToDefinition(next, {
                            uuid: next.uuid,
                            id: openTcid ?? next.uuid,
                            revisionId: activeRevisionId ?? newUuid(),
                          }),
                        });
                      }}
                    />
                  )}
                  <StepProperties workspace={workspace} />
                  <PropertiesPanel
                blocks={blocks}
                expansion={
                  selectedOccurrence === null ? undefined : expansions[selectedOccurrence]
                }
                usage={blockUsage}
                child={blockChild}
                {...(shared !== null || openCaseUuid === null ? {} : { onEditShared: editSharedBlock })}
                onDetach={(occurrenceId) =>
                  void send({
                    type: "detach-block",
                    occurrenceId,
                    definition: draftToDefinition(workspace.draft, {
                      uuid: workspace.draft.uuid,
                      id: openTcid ?? workspace.draft.uuid,
                      revisionId: activeRevisionId ?? newUuid(),
                    }),
                  })
                }
                onSwap={(occurrenceId, blockUuid) =>
                  void send({
                    type: "swap-block",
                    occurrenceId,
                    blockUuid,
                    definition: draftToDefinition(workspace.draft, {
                      uuid: workspace.draft.uuid,
                      id: openTcid ?? workspace.draft.uuid,
                      revisionId: activeRevisionId ?? newUuid(),
                    }),
                  })
                }
                onOpenSource={(blockUuid) => {
                  setSourceBlockUuid(blockUuid);
                  setPlace("blocks");
                }}
                  workspace={workspace}
                  previewUrls={previewUrls}
                  token={token}
                  onRecapture={(checkpoint) =>
                    void send({ type: "recapture-checkpoint", checkpoint })
                  }
                  />
                </div>
              </div>

              {recoveredEdit !== null && (
                <section className="panel" aria-labelledby="recovered-edit-heading">
                  <div className="panel-head">
                    <h2 id="recovered-edit-heading">
                      {`Interrupted edit · ${recoveredEdit.boundary} ${recoveredEdit.stepId ?? "the case"}`}
                    </h2>
                  </div>
                  <p className="muted" id="recovered-edit-note">
                    This edit stopped before it was finished. Nothing has been changed and
                    nothing has been run.
                  </p>
                  {recoveredEdit.sharedBlock && (
                    <p className="muted" id="recovered-edit-shared">
                      This edit belonged to a shared block. Discard it, open the block from the case
                      and record over the step again.
                    </p>
                  )}
                  <ol className="recorded-list" aria-label="Confirmed steps of the interrupted edit">
                    {recoveredEdit.instructions.map((text, index) => (
                      <li key={`${text}-${index}`}>{text}</li>
                    ))}
                  </ol>
                  {recoveredEdit.instructions.length === 0 && (
                    <p className="muted" id="recovered-edit-empty">
                      No step was confirmed before it stopped.
                    </p>
                  )}
                  <div className="actions">
                    <button
                      id="prepare-recovered"
                      type="button"
                      disabled={busy || targetState !== "open" || recoveredEdit.sharedBlock}
                      onClick={() => {
                        // REC-04: preparing again is a deliberate choice, and it starts
                        // a clean recording — the interrupted one is dropped with its
                        // checkpoint, so none of its operations can come back.
                        const edit = recoveredEdit;
                        setRecoveredEdit(null);
                        void send({ type: "discard-recording", sessionId: edit.sessionId });
                        void send({
                          type: "prepare-position",
                          caseUuid: edit.caseUuid,
                          boundary: edit.boundary,
                          ...(edit.stepId === null ? {} : { stepId: edit.stepId }),
                        });
                        if (edit.boundary === "replace") {
                          setReplacingStepId(edit.stepId);
                        } else {
                          const anchor = workspace.steps.find((entry) =>
                            entry.operations.some((operation) => operation.id === edit.stepId),
                          );
                          setInsertAt(
                            anchor === undefined
                              ? null
                              : { boundary: edit.boundary, instructionId: anchor.instruction.id },
                          );
                        }
                      }}
                    >
                      Prepare the page again
                    </button>
                    <button
                      id="discard-recovered"
                      type="button"
                      className="secondary"
                      disabled={busy}
                      onClick={() => {
                        const edit = recoveredEdit;
                        setRecoveredEdit(null);
                        void send({ type: "discard-recording", sessionId: edit.sessionId });
                      }}
                    >
                      Discard this edit
                    </button>
                  </div>
                </section>
              )}

              {runPaused !== null && (
                <div className="panel-notice" role="alert" id="run-paused">
                  <p id="run-paused-step">
                    {`Paused before ${runPaused.instruction}`}
                  </p>
                  <p className="muted">
                    This diagnostic replay is waiting. Inspect the page, then continue.
                  </p>
                  <div className="actions">
                    <button
                      id="resume-run"
                      type="button"
                      onClick={() => {
                        setRunPaused(null);
                        void send({ type: "resume-run" });
                      }}
                    >
                      Continue
                    </button>
                  </div>
                </div>
              )}

              {setupPreview !== null && (
                <section className="panel" aria-labelledby="setup-heading">
                  <div className="panel-head">
                    <h2 id="setup-heading">
                      {setupPreview.boundary === "replace"
                        ? `Record over ${setupPreview.stepId ?? "this step"}`
                        : `Record ${setupPreview.boundary} ${setupPreview.stepId ?? "this step"}`}
                    </h2>
                  </div>
                  <p className="muted" id="setup-note">
                    These steps run first, with capture off, to put the page where your edit
                    belongs. Recording starts when they finish.
                  </p>
                  {setupPreview.repeats.length > 0 && (
                    <p className="error" role="alert" id="setup-warning">
                      {`This setup repeats ${setupPreview.repeats.length} submission${
                        setupPreview.repeats.length === 1 ? "" : "s"
                      }: ${setupPreview.repeats.join("; ")}`}
                    </p>
                  )}
                  {setupPreview.blockers.length > 0 && (
                    <p className="error" role="alert" id="setup-blocked">
                      {setupPreview.blockers.map((blocker) => blocker.detail).join("; ")}
                    </p>
                  )}
                  <ol className="recorded-list" aria-label="Setup that will run first">
                    {setupPreview.setup.map((instruction, index) => (
                      <li key={`${instruction}-${index}`}>{instruction}</li>
                    ))}
                  </ol>
                  {setupPreview.setup.length === 0 && setupPreview.blockers.length === 0 && (
                    <p className="muted" id="setup-empty">
                      Nothing has to run first. Recording starts on the page as it is.
                    </p>
                  )}
                  <div className="actions">
                    <button
                      id="start-prepared-recording"
                      type="button"
                      disabled={busy || setupPreview.blockers.length > 0}
                      onClick={() => {
                        const preview = setupPreview;
                        setSetupPreview(null);
                        setInspecting(false);
                        if (openCaseUuid === null) return;
                        void send({
                          type: "prepare-position",
                          caseUuid: openCaseUuid,
                          boundary: preview.boundary,
                          ...(preview.stepId === null ? {} : { stepId: preview.stepId }),
                          ...(shared === null || preview.stepId === null
                            ? {}
                            : { occurrence: `${shared.occurrence}/${preview.stepId}` }),
                          confirm: true,
                        }).then((result) => {
                          if (result?.ok !== true) {
                            setInsertAt(null);
                            setReplacingStepId(null);
                            setError(result?.error ?? "The page could not be prepared.");
                          }
                        });
                      }}
                    >
                      Start recording
                    </button>
                    <button
                      id="cancel-setup"
                      type="button"
                      className="secondary"
                      onClick={() => {
                        // REC-04: cancelling before anything runs leaves the draft
                        // exactly as it was and opens no browser work at all.
                        setSetupPreview(null);
                        setInsertAt(null);
                        setReplacingStepId(null);
                      }}
                    >
                      Cancel
                    </button>
                  </div>
                </section>
              )}

              {rangePreview !== null && (
                <section className="panel" aria-labelledby="range-heading">
                  <div className="panel-head">
                    <h2 id="range-heading">Run to {rangePreview.throughStepId}</h2>
                  </div>
                  <p className="muted" id="range-note">
                    A partial range is diagnostic. It cannot earn a full pass.
                  </p>
                  {rangePreview.warnings.length > 0 && (
                    <p className="error" role="alert" id="range-warning">
                      {`This range repeats ${rangePreview.warnings.length} submission${rangePreview.warnings.length === 1 ? "" : "s"}: ${rangePreview.warnings.join("; ")}`}
                    </p>
                  )}
                  <ol className="recorded-list" aria-label="Setup that will run first">
                    {rangePreview.setup.map((instruction, index) => (
                      <li key={`${instruction}-${index}`}>{instruction}</li>
                    ))}
                  </ol>
                  <div className="actions">
                    <button
                      id="run-range"
                      type="button"
                      disabled={busy || running || openCaseUuid === null}
                      onClick={() => {
                        if (openCaseUuid === null) return;
                        const stepId = rangePreview.throughStepId;
                        setRangePreview(null);
                        runThrough(openCaseUuid, stepId);
                      }}
                    >
                      Run this range
                    </button>
                    <button
                      id="cancel-range"
                      type="button"
                      className="secondary"
                      onClick={() => setRangePreview(null)}
                    >
                      Cancel
                    </button>
                  </div>
                </section>
              )}

              <section className="panel" aria-labelledby="views-heading">
                <div className="panel-head">
                  <h2 id="views-heading">Preview</h2>
                </div>
                <div className="tabs" role="tablist" aria-label="Preview">
                  <button
                    type="button"
                    role="tab"
                    id="tab-instructions"
                    aria-selected={tab === "instructions"}
                    aria-controls="panel-instructions"
                    className={`tab${tab === "instructions" ? " current" : ""}`}
                    onClick={() => setTab("instructions")}
                  >
                    Instructions
                  </button>
                  <button
                    type="button"
                    role="tab"
                    id="tab-results"
                    aria-selected={tab === "results"}
                    aria-controls="panel-results"
                    className={`tab${tab === "results" ? " current" : ""}`}
                    onClick={() => setTab("results")}
                  >
                    Results
                  </button>
                </div>
                <div
                  role="tabpanel"
                  id={tab === "instructions" ? "panel-instructions" : "panel-results"}
                  aria-labelledby={tab === "instructions" ? "tab-instructions" : "tab-results"}
                  className="tabpanel"
                >
                  {returnRunId !== null && !viewingPastRun && (
                    <button
                      type="button"
                      className="secondary"
                      onClick={() => {
                        void send({ type: "open-run", runId: returnRunId });
                        setReturnRunId(null);
                      }}
                    >
                      Back to the run result
                    </button>
                  )}
                  {tab === "results" && viewingPastRun && batchView.batchId !== null && (
                    <button type="button" className="secondary" onClick={() => setPlace("library")}>
                      Back to batch results
                    </button>
                  )}
                  {missingValues !== null && missingValues.caseUuid === openCaseUuid && (
                    <MissingValuesPanel
                      missing={missingValues.missing}
                      entries={savedValues}
                      available={vault.available}
                      busy={busy}
                      onUse={(entry, fromReferenceId) =>
                        void send({ type: "bind-credential", referenceId: entry.referenceId, fromReferenceId,
                          role: entry.role, site: entry.site, field: entry.field })}
                      onCreate={(entry, localName, value) =>
                        void send({ type: "save-credential", referenceId: entry.referenceId, role: entry.role,
                          site: entry.site, field: entry.field, localName, value })}
                      onRun={() => requestedRun.current()}
                      onCancel={() => setMissingValues(null)}
                    />
                  )}
                  {tab === "results" && viewingPastRun && runSummary !== null && (
                    <>
                      <button type="button" className="secondary" onClick={() => {
                        setExportResult(null);
                        void send({ type: "export-report", caseUuids: [], runId: runSummary.runId });
                      }}>
                        Export this run
                      </button>
                      {exportResult !== null && <p role="status">Report folder: <code>{exportResult.folder}</code></p>}
                    </>
                  )}
                  {tab === "instructions" ? (
                    <InstructionsPanel workspace={workspace} />
                  ) : (
                    <ResultsPanel
                      workspace={workspace}
                      onGoToStep={editFailingStep}
                      run={{
                        ...(viewingPastRun ? { revisionNumber: pastRevision } : {}),
                        summary: runSummary,
                        steps: runSteps,
                        running,
                        progress: runProgress,
                        readOnly: viewingPastRun,
                        diagnostic,
                      }}
                    />
                  )}
                </div>
              </section>

            </>
          )}
        </main>
      </div>
    </div>
  );
}
