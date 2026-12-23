import {
  CREDENTIAL_ROLES,
  type CredentialRole,
  type MissingBinding,
} from "./credentials.js";
import {
  BROWSER_CHANNELS,
  type BrowserChannel,
  type BrowserInstallation,
  type BrowserSettings,
  type Viewport,
} from "./browsers.js";
import type { SetupBoundary } from "./run-plan.js";
import type { CollectionSelection } from "./collection-plan.js";

/** GUI-07: typed commands, acknowledgements and status events over one authenticated channel. */

export const PROTOCOL_VERSION = 1;

export type TargetState = "closed" | "opening" | "open" | "failed";

export interface OpenTargetCommand {
  readonly type: "open-target";
  readonly url: string;
}

export interface CloseTargetCommand {
  readonly type: "close-target";
}

export type RecordingKind = "case" | "block";

export interface SetRecordingKindCommand {
  readonly type: "set-recording-kind";
  readonly kind: RecordingKind;
}

export interface OpenStartPageCommand {
  readonly type: "open-start-page";
}

export interface RefreshBrowsersCommand {
  readonly type: "refresh-browsers";
}

export interface SelectBrowserCommand {
  readonly type: "select-browser";
  readonly channel: BrowserChannel;
  readonly viewport: Viewport;
  readonly replay: "headed" | "headless";
}

export interface ListCredentialsCommand {
  readonly type: "list-credentials";
}

/** CRED-01: create or update a saved value, outside the target document. */
export interface SaveCredentialCommand {
  readonly type: "save-credential";
  readonly referenceId: string | null;
  readonly role: CredentialRole;
  readonly site: string;
  readonly field: string;
  readonly localName: string;
  readonly value: string;
}

/** CRED-01: map a portable reference to a value this project already holds. */
export interface BindCredentialCommand {
  readonly type: "bind-credential";
  readonly referenceId: string;
  readonly fromReferenceId: string;
  readonly role: CredentialRole;
  readonly site: string;
  readonly field: string;
}

export interface RenameCredentialCommand {
  readonly type: "rename-credential";
  readonly referenceId: string;
  readonly localName: string;
}

export interface RevealCredentialCommand {
  readonly type: "reveal-credential";
  readonly referenceId: string;
}

export interface RevokeCredentialCommand {
  readonly type: "revoke-credential";
  readonly referenceId: string;
}

/** CRED-01: fill the control the analyst picked from a bound saved value. */
export interface FillCredentialCommand {
  readonly type: "fill-credential";
  readonly referenceId: string;
}

export interface CancelCredentialRequestCommand {
  readonly type: "cancel-credential-request";
}

/** REC-03: open, abandon or confirm the Save Step review. */
export interface SaveStepCommand {
  readonly type: "save-step";
}

export interface CancelSaveStepCommand {
  readonly type: "cancel-save-step";
}

export interface ConfirmSaveStepCommand {
  readonly type: "confirm-save-step";
  readonly text: string;
  readonly expectedResult?: string;
  readonly captions?: Readonly<Record<string, string>>;
  readonly confirmedValues?: readonly number[];
  /** REC-03: Save as Block stages this step as a reusable definition. */
  readonly block?: { readonly name: string; readonly start: "recorded" | "current" };
}

export interface SetProjectUrlCommand {
  readonly type: "set-project-url";
  readonly url: string;
}

export interface PingCommand {
  readonly type: "ping";
}

/** FORM-01: one pair per running builder session, held in memory only. */
export interface SetCredentialsCommand {
  readonly type: "set-credentials";
  readonly username: string;
  readonly password: string;
}

export interface ClearCredentialsCommand {
  readonly type: "clear-credentials";
}

export interface RecorderCommand {
  readonly type:
    | "start-recording"
    | "pause-recording"
    | "resume-recording"
    | "finish-recording"
    | "cancel-recording"
    | "inspect"
    | "discover-fields"
    | "cancel-run";
}

export interface LibraryCommand {
  readonly type: "list-cases";
  readonly query?: string;
  readonly tag?: string;
  readonly includeArchived?: boolean;
}

/** BLK-01: list the shared blocks, searchable by id, name or tag. */
export interface ListBlocksCommand {
  readonly type: "list-blocks";
  readonly query?: string;
  readonly tag?: string;
}

/** BLK-01: turn the selected steps of the open draft into one named block. */
export interface ExtractBlockCommand {
  readonly type: "extract-block";
  readonly blockId: string;
  readonly name: string;
  readonly stepIds: readonly string[];
  /** The draft as it stands, so unsaved edits are not lost by the swap. */
  readonly definition: unknown;
}

/** MVP-32: let a diagnostic replay continue from the breakpoint it stopped at. */
export interface ResumeRunCommand {
  readonly type: "resume-run";
}

/**
 * REC-04: put the live page where an edit will be made. Sent without `confirm` it
 * previews the setup; with `confirm` it replays that setup with capture off and
 * hands the same page to the recorder.
 */
export interface PreparePositionCommand {
  readonly type: "prepare-position";
  readonly caseUuid: string;
  readonly boundary: SetupBoundary;
  readonly stepId?: string;
  readonly occurrence?: string;
  readonly confirm?: boolean;
}

/** PROJ-05: run this block at the live page and record one reference for it. */
export interface InsertBlockCommand {
  readonly type: "insert-block";
  readonly blockUuid: string;
  readonly bindings: Readonly<Record<string, string>>;
}

/** BLK-02: replace one reference with independent steps in the open draft. */
export interface DetachBlockCommand {
  readonly type: "detach-block";
  readonly occurrenceId: string;
  readonly definition: unknown;
}

/** BLK-03: put a different block in this occurrence's place. */
export interface SwapBlockCommand {
  readonly type: "swap-block";
  readonly occurrenceId: string;
  readonly blockUuid: string;
  readonly definition: unknown;
}

/** REPORT-02: local history, filtered by case, revision, date and result. */
export interface FindRunsCommand {
  readonly type: "find-runs";
  readonly caseUuid?: string;
  readonly revisionId?: string;
  readonly outcome?: string;
  readonly from?: string;
  readonly to?: string;
}

/** BLK-04: list the named data tables, searchable by id or name. */
export interface ListDatasetsCommand {
  readonly type: "list-datasets";
  readonly query?: string;
}

/** BLK-02: what one occurrence of the open draft actually runs, in order. */
export interface ExpandOccurrenceCommand {
  readonly type: "expand-occurrence";
  readonly occurrenceId: string;
  readonly definition: unknown;
}

/** BLK-04: move only the chosen cases onto the block's newer revision. */
export interface UpgradeBlockCommand {
  readonly type: "upgrade-block";
  readonly blockUuid: string;
  readonly toRevisionId: string;
  readonly caseUuids: readonly string[];
}

export interface ReviewBlockCommand {
  readonly type: "review-block";
  readonly block: unknown;
}

export interface PublishBlockCommand {
  readonly type: "publish-block";
  readonly block: unknown;
  readonly token: string;
}

