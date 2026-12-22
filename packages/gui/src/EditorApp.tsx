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
  TargetState,
} from "@atomy/core";
import {
  createDraft,
  definitionToDraft,
  draftFromRecording,
  draftToDefinition,
  freezePlan,
  newUuid,
  removeStep,
  slugify,
  stageBlock,
} from "@atomy/core";
import { connect, type Connection, type ConnectionState } from "./connection.js";
import { useWorkspace, type RecordingMode } from "./workspace/useWorkspace.js";
import { StepList } from "./workspace/StepList.js";
import { PropertiesPanel } from "./workspace/PropertiesPanel.js";
import { InstructionsPanel } from "./workspace/InstructionsPanel.js";
import { ResultsPanel } from "./workspace/ResultsPanel.js";
import { RecordingPanel } from "./workspace/RecordingPanel.js";
import { LibraryPanel, type ImportPreviewMessage } from "./workspace/LibraryPanel.js";
import { ReportsPanel } from "./workspace/ReportsPanel.js";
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
  const [projects, setProjects] = useState<readonly ProjectRow[]>([]);
  const [groups, setGroups] = useState<readonly LibraryGroupRow[]>([]);
  const [ungrouped, setUngrouped] = useState(0);
  const [projectError, setProjectError] = useState("");
  const [capturedCheckpoints, setCapturedCheckpoints] = useState<Record<string, unknown>>({});
  const recordingRef = useRef(false);
  const [blocks, setBlocks] = useState<readonly BlockSummary[]>([]);
  const [blockUsage, setBlockUsage] = useState<Record<string, readonly BlockUsageEntry[]>>({});
  const [sourceBlockUuid, setSourceBlockUuid] = useState<string | null>(null);
  const [expansion, setExpansion] = useState<OccurrenceExpandedEvent | null>(null);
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
  const [previewUrls, setPreviewUrls] = useState<Record<string, string>>({});
  const [importPreview, setImportPreview] = useState<ImportPreviewMessage | null>(null);
  const [importError, setImportError] = useState("");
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
        return;
      }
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
      if (event.type === "recording-recovered") {
        // REC-05: recovery opens the review. Nothing is executed and no target opens.
        const checkpoint = JSON.parse(event.payload) as {
          boundaries: readonly { text?: string; expectedResult?: string }[];
          steps: readonly { step: unknown; sequences: readonly number[] }[];
        };
        const recovered = draftFromRecording(
          checkpoint.steps as never,
          checkpoint.boundaries.map((boundary, index) => ({ from: index, to: index, ...boundary })),
          workspace.draft.title,
        );
        workspace.applyRecording(recovered, false);
        setStagedBlocks(recovered.blocks);
        setCheckpointError("");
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
        setError(
          `This run needs ${event.missing.length} saved ${event.missing.length === 1 ? "value" : "values"}: ` +
            event.missing.map((entry) => `${entry.field} at ${entry.site}`).join(", "),
        );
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
        setExpansion(event);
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
      if (event.type === "import-committed") {
        setImportPreview(null);
        setImportError("");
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
    (stepId: string): void => {
      workspace.select(stepId);
      setTab("results");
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

  /**
   * OPS-02: a save that cannot succeed says why in words and puts the caret in the
   * first field that has to change, so the keyboard alone is enough to recover.
   */
  const focusFirstInvalid = useCallback((): boolean => {
    const steps = workspace.draft.sections.flatMap((section) => section.steps);
    const firstInvalid = steps.find((step) => (workspace.errors.get(step.id)?.length ?? 0) > 0);
    if (firstInvalid === undefined) return false;
    const problem = workspace.errors.get(firstInvalid.id)![0]!;
    workspace.select(firstInvalid.id);
    setError(`${firstInvalid.id}: ${problem.message}`);
    window.requestAnimationFrame(() => {
      const field =
        document.querySelector<HTMLElement>("#properties [aria-invalid='true']") ??
        document.querySelector<HTMLElement>(`#step-${problem.field}`);
      field?.focus();
    });
    return true;
  }, [workspace]);

  const send = useCallback(async (body: Parameters<NonNullable<typeof channel.current>["send"]>[0]) => {
    setBusy(true);
    setError("");
    const result = await channel.current?.send(body);
    if (result !== undefined && !result.ok) setError(result.error ?? "That command did not succeed.");
    setBusy(false);
    return result;
  }, []);

  const connected = connection === "open";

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
  }, [connected, selectedOccurrence, send]);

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
    if (place !== "library" && place !== "reports") return;
    void send({ type: "list-cases" });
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
        <p id="recording-mode" className={mode === "recording" && !inspecting ? "status-recording" : "muted"}>
          {inspecting ? "Inspecting" : MODE_WORDING[mode]}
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
                canInsert={openCaseUuid !== null || mode === "recording"}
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
            ) : place === "library" ? (
              <>
              <LibraryPanel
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
                importPreview={importPreview}
                importError={importError}
                onUploadWorkbook={(file) => {
                  setImportError("");
                  void file.arrayBuffer().then(async (bytes) => {
                    const response = await fetch(`/workbook?token=${encodeURIComponent(token)}`, {
                      method: "POST",
                      body: bytes,
                    });
                    const payload = (await response.json()) as ImportPreviewMessage & { error?: string };
                    if (!response.ok) {
                      setImportPreview(null);
                      setImportError(payload.error ?? "That workbook could not be read.");
                      return;
                    }
                    setImportPreview(payload);
                  });
                }}
                onCommitImport={(tcids) => void send({ type: "commit-import", tcids })}
                onCancelImport={() => {
                  setImportPreview(null);
                  setImportError("");
                  void send({ type: "cancel-import" });
                }}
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
                onImported={() => void send({ type: "list-cases" })} />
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

              <section className="panel" aria-labelledby="case-heading">
                <div className="panel-head">
                  <h2 id="case-heading">Case</h2>
                </div>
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
                <div className="actions">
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
                    onClick={() => {
                      if (openCaseUuid === null) return;
                      setRunSteps([]);
                      setRunSummary(null);
                      setRunning(true);
                      setTab("results");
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
                          await send({ type: "run-case", caseUuid: openCaseUuid });
                        } catch (cause) {
                          setError(cause instanceof Error ? cause.message : String(cause));
                        } finally {
                          setRunning(false);
                        }
                      })();
                    }}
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
                  <button
                    id="record"
                    type="button"
                    disabled={busy || !recordable || (mode === "recording" && !inspecting)}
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
                    disabled={busy || mode !== "recording"}
                    onClick={() => void send({ type: "pause-recording" })}
                  >
                    Pause
                  </button>
                  <button
                    id="save-step"
                    type="button"
                    className="secondary"
                    disabled={busy || mode !== "recording"}
                    onClick={() => void send({ type: "save-step" })}
                  >
                    Save Step
                  </button>
                  <button
                    id="finish"
                    type="button"
                    className="secondary"
                    disabled={busy || (mode !== "recording" && mode !== "paused")}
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
                    disabled={busy || targetState !== "open"}
                    onClick={() => void send({ type: "capture-checkpoint" })}
                  >
                    Screenshot
                  </button>
                  <button
                    id="inspect"
                    type="button"
                    className="secondary"
                    disabled={busy || targetState !== "open" || inspecting}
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

                  const recorded = draftFromRecording(
                    reduced as never,
                    recorderBoundaries.map((boundary, index) => ({
                      from: index,
                      to: index,
                      ...boundary,
                    })),
                    base.title,
                    base,
                  );
                  workspace.applyRecording(recorded, true);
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
                onExtractBlock={(blockId, name, stepIds) =>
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
                  })
                }
                  workspace={workspace}
                  canRecordOver={recordable && !busy && replacingStepId === null && mode !== "recording" && mode !== "paused"}
                  onRecordOver={(stepId) => {
                    setReplacingStepId(stepId);
                    setBrokenLinks([]);
                    setInspecting(false);
                    void send({ type: "start-recording" }).then((result) => {
                      if (result?.ok !== true) setReplacingStepId(null);
                    });
                  }}
                  canRun={openCaseUuid !== null && targetState === "open" && !running}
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
                  {mode !== "recording" && mode !== "paused" && (
                    <StepBuilder
                      workspace={workspace}
                      blocks={blocks}
                      kind={recordingKind}
                      busy={busy}
                      stageBlocks={openCaseUuid === null}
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
                  expansion !== null && expansion.occurrenceId === selectedOccurrence
                    ? expansion
                    : undefined
                }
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
                        setRunSteps([]);
                        setRunSummary(null);
                        setRunning(true);
                        setTab("results");
                        void send({ type: "run-case", caseUuid: openCaseUuid, throughStepId: stepId }).then(
                          () => setRunning(false),
                        );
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
                  {tab === "instructions" ? (
                    <InstructionsPanel workspace={workspace} />
                  ) : (
                    <ResultsPanel
                      workspace={workspace}
                      onGoToStep={goToStep}
                      run={{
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