/** BLK-01 / BLK-04: which cases depend on this block, and on which revision. */
export interface BlockUsageCommand {
  readonly type: "block-usage";
  readonly blockUuid: string;
}

export interface CreateCaseCommand {
  readonly type: "create-case";
  readonly tcid: string;
  readonly name: string;
}

export interface CaseRefCommand {
  readonly type: "open-case" | "list-history" | "discard-draft" | "recover-draft";
  readonly caseUuid: string;
}

export interface SaveCaseCommand {
  readonly type: "save-case";
  readonly caseUuid: string;
  readonly definition: unknown;
  readonly expectedActiveRevisionId: string | null;
  readonly note?: string;
}

export interface RestoreRevisionCommand {
  readonly type: "restore-revision";
  readonly caseUuid: string;
  readonly revisionId: string;
}

export interface ArchiveCaseCommand {
  readonly type: "archive-case";
  readonly caseUuid: string;
  readonly archived: boolean;
}

export interface DuplicateCaseCommand {
  readonly type: "duplicate-case";
  readonly caseUuid: string;
  readonly tcid: string;
  readonly name: string;
}

export interface ExportReportCommand {
  readonly type: "export-report";
  readonly caseUuids: readonly string[];
  readonly batchId?: string;
  readonly runId?: string;
}

export interface CaptureCheckpointCommand {
  readonly type: "capture-checkpoint";
  readonly caption?: string;
}

export interface RecaptureCheckpointCommand {
  readonly type: "recapture-checkpoint";
  readonly checkpoint: unknown;
}

export interface RunCaseCommand {
  readonly type: "run-case";
  readonly caseUuid: string;
  /** EDIT-04: omit for a full run; supply one of these for a diagnostic range. */
  readonly throughStepId?: string;
  readonly sectionId?: string;
}

export type CollectionCommand =
  | { readonly type: "list-collections" }
  | { readonly type: "list-batches" }
  | { readonly type: "preview-collection"; readonly selection: CollectionSelection }
  | { readonly type: "launch-collection"; readonly token: string; readonly runSavedDrafts: boolean; readonly saveDrafts?: boolean }
  | { readonly type: "approve-collection"; readonly token: string }
  | { readonly type: "save-selection-suite"; readonly name: string; readonly caseUuids: readonly string[]; readonly suiteUuid?: string; readonly expectedRevisionId?: string };

export interface CollectionsEvent {
  readonly type: "collections";
  readonly cases: readonly { uuid: string; tcid: string; name: string; groupId: string | null; groupName: string; archived: boolean; hasDraft: boolean; activeRevisionId: string | null }[];
  readonly suites: readonly { uuid: string; name: string; revisionId: string; entries: readonly { caseUuid: string; revisionId: string; follow?: boolean }[] }[];
}

export interface CollectionPreviewEvent {
  readonly type: "collection-preview";
  readonly token: string;
  readonly caseCount: number;
  readonly rowCount: number;
  readonly members: readonly { caseUuid: string; tcid: string; groupName: string; rows: number; hasDraft: boolean; blockers: readonly string[] }[];
  readonly problems: readonly string[];
  readonly missing: readonly MissingBinding[];
  readonly approvals: readonly { origin: string; tcids: readonly string[] }[];
}

export interface CollectionFinishedEvent {
  readonly type: "collection-finished";
  readonly completed: number;
  readonly total: number;
}

export interface OpenRunCommand {
  readonly type: "open-run";
  readonly runId: string;
}

export interface SaveDraftCommand {
  readonly type: "save-draft";
  readonly caseUuid: string;
  readonly payload: string;
  readonly baseRevisionId: string | null;
}

export interface ApplyFieldEditsCommand {
  readonly type: "apply-field-edits";
  readonly edits: readonly { selector: string; kind: string; value?: string; checked?: boolean }[];
}

export interface FillFieldsCommand {
  readonly type: "fill-fields";
  readonly mappings: readonly { selector: string; credential: "qa.username" | "qa.password" }[];
}

export type CommandBody =
  | OpenTargetCommand
  | CloseTargetCommand
  | OpenStartPageCommand
  | SetRecordingKindCommand
  | RefreshBrowsersCommand
  | SelectBrowserCommand
  | SetProjectUrlCommand
  | ListCredentialsCommand
  | SaveCredentialCommand
  | BindCredentialCommand
  | RenameCredentialCommand
  | RevealCredentialCommand
  | RevokeCredentialCommand
  | FillCredentialCommand
  | CancelCredentialRequestCommand
  | SaveStepCommand
  | CancelSaveStepCommand
  | ConfirmSaveStepCommand
  | RecoverRecordingCommand
  | DiscardRecordingCommand
  | DiscardPendingCommand
  | PublishRecordingCommand
  | PingCommand
  | SetCredentialsCommand
  | ClearCredentialsCommand
  | RecorderCommand
  | FillFieldsCommand
  | ApplyFieldEditsCommand
  | LibraryCommand
  | ListBlocksCommand
  | ExtractBlockCommand
  | DetachBlockCommand
  | SwapBlockCommand
  | ExpandOccurrenceCommand
  | ListDatasetsCommand
  | FindRunsCommand
  | UpgradeBlockCommand
  | BlockUsageCommand
  | ReviewBlockCommand
  | PublishBlockCommand
  | InsertBlockCommand
  | PreparePositionCommand
  | ResumeRunCommand
  | CreateCaseCommand
  | CaseRefCommand
  | SaveCaseCommand
  | RestoreRevisionCommand
  | ArchiveCaseCommand
  | DuplicateCaseCommand
  | SaveDraftCommand
  | RunCaseCommand
  | CollectionCommand
  | OpenRunCommand
  | CaptureCheckpointCommand
  | RecaptureCheckpointCommand
  | ExportReportCommand
  | ProjectCommand
  | CreateProjectCommand
  | SwitchProjectCommand
  | RenameProjectCommand
  | CreateGroupCommand
  | RenameGroupCommand
  | MoveCaseCommand
  | RemoveGroupCommand;

export interface Command {
  readonly id: string;
  readonly body: CommandBody;
}

export interface Acknowledgement {
  readonly type: "ack";
  readonly id: string;
  readonly ok: boolean;
  readonly error?: string;
}

export interface StatusEvent {
  readonly type: "status";
  readonly target: TargetState;
  readonly targetUrl: string | null;
  readonly environmentLabel: string | null;
  readonly detail?: string;
}

export interface HelloEvent {
  readonly type: "hello";
  readonly protocolVersion: number;
  readonly editorUrl: string;
}

export interface RecorderStep {
  readonly kind: string;
  readonly action?: string;
  /** REC-02: the role is carried so an inserted step keeps its semantic locator. */
  readonly targetRole?: string;
  readonly targetName?: string;
  readonly targetLabel?: string;
  readonly value?: string;
  /** FORM-04: this captured value still needs review. */
  readonly unresolved?: boolean;
  /** NAV-01: the opening navigation suggested by where recording began. */
  readonly provisional?: boolean;
  /** REC-03: which confirmed step this operation belongs to, if any. */
  readonly boundary?: number;
  /** SHOT-01: which checkpoint this screenshot step carries, in stream order. */
  readonly checkpointId?: string;
  readonly caption?: string;
  /** PROJ-05: the block an executed insertion stands for. */
  readonly blockRef?: {
    readonly uuid: string;
    readonly revisionId: string;
    readonly id?: string;
    readonly name?: string;
    readonly follow?: "latest" | "pinned";
  };
  readonly bindings?: Readonly<Record<string, string>>;
  readonly occurrenceId?: string;
}

export interface RecorderBoundaryMessage {
  readonly text?: string;
  readonly expectedResult?: string;
  readonly block?: {
    readonly uuid: string;
    readonly id: string;
    readonly name: string;
    readonly start: "recorded" | "current";
  };
}

export interface RecorderEventMessage {
  readonly type: "recorder";
  /** REC-05: the session any checkpoint of this recording belongs to. */
  readonly sessionId: string;
  readonly mode: "idle" | "recording" | "paused" | "stopped";
  readonly kind: RecordingKind;
  readonly kindLocked: boolean;
  /** REC-03: operations captured since the last confirmed step. */
  readonly pending: number;
  /** REC-03: the steps confirmed so far, in order, with anything staged as a block. */
  readonly boundaries: readonly RecorderBoundaryMessage[];
  /** REC-03: the step waiting to be confirmed in Save Step, if any. */
  readonly review: {
    readonly number: number;
    readonly operations: readonly { kind: string; action?: string; instruction: string }[];
    readonly values: readonly { sequence: number; field: string; value: string }[];
    readonly checkpoints: readonly { id: string; caption: string }[];
    /** PROJ-05: the wording an inserted block saved, offered for this step. */
    readonly suggestion?: string;
  } | null;
  /** CRED-01: the control the analyst asked for a saved value at, if any. */
  readonly pendingCredential: {
    readonly mode: "use" | "create";
    readonly site: string;
    readonly field: string;
    readonly role: CredentialRole;
  } | null;
  readonly steps: readonly RecorderStep[];
  readonly gapFlagged: boolean;
  readonly pauseReason: string | null;
  /** REC-04: setup is running at the live page and nothing is being captured yet. */
  readonly preparing: boolean;
  readonly credentialsSet: boolean;
  /** MVP-26: the insertion that stopped, naming its action and the page it is on. */
  readonly insertion: {
    readonly blockName: string;
    readonly operationNumber: number;
    readonly instruction: string;
    readonly reason: string;
    readonly url: string;
  } | null;
  /** PROJ-05: how many times the strip has asked for the block list. */
  readonly insertRequests: number;
}

export interface FieldCandidateMessage {
  readonly selector: string;
  readonly label: string;
  readonly inputType: string;
  readonly kind: string;
  readonly formName: string;
  readonly groupName: string;
  readonly disabled: boolean;
  readonly readOnly: boolean;
  readonly hidden: boolean;
  readonly editable: boolean;
  readonly options: readonly string[];
  readonly checked: boolean;
  readonly proposed: "qa.username" | "qa.password" | null;
}

export interface FieldsEvent {
  readonly type: "fields";
  readonly candidates: readonly FieldCandidateMessage[];
}

export interface RunSummaryMessage {
  readonly runId: string;
  readonly outcome: string;
  readonly reason: string | null;
  readonly startedAt: string;
  readonly environmentLabel: string;
  readonly stale: boolean;
  /** REPORT-02: the case, revision and row this result belongs to. */
  readonly tcid?: string;
  readonly revisionId?: string;
  readonly datasetRowId?: string | null;
  readonly profile?: string | null;
  readonly caseUuid?: string;
}

export interface BatchRowMessage {
  readonly tcid: string;
  readonly caseName: string;
  readonly caseUuid: string;
  readonly groupName: string;
  readonly datasetRowId: string | null;
  readonly state: "queued" | "active" | "completed";
  readonly outcome: string | null;
  readonly reason: string | null;
  readonly runId: string | null;
  readonly stale: boolean;
}

export interface BatchMessage {
  readonly batchId: string;
  readonly startedAt: string;
  readonly finishedAt: string | null;
  readonly status: "running" | "finished" | "cancelled" | "interrupted";
  readonly outcome: string | null;
  readonly rows: readonly BatchRowMessage[];
}

export interface BatchesEvent {
  readonly type: "batches";
  readonly batches: readonly BatchMessage[];
}

export interface BatchProgressEvent {
  readonly type: "batch-progress";
  readonly batchId: string;
  readonly projectName: string;
  readonly startedAt: string;
  readonly completed: number;
  readonly total: number;
  readonly completedCases: number;
  readonly totalCases: number;
  readonly outcomes: readonly string[];
  readonly active: {
    readonly tcid: string;
    readonly datasetRowId: string | null;
    readonly stepNumber: number;
    readonly stepCount: number;
    readonly instruction: string | null;
  } | null;
}

export interface RunStepMessage {
  readonly evidence?: "available" | "expired";
  readonly stepId: string;
  readonly occurrence?: string;
  readonly instruction: string;
  readonly status: string;
  readonly expected?: string;
  readonly observed?: string;
  readonly reason?: string;
  readonly durationMs: number;
}

export interface RunProgressEvent {
  readonly type: "run-progress";
  readonly caseUuid: string;
  readonly index: number;
  readonly total: number;
  readonly step: RunStepMessage;
}

export interface RunFinishedEvent {
  readonly type: "run-finished";
  readonly diagnostic: boolean;
  readonly caseUuid: string;
  readonly summary: RunSummaryMessage;
  readonly steps: readonly RunStepMessage[];
}

export interface ExportProgressEvent {
  readonly type: "export-progress";
  readonly done: number;
  readonly total: number;
  readonly tcid: string;
}

export interface ExportFinishedEvent {
  readonly type: "export-finished";
  readonly folder: string;
  readonly workbook: string;
  readonly cases: readonly { tcid: string; folder: string; images: number }[];
}

export interface CheckpointEvent {
  readonly type: "checkpoint";
  readonly reason: "captured" | "recaptured";
  readonly checkpoint: unknown;
  readonly previewUrl: string;
}

export interface RunOpenedEvent {
  readonly revisionNumber?: number | null;
  readonly type: "run-opened";
  readonly summary: RunSummaryMessage;
  readonly steps: readonly RunStepMessage[];
}

export interface LibraryCaseRow {
  readonly uuid: string;
  readonly tcid: string;
  readonly name: string;
  readonly suite: string | null;
  readonly tags: readonly string[];
  readonly archived: boolean;
  readonly activeNumber: number | null;
  readonly hasDraft: boolean;
  readonly lastRun: RunSummaryMessage | null;
  readonly destination?: { readonly proposed: string | null };
}

export interface LibraryGroupRow {
  readonly id: string;
  readonly name: string;
  readonly cases: number;
}

export interface LibraryEvent {
  readonly type: "library";
  readonly cases: readonly LibraryCaseRow[];
  /** PROJ-03: the project's flat ordered groups, Ungrouped excluded. */
  readonly groups?: readonly LibraryGroupRow[];
  readonly ungrouped?: number;
}

export interface ProjectRow {
  readonly id: string;
  readonly name: string;
  readonly current: boolean;
  readonly startUrl: string | null;
}

/** REC-05: a checkpointed recording this project can recover or discard. */
export interface RecoverableRecording {
  readonly sessionId: string;
  readonly updatedAt: string;
  readonly kind: RecordingKind;
  readonly steps: number;
  readonly instructions: number;
  readonly caseUuid: string | null;
}

/** REC-05: the checkpoint the analyst chose to recover, for review only. */
export interface RecordingRecoveredEvent {
  readonly type: "recording-recovered";
  readonly sessionId: string;
  readonly payload: string;
  readonly caseUuid: string | null;
}

export interface RecordingsEvent {
  readonly type: "recordings";
  readonly recordings: readonly RecoverableRecording[];
}

/** MVP-32: diagnostic replay stopped in front of an operation marked Pause before. */
export interface RunPausedEvent {
  readonly type: "run-paused";
  readonly caseUuid: string;
  readonly stepId: string;
  readonly instruction: string;
  readonly index: number;
}

/** REC-04: what preparing this position would replay, before anything is opened. */
export interface SetupPreviewEvent {
  readonly type: "setup-preview";
  readonly caseUuid: string;
  readonly boundary: SetupBoundary;
  readonly stepId: string | null;
  readonly setup: readonly string[];
  /** EDIT-04: setup actions whose replay repeats something the application did. */
  readonly repeats: readonly string[];
  readonly blockers: readonly { kind: string; detail: string }[];
}

/** REC-04: the setup ran and the recorder now owns the page at this position. */
export interface PositionPreparedEvent {
  readonly type: "position-prepared";
  readonly caseUuid: string;
  readonly boundary: SetupBoundary;
  readonly stepId: string | null;
}

/** REC-05: the checkpoint could not be written; the live draft is kept for retry. */
export interface CheckpointFailedEvent {
  readonly type: "checkpoint-failed";
  readonly reason: string;
}

/** REC-03: discard the operations captured since the last confirmed step. */
export interface DiscardPendingCommand {
  readonly type: "discard-pending";
}

/** REC-03: publish the reviewed recording — case, group, blocks and links at once. */
export interface PublishRecordingCommand {
  readonly type: "publish-recording";
  /** REC-03: a Block recording publishes one definition and no case. */
  readonly kind?: RecordingKind;
  readonly tcid: string;
  readonly name: string;
  readonly groupId: string | null;
  readonly newGroupName?: string;
  readonly definition: unknown;
  readonly blocks: readonly unknown[];
  readonly sessionId?: string;
}

export interface RecordingPublishedEvent {
  readonly type: "recording-published";
  readonly caseUuid: string;
  readonly revisionId: string;
  readonly blocks: number;
}

export interface RecoverRecordingCommand {
  readonly type: "recover-recording";
  readonly sessionId: string;
}

export interface DiscardRecordingCommand {
  readonly type: "discard-recording";
  readonly sessionId: string;
}

/** CRED-01: what this project has bound, and what the protected store can do. */
export interface CredentialsEvent {
  readonly type: "credentials";
  readonly entries: readonly {
    readonly referenceId: string;
    readonly localName: string;
    readonly role: CredentialRole;
    readonly site: string;
    readonly field: string;
  }[];
  readonly store: { readonly name: string; readonly available: boolean; readonly reason: string | null };
}

/** CRED-01: a reveal answers the one socket that asked, and is never broadcast. */
export interface CredentialRevealedEvent {
  readonly type: "credential-revealed";
  readonly referenceId: string;
  readonly value: string;
}

/** CRED-01: everything a run still needs bound, gathered once with where it is used. */
export interface CredentialsMissingEvent {
  readonly type: "credentials-missing";
  readonly caseUuid: string;
  readonly missing: readonly MissingBinding[];
}

export interface BrowsersEvent {
  readonly type: "browsers";
  readonly installations: readonly BrowserInstallation[];
  readonly settings: BrowserSettings;
  readonly platform: string;
  readonly problem: { readonly reason: string; readonly remedy: string } | null;
}

export interface ProjectsEvent {
  readonly type: "projects";
  readonly projects: readonly ProjectRow[];
}

/** PROJ-01: create, open, rename and switch, all inside one workspace file. */
export interface ProjectCommand {
  readonly type: "list-projects";
}

export interface CreateProjectCommand {
  readonly type: "create-project";
  readonly name: string;
}

export interface SwitchProjectCommand {
  readonly type: "switch-project";
  readonly projectId: string;
}

export interface RenameProjectCommand {
  readonly type: "rename-project";
  readonly projectId: string;
  readonly name: string;
}

/** PROJ-03: group lifecycle and membership. */
export interface CreateGroupCommand {
  readonly type: "create-group";
  readonly name: string;
}

export interface RenameGroupCommand {
  readonly type: "rename-group";
  readonly groupId: string;
  readonly name: string;
}

export interface MoveCaseCommand {
  readonly type: "move-case";
  readonly caseUuid: string;
  readonly groupId: string | null;
}

export interface RemoveGroupCommand {
  readonly type: "remove-group";
  readonly groupId: string;
  readonly destinationGroupId: string | null;
}

export interface BlockInputSummary {
  readonly name: string;
  readonly label?: string;
  readonly type: string;
  readonly required: boolean;
  readonly allowed?: readonly string[];
  readonly default?: string;
}

export interface BlockSummary {
  readonly uuid: string;
  readonly id: string;
  readonly name: string;
  readonly activeRevisionId: string;
  readonly activeNumber: number | null;
  readonly inputs: readonly BlockInputSummary[];
  /** BLK-01: the steps, so the editor can preview them with values bound. */
  readonly steps: unknown;
  readonly usedBy: number;
  readonly definition: unknown;
  readonly revisions: readonly { readonly revisionId: string; readonly number: number }[];
}

export interface RunsFoundEvent {
  readonly type: "runs-found";
  readonly runs: readonly RunSummaryMessage[];
}

export interface BlocksEvent {
  readonly type: "blocks";
  readonly blocks: readonly BlockSummary[];
}

export interface DatasetColumnSummary {
  readonly name: string;
  readonly type: string;
  readonly required?: boolean;
  readonly sensitive?: boolean;
}

export interface DatasetSummary {
  readonly uuid: string;
  readonly id: string;
  readonly name: string;
  readonly activeRevisionId: string;
  readonly activeNumber: number | null;
  readonly columns: readonly DatasetColumnSummary[];
  readonly rows: readonly { id: string; values: Readonly<Record<string, string>> }[];
}

export interface DatasetsEvent {
  readonly type: "datasets";
  readonly datasets: readonly DatasetSummary[];
}

/** BLK-02: the pinned instruction order for one occurrence, as it will execute. */
export interface OccurrenceExpandedEvent {
  readonly type: "occurrence-expanded";
  readonly occurrenceId: string;
  readonly steps: readonly {
    occurrence: string;
    instruction: string;
    depth: number;
    kind: string;
    /** PROJ-05: the block this step belongs to, which nesting makes an inner one. */
    blockUuid: string | null;
    blockRevisionId: string | null;
  }[];
  readonly error: string | null;
}

export interface BlockUsageEntry {
  readonly caseUuid: string;
  readonly tcid: string;
  readonly name: string;
  readonly caseRevisionNumber: number;
  readonly occurrences: readonly {
    occurrenceId: string;
    path: string;
    direct: boolean;
    pinnedRevisionId: string;
    follows: boolean;
  }[];
  /** BLK-04: true when at least one occurrence is behind the active revision. */
  readonly behind: boolean;
  /** BLK-04: what accepting the upgrade would change, for the reviewer. */
  readonly changes: readonly { kind: string; detail: string }[];
}

/** BLK-04: the outcome of publishing an upgrade to the chosen consumers. */
export interface BlockUpgradedEvent {
  readonly type: "block-upgraded";
  readonly blockUuid: string;
  readonly upgraded: readonly { tcid: string; revisionNumber: number }[];
  readonly declined: readonly string[];
  readonly problems: readonly string[];
}

export interface BlockReviewCaseMessage {
  readonly caseUuid: string;
  readonly tcid: string;
  readonly name: string;
  readonly problem: string | null;
}

export interface BlockReviewEvent {
  readonly type: "block-review";
  readonly blockUuid: string;
  readonly token: string;
  readonly following: readonly BlockReviewCaseMessage[];
  readonly pinned: readonly BlockReviewCaseMessage[];
}

export interface BlockPublishedEvent {
  readonly type: "block-published";
  readonly blockUuid: string;
}

export interface BlockUsageEvent {
  readonly type: "block-usage";
  readonly blockUuid: string;
  readonly entries: readonly BlockUsageEntry[];
}

/** BLK-01 to BLK-03: the draft after a block operation reshaped it. */
export interface BlockExtractedEvent {
  readonly type: "block-extracted";
  readonly reason: "extracted" | "detached" | "swapped";
  readonly blockUuid: string;
  readonly blockId: string;
  readonly occurrenceId: string;
  readonly definition: unknown;
}

export interface RevisionSummary {
  readonly revisionId: string;
  readonly number: number;
  readonly note: string | null;
  readonly createdAt: string;
  readonly active: boolean;
}

export interface CaseOpenedEvent {
  readonly type: "case-opened";
  /** "opened" replaces the editor's draft; "saved" only refreshes revision state. */
  readonly reason: "opened" | "saved";
  readonly caseUuid: string;
  readonly tcid: string;
  readonly name: string;
  readonly definition: unknown;
  readonly activeRevisionId: string | null;
  readonly history: readonly RevisionSummary[];
  readonly draftPayload: string | null;
  readonly runs: readonly RunSummaryMessage[];
}

export type ServerEvent =
  | Acknowledgement
  | StatusEvent
  | HelloEvent
  | RecorderEventMessage
  | FieldsEvent
  | LibraryEvent
  | CollectionsEvent
  | CollectionPreviewEvent
  | CollectionFinishedEvent
  | BatchesEvent
  | BatchProgressEvent
  | CaseOpenedEvent
  | RunProgressEvent
  | RunFinishedEvent
  | RunOpenedEvent
  | CheckpointEvent
  | ExportProgressEvent
  | BlocksEvent
  | BlockUsageEvent
  | BlockReviewEvent
  | BlockPublishedEvent
  | BlockUpgradedEvent
  | OccurrenceExpandedEvent
  | DatasetsEvent
  | RunsFoundEvent
  | BlockExtractedEvent
  | ExportFinishedEvent
  | ProjectsEvent
  | BrowsersEvent
  | CredentialsEvent
  | CredentialRevealedEvent
  | CredentialsMissingEvent
  | RecordingsEvent
  | RecordingRecoveredEvent
  | RecordingPublishedEvent
  | SetupPreviewEvent
  | RunPausedEvent
  | PositionPreparedEvent
  | CheckpointFailedEvent;

const SIMPLE_TYPES = new Set([
  "list-projects",
  "list-collections",
  "close-target",
  "open-start-page",
  "refresh-browsers",
  "list-credentials",
  "cancel-credential-request",
  "save-step",
  "cancel-save-step",
  "discard-pending",
  "ping",
  "clear-credentials",
  "start-recording",
  "pause-recording",
  "resume-recording",
  "finish-recording",
  "cancel-recording",
  "inspect",
  "discover-fields",
  "cancel-run",
  "list-batches",
]);

const CASE_REF_TYPES = new Set(["open-case", "list-history", "discard-draft", "recover-draft"]);

/**
 * REC-01 / CRED-02: the only commands the in-page strip may ask for. Every one of
 * them is a mode change the controller already owns. Nothing here binds a value,
 * publishes an edit or reaches the vault, so a forged call can at worst ask for a
 * mode the analyst could have clicked.
 */
export const STRIP_COMMANDS = [
  "start-recording",
  "stop-recording",
  "pause-recording",
  "resume-recording",
  "take-screenshot",
  "save-step",
  "cancel-recording",
  "kind-case",
  "kind-block",
  /** PROJ-05: the strip asks for the block list; the choice is made in the manager. */
  "insert-block",
] as const;

export type StripCommandType = (typeof STRIP_COMMANDS)[number];

export interface StripCommand {
  readonly type: StripCommandType;
}

/** CRED-02: the strip proposes by name only; it carries no payload of its own. */
export function parseStripCommand(raw: unknown): StripCommand | null {
  if (typeof raw !== "object" || raw === null) return null;
  const record = raw as Record<string, unknown>;
  const type = record["type"];
  if (typeof type !== "string") return null;
  if (!(STRIP_COMMANDS as readonly string[]).includes(type)) return null;
  // Anything beyond the name is an attempt to smuggle a payload through the strip.
  if (Object.keys(record).length !== 1) return null;
  return { type: type as StripCommandType };
}

/** GUI-07: validate event type and payload; never accept anything else from the channel. */
export function parseCommand(raw: unknown): Command | null {
  if (typeof raw !== "object" || raw === null) return null;
  const candidate = raw as Record<string, unknown>;
  const id = candidate["id"];
  if (typeof id !== "string" || id === "") return null;

  const body = candidate["body"];
  if (typeof body !== "object" || body === null) return null;
  const record = body as Record<string, unknown>;
  const type = record["type"];
  if (typeof type !== "string") return null;

  if (SIMPLE_TYPES.has(type)) {
    return { id, body: { type } as RecorderCommand };
  }

  if (type === "preview-collection") {
    const selection = record["selection"];
    if (typeof selection !== "object" || selection === null) return null;
    const value = selection as Record<string, unknown>;
    const kind = value["kind"];
    if (kind === "all") return { id, body: { type, selection: { kind } } };
    if (kind === "case" && typeof value["caseUuid"] === "string") return { id, body: { type, selection: { kind, caseUuid: value["caseUuid"] } } };
    if (kind === "group" && (value["groupId"] === null || typeof value["groupId"] === "string")) return { id, body: { type, selection: { kind, groupId: value["groupId"] } } };
    if (kind === "checked" && Array.isArray(value["caseUuids"]) && value["caseUuids"].every((item) => typeof item === "string")) return { id, body: { type, selection: { kind, caseUuids: value["caseUuids"] as string[] } } };
    if (kind === "suite" && Array.isArray(value["entries"]) && value["entries"].every((item) => typeof item === "object" && item !== null && typeof item.caseUuid === "string" && (item.revisionId === undefined || typeof item.revisionId === "string"))) {
      if (value["suiteUuid"] !== undefined && typeof value["suiteUuid"] !== "string") return null;
      return { id, body: { type, selection: { kind, entries: value["entries"] as { caseUuid: string; revisionId?: string }[], ...(typeof value["suiteUuid"] === "string" ? { suiteUuid: value["suiteUuid"] } : {}) } } };
    }
    return null;
  }
  if (type === "launch-collection" && typeof record["token"] === "string" && typeof record["runSavedDrafts"] === "boolean") {
    return { id, body: { type, token: record["token"], runSavedDrafts: record["runSavedDrafts"], ...(record["saveDrafts"] === true ? { saveDrafts: true } : {}) } };
  }
  if (type === "approve-collection" && typeof record["token"] === "string") {
    return { id, body: { type, token: record["token"] } };
  }
  if (type === "save-selection-suite" && typeof record["name"] === "string" && Array.isArray(record["caseUuids"]) && record["caseUuids"].every((item) => typeof item === "string") && (record["suiteUuid"] === undefined || typeof record["suiteUuid"] === "string") && (record["expectedRevisionId"] === undefined || typeof record["expectedRevisionId"] === "string")) {
    return { id, body: { type, name: record["name"], caseUuids: record["caseUuids"] as string[], ...(typeof record["suiteUuid"] === "string" ? { suiteUuid: record["suiteUuid"] } : {}), ...(typeof record["expectedRevisionId"] === "string" ? { expectedRevisionId: record["expectedRevisionId"] } : {}) } };
  }

  if (type === "publish-recording") {
    for (const field of ["tcid", "name"]) {
      if (typeof record[field] !== "string" || (record[field] as string).trim() === "") return null;
    }
    const group = record["groupId"];
    if (group !== null && typeof group !== "string") return null;
    if (record["definition"] === undefined) return null;
    if (!Array.isArray(record["blocks"])) return null;
    const newGroupName = record["newGroupName"];
    if (newGroupName !== undefined && typeof newGroupName !== "string") return null;
    const sessionId = record["sessionId"];
    if (sessionId !== undefined && typeof sessionId !== "string") return null;
    const kind = record["kind"];
    if (kind !== undefined && kind !== "case" && kind !== "block") return null;
    return {
      id,
      body: {
        type: "publish-recording",
        ...(kind === undefined ? {} : { kind }),
        tcid: record["tcid"] as string,
        name: record["name"] as string,
        groupId: group,
        definition: record["definition"],
        blocks: record["blocks"] as readonly unknown[],
        ...(newGroupName === undefined ? {} : { newGroupName }),
        ...(sessionId === undefined ? {} : { sessionId }),
      },
    };
  }

  if (type === "recover-recording" || type === "discard-recording") {
    if (typeof record["sessionId"] !== "string") return null;
    return { id, body: { type, sessionId: record["sessionId"] } };
  }

  if (type === "confirm-save-step") {
    if (typeof record["text"] !== "string") return null;
    const expected = record["expectedResult"];
    const captions = record["captions"];
    const confirmed = record["confirmedValues"];
    if (expected !== undefined && typeof expected !== "string") return null;
    if (captions !== undefined && (typeof captions !== "object" || captions === null)) return null;
    if (confirmed !== undefined && !Array.isArray(confirmed)) return null;
    if (confirmed !== undefined && confirmed.some((entry) => typeof entry !== "number")) return null;

    const block = record["block"] as Record<string, unknown> | undefined;
    if (block !== undefined) {
      if (typeof block["name"] !== "string" || block["name"].trim() === "") return null;
      if (block["start"] !== "recorded" && block["start"] !== "current") return null;
    }

    return {
      id,
      body: {
        type: "confirm-save-step",
        text: record["text"],
        ...(expected === undefined ? {} : { expectedResult: expected }),
        ...(captions === undefined ? {} : { captions: captions as Record<string, string> }),
        ...(confirmed === undefined ? {} : { confirmedValues: confirmed as number[] }),
        ...(block === undefined
          ? {}
          : {
              block: {
                name: block["name"] as string,
                start: block["start"] as "recorded" | "current",
              },
            }),
      },
    };
  }

  if (type === "save-credential") {
    const reference = record["referenceId"];
    if (reference !== null && typeof reference !== "string") return null;
    if (!(CREDENTIAL_ROLES as readonly string[]).includes(record["role"] as string)) return null;
    for (const field of ["site", "field", "localName", "value"]) {
      if (typeof record[field] !== "string") return null;
    }
    return {
      id,
      body: {
        type: "save-credential",
        referenceId: reference,
        role: record["role"] as CredentialRole,
        site: record["site"] as string,
        field: record["field"] as string,
        localName: record["localName"] as string,
        value: record["value"] as string,
      },
    };
  }

  if (type === "bind-credential") {
    if (!(CREDENTIAL_ROLES as readonly string[]).includes(record["role"] as string)) return null;
    for (const field of ["referenceId", "fromReferenceId", "site", "field"]) {
      if (typeof record[field] !== "string") return null;
    }
    return {
      id,
      body: {
        type: "bind-credential",
        referenceId: record["referenceId"] as string,
        fromReferenceId: record["fromReferenceId"] as string,
        role: record["role"] as CredentialRole,
        site: record["site"] as string,
        field: record["field"] as string,
      },
    };
  }

  if (type === "rename-credential") {
    if (typeof record["referenceId"] !== "string" || typeof record["localName"] !== "string") return null;
    return {
      id,
      body: {
        type: "rename-credential",
        referenceId: record["referenceId"],
        localName: record["localName"],
      },
    };
  }

  if (type === "reveal-credential" || type === "revoke-credential" || type === "fill-credential") {
    if (typeof record["referenceId"] !== "string") return null;
    return { id, body: { type, referenceId: record["referenceId"] } };
  }

  if (type === "set-recording-kind") {
    const kind = record["kind"];
    if (kind !== "case" && kind !== "block") return null;
    return { id, body: { type: "set-recording-kind", kind } };
  }

  if (type === "set-project-url") {
    if (typeof record["url"] !== "string") return null;
    return { id, body: { type: "set-project-url", url: record["url"] } };
  }

  if (type === "select-browser") {
    const channel = record["channel"];
    const viewport = record["viewport"] as Record<string, unknown> | undefined;
    const replay = record["replay"];
    if (!(BROWSER_CHANNELS as readonly unknown[]).includes(channel)) return null;
    if (typeof viewport !== "object" || viewport === null) return null;
    if (typeof viewport["width"] !== "number" || typeof viewport["height"] !== "number") return null;
    if (replay !== "headed" && replay !== "headless") return null;
    return {
      id,
      body: {
        type: "select-browser",
        channel: channel as BrowserChannel,
        viewport: { width: viewport["width"], height: viewport["height"] },
        replay,
      },
    };
  }

  if (type === "open-target") {
    if (typeof record["url"] !== "string") return null;
    return { id, body: { type: "open-target", url: record["url"] } };
  }

  if (type === "create-project" || type === "create-group") {
    if (typeof record["name"] !== "string") return null;
    return { id, body: { type, name: record["name"] } as CreateProjectCommand | CreateGroupCommand };
  }

  if (type === "switch-project") {
    if (typeof record["projectId"] !== "string") return null;
    return { id, body: { type: "switch-project", projectId: record["projectId"] } };
  }

  if (type === "rename-project") {
    if (typeof record["projectId"] !== "string" || typeof record["name"] !== "string") return null;
    return {
      id,
      body: { type: "rename-project", projectId: record["projectId"], name: record["name"] },
    };
  }

  if (type === "rename-group") {
    if (typeof record["groupId"] !== "string" || typeof record["name"] !== "string") return null;
    return { id, body: { type: "rename-group", groupId: record["groupId"], name: record["name"] } };
  }

  if (type === "move-case") {
    const group = record["groupId"];
    if (typeof record["caseUuid"] !== "string") return null;
    if (group !== null && typeof group !== "string") return null;
    return { id, body: { type: "move-case", caseUuid: record["caseUuid"], groupId: group } };
  }

  if (type === "remove-group") {
    const destination = record["destinationGroupId"];
    if (typeof record["groupId"] !== "string") return null;
    if (destination !== null && typeof destination !== "string") return null;
    return {
      id,
      body: {
        type: "remove-group",
        groupId: record["groupId"],
        destinationGroupId: destination,
      },
    };
  }

  if (type === "set-credentials") {
    if (typeof record["username"] !== "string" || typeof record["password"] !== "string") return null;
    return { id, body: { type: "set-credentials", username: record["username"], password: record["password"] } };
  }

  if (type === "fill-fields") {
    const mappings = record["mappings"];
    if (!Array.isArray(mappings)) return null;
    const cleaned: { selector: string; credential: "qa.username" | "qa.password" }[] = [];
    for (const entry of mappings) {
      if (typeof entry !== "object" || entry === null) return null;
      const row = entry as Record<string, unknown>;
      const selector = row["selector"];
      const credential = row["credential"];
      if (typeof selector !== "string" || selector === "") return null;
      if (credential !== "qa.username" && credential !== "qa.password") return null;
      cleaned.push({ selector, credential });
    }
    return { id, body: { type: "fill-fields", mappings: cleaned } };
  }

  if (type === "list-cases") {
    const body: LibraryCommand = {
      type: "list-cases",
      ...(typeof record["query"] === "string" ? { query: record["query"] } : {}),
      ...(typeof record["tag"] === "string" ? { tag: record["tag"] } : {}),
      ...(record["includeArchived"] === true ? { includeArchived: true } : {}),
    };
    return { id, body };
  }

  if (type === "list-blocks") {
    const body: ListBlocksCommand = {
      type: "list-blocks",
      ...(typeof record["query"] === "string" ? { query: record["query"] } : {}),
      ...(typeof record["tag"] === "string" ? { tag: record["tag"] } : {}),
    };
    return { id, body };
  }

  if (type === "resume-run") return { id, body: { type: "resume-run" } };

  if (type === "prepare-position") {
    const caseUuid = record["caseUuid"];
    const boundary = record["boundary"];
    if (typeof caseUuid !== "string" || caseUuid === "") return null;
    if (boundary !== "before" && boundary !== "after" && boundary !== "replace" && boundary !== "append") {
      return null;
    }
    const stepId = record["stepId"];
    const occurrence = record["occurrence"];
    if (stepId !== undefined && (typeof stepId !== "string" || stepId === "")) return null;
    if (occurrence !== undefined && typeof occurrence !== "string") return null;
    if (boundary !== "append" && typeof stepId !== "string") return null;
    return {
      id,
      body: {
        type: "prepare-position",
        caseUuid,
        boundary,
        ...(typeof stepId === "string" ? { stepId } : {}),
        ...(typeof occurrence === "string" && occurrence !== "" ? { occurrence } : {}),
        ...(record["confirm"] === true ? { confirm: true } : {}),
      },
    };
  }

  if (type === "insert-block") {
    const blockUuid = record["blockUuid"];
    if (typeof blockUuid !== "string" || blockUuid === "") return null;
    const bindings = record["bindings"];
    if (typeof bindings !== "object" || bindings === null || Array.isArray(bindings)) return null;
    const entries = Object.entries(bindings as Record<string, unknown>);
    if (entries.some(([, value]) => typeof value !== "string")) return null;
    return {
      id,
      body: {
        type: "insert-block",
        blockUuid,
        bindings: Object.fromEntries(entries) as Record<string, string>,
      },
    };
  }

  if (type === "block-usage") {
    if (typeof record["blockUuid"] !== "string" || record["blockUuid"] === "") return null;
    return { id, body: { type: "block-usage", blockUuid: record["blockUuid"] } };
  }

  if (type === "extract-block") {
    const stepIds = record["stepIds"];
    if (typeof record["blockId"] !== "string" || record["blockId"] === "") return null;
    if (typeof record["name"] !== "string" || record["name"] === "") return null;
    if (!Array.isArray(stepIds) || stepIds.length === 0) return null;
    if (!stepIds.every((entry) => typeof entry === "string")) return null;
    if (typeof record["definition"] !== "object" || record["definition"] === null) return null;
    return {
      id,
      body: {
        type: "extract-block",
        blockId: record["blockId"],
        name: record["name"],
        stepIds: stepIds as readonly string[],
        definition: record["definition"],
      },
    };
  }

  if (type === "detach-block") {
    if (typeof record["occurrenceId"] !== "string" || record["occurrenceId"] === "") return null;
    if (typeof record["definition"] !== "object" || record["definition"] === null) return null;
    return {
      id,
      body: {
        type: "detach-block",
        occurrenceId: record["occurrenceId"],
        definition: record["definition"],
      },
    };
  }

  if (type === "swap-block") {
    if (typeof record["occurrenceId"] !== "string" || record["occurrenceId"] === "") return null;
    if (typeof record["blockUuid"] !== "string" || record["blockUuid"] === "") return null;
    if (typeof record["definition"] !== "object" || record["definition"] === null) return null;
    return {
      id,
      body: {
        type: "swap-block",
        occurrenceId: record["occurrenceId"],
        blockUuid: record["blockUuid"],
        definition: record["definition"],
      },
    };
  }

  if (type === "find-runs") {
    const body: FindRunsCommand = {
      type: "find-runs",
      ...(typeof record["caseUuid"] === "string" ? { caseUuid: record["caseUuid"] } : {}),
      ...(typeof record["revisionId"] === "string" ? { revisionId: record["revisionId"] } : {}),
      ...(typeof record["outcome"] === "string" ? { outcome: record["outcome"] } : {}),
      ...(typeof record["from"] === "string" ? { from: record["from"] } : {}),
      ...(typeof record["to"] === "string" ? { to: record["to"] } : {}),
    };
    return { id, body };
  }

  if (type === "list-datasets") {
    const body: ListDatasetsCommand = {
      type: "list-datasets",
      ...(typeof record["query"] === "string" ? { query: record["query"] } : {}),
    };
    return { id, body };
  }

  if (type === "expand-occurrence") {
    if (typeof record["occurrenceId"] !== "string" || record["occurrenceId"] === "") return null;
    if (typeof record["definition"] !== "object" || record["definition"] === null) return null;
    return {
      id,
      body: {
        type: "expand-occurrence",
        occurrenceId: record["occurrenceId"],
        definition: record["definition"],
      },
    };
  }

  if (type === "review-block" || type === "publish-block") {
    const block = record["block"];
    if (typeof block !== "object" || block === null) return null;
    if (type === "review-block") return { id, body: { type, block } };
    const token = record["token"];
    return typeof token === "string" ? { id, body: { type, block, token } } : null;
  }

  if (type === "upgrade-block") {
    const caseUuids = record["caseUuids"];
    if (typeof record["blockUuid"] !== "string" || record["blockUuid"] === "") return null;
    if (typeof record["toRevisionId"] !== "string" || record["toRevisionId"] === "") return null;
    if (!Array.isArray(caseUuids) || !caseUuids.every((entry) => typeof entry === "string")) return null;
    return {
      id,
      body: {
        type: "upgrade-block",
        blockUuid: record["blockUuid"],
        toRevisionId: record["toRevisionId"],
        caseUuids: caseUuids as readonly string[],
      },
    };
  }

  if (type === "create-case" || type === "duplicate-case") {
    if (typeof record["tcid"] !== "string" || record["tcid"] === "") return null;
    if (typeof record["name"] !== "string") return null;
    if (type === "duplicate-case") {
      if (typeof record["caseUuid"] !== "string") return null;
      return {
        id,
        body: { type, caseUuid: record["caseUuid"], tcid: record["tcid"], name: record["name"] },
      };
    }
    return { id, body: { type, tcid: record["tcid"], name: record["name"] } };
  }

  if (CASE_REF_TYPES.has(type)) {
    if (typeof record["caseUuid"] !== "string" || record["caseUuid"] === "") return null;
    return {
      id,
      body: { type: type as CaseRefCommand["type"], caseUuid: record["caseUuid"] },
    };
  }

  if (type === "save-case") {
    if (typeof record["caseUuid"] !== "string") return null;
    if (typeof record["definition"] !== "object" || record["definition"] === null) return null;
    const expected = record["expectedActiveRevisionId"];
    if (expected !== null && typeof expected !== "string") return null;
    return {
      id,
      body: {
        type: "save-case",
        caseUuid: record["caseUuid"],
        definition: record["definition"],
        expectedActiveRevisionId: expected,
        ...(typeof record["note"] === "string" ? { note: record["note"] } : {}),
      },
    };
  }

  if (type === "apply-field-edits") {
    const edits = record["edits"];
    if (!Array.isArray(edits)) return null;
    const cleaned: { selector: string; kind: string; value?: string; checked?: boolean }[] = [];
    for (const entry of edits) {
      if (typeof entry !== "object" || entry === null) return null;
      const row = entry as Record<string, unknown>;
      if (typeof row["selector"] !== "string" || row["selector"] === "") return null;
      if (typeof row["kind"] !== "string") return null;
      cleaned.push({
        selector: row["selector"],
        kind: row["kind"],
        ...(typeof row["value"] === "string" ? { value: row["value"] } : {}),
        ...(typeof row["checked"] === "boolean" ? { checked: row["checked"] } : {}),
      });
    }
    return { id, body: { type: "apply-field-edits", edits: cleaned } };
  }

  if (type === "export-report") {
    const caseUuids = record["caseUuids"];
    if (!Array.isArray(caseUuids) || caseUuids.some((entry) => typeof entry !== "string")) return null;
    const { batchId, runId } = record;
    return {
      id,
      body: {
        type: "export-report",
        caseUuids: caseUuids as string[],
        ...(typeof batchId === "string" ? { batchId } : {}),
        ...(typeof runId === "string" ? { runId } : {}),
      },
    };
  }

  if (type === "capture-checkpoint") {
    return {
      id,
      body: {
        type: "capture-checkpoint",
        ...(typeof record["caption"] === "string" ? { caption: record["caption"] } : {}),
      },
    };
  }

  if (type === "recapture-checkpoint") {
    if (typeof record["checkpoint"] !== "object" || record["checkpoint"] === null) return null;
    return { id, body: { type: "recapture-checkpoint", checkpoint: record["checkpoint"] } };
  }

  if (type === "run-case") {
    if (typeof record["caseUuid"] !== "string" || record["caseUuid"] === "") return null;
    return {
      id,
      body: {
        type: "run-case",
        caseUuid: record["caseUuid"],
        ...(typeof record["throughStepId"] === "string" ? { throughStepId: record["throughStepId"] } : {}),
        ...(typeof record["sectionId"] === "string" ? { sectionId: record["sectionId"] } : {}),
      },
    };
  }

  if (type === "open-run") {
    if (typeof record["runId"] !== "string" || record["runId"] === "") return null;
    return { id, body: { type: "open-run", runId: record["runId"] } };
  }

  if (type === "restore-revision") {
    if (typeof record["caseUuid"] !== "string" || typeof record["revisionId"] !== "string") return null;
    return {
      id,
      body: { type: "restore-revision", caseUuid: record["caseUuid"], revisionId: record["revisionId"] },
    };
  }

  if (type === "archive-case") {
    if (typeof record["caseUuid"] !== "string" || typeof record["archived"] !== "boolean") return null;
    return { id, body: { type: "archive-case", caseUuid: record["caseUuid"], archived: record["archived"] } };
  }

  if (type === "save-draft") {
    if (typeof record["caseUuid"] !== "string" || typeof record["payload"] !== "string") return null;
    const base = record["baseRevisionId"];
    if (base !== null && typeof base !== "string") return null;
    return {
      id,
      body: {
        type: "save-draft",
        caseUuid: record["caseUuid"],
        payload: record["payload"],
        baseRevisionId: base,
      },
    };
  }

  return null;
}
