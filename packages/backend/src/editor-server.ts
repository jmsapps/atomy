import { randomUUID } from "node:crypto";
import type { AssetVault } from "./asset-vault.js";
import { graphFor, writeGraphPackage } from "./graph-package.js";
import { readDefinitionWorkbook, writeDefinitionWorkbook } from "./definition-workbook.js";
import {
  commitPackageImport,
  openImport,
  reviewImport,
  supplyShared,
  type ImportSession,
  type PackageDecisions,
} from "./import-review.js";
import {
  confirmMigration,
  describeMigration,
  MigrationRefused,
  stageMigration,
} from "./migration.js";
import { toCaseYaml } from "./definition-io.js";
import { createReadStream, existsSync } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { extname, join, normalize, resolve, sep } from "node:path";
import type { Duplex } from "node:stream";
import { createHash, timingSafeEqual } from "node:crypto";
import type { BlockDefinition, CaseDefinition } from "@atomy/core";
import {
  blockRevisionDiff,
  blockWording,
  isPageOpening,
  referencesIn,
  suggestedBindings,
  unlockedInputs,
  expandCase,
  ExpansionError,
  instructionFor,
  selectedRows,
  previewCollection,
  definitionToDraft,
  draftErrors,
  draftFromRecording,
  draftToDefinition,
  withNewBlocks,
  type BlockResolver,
  stageBlock,
  type CaseDraft,
  freezeCollection,
  preflight,
  detachOccurrence,
  newSessionToken,
  newUuid,
  parseCommand,
  parseTargetUrl,
  PROTOCOL_VERSION,
  credentialIdsIn,
  isConnected,
  isLegacyAlias,
  missingBindings,
  sameSite,
  siteOf,
  lacksOwnPage,
  newCredentialId,
  resolveInstructions,
  startingOrigin,
  validateBinding,
  swapOccurrence,
  upgradeOccurrences,
  type CredentialReference,
  type MissingBinding,
  type NeededUse,
  type NewStep,
  type RecordingKind,
  type RunPlan,
  type Step,
  type CollectionSelection,
  type CollectionPreview,
  type CollectionMember,
  type ServerEvent,
  type ValueConnection,
  type ValueNeed,
  type PreparePositionCommand,
  type SetupPlan,
  valueRequest,
  explainOutcome,
  rollUpVerdicts,
  type BatchMessage,
  type BatchProgressEvent,
} from "@atomy/core";
import { WebSocketServer, type WebSocket } from "ws";
import { TargetController } from "./target-controller.js";
import { BrowserService } from "./browser-service.js";
import { SavedValues, SavedValuesUnreachable, type ResolvedValues, type ValueUse } from "./saved-values.js";
import { NoProtectedStore, SecretMissing, type ProtectedStore } from "./secret-store.js";
import { startPageHtml } from "./start-page.js";
import type { NeededValue, PublishedRecording, RecorderDesk, RecordingPublication, ValueReview } from "./recorder-desk.js";
import type { RecorderSession, RecordingCheckpoint } from "./recorder-session.js";
import {
  StaleWriteError,
  type ProjectView,
  type StoredRun,
  type StoredBatch,
  type WorkspaceStore,
} from "./workspace-store.js";
import { isBatchAlive, runBatch } from "./batch.js";
import { runCase, type RunRecord, type RunStepRecord } from "./runner.js";
import {
  executeAction,
  executeAssertion,
  settle,
  type ExecutionContext,
  locatorFor,
  StepFailure,
} from "./step-execution.js";
import { replayProblem, replaySetup, replayStep, type SetupValues } from "./setup-replay.js";
import {
  freezePlan,
  resolveSetup,
  type EditPosition,
  type RunRange,
  type SetupBoundary,
} from "@atomy/core";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { exportRunFolder } from "./report-export.js";
import { selectBatch, selectLatest, selectRun } from "./report-selection.js";
import { renderInstructions } from "./report-documents.js";
import type { Page } from "playwright";

function summaryOf(run: StoredRun | (RunRecord & { stale: boolean })) {
  return {
    runId: run.runId,
    outcome: run.outcome,
    reason: run.reason,
    explanation: explainOutcome(run),
    startedAt: run.startedAt,
    environmentLabel: run.environmentLabel,
    stale: run.stale,
    tcid: run.tcid,
    revisionId: run.revisionId,
    datasetRowId: run.datasetRowId ?? null,
    profile: run.profile ?? null,
    caseUuid: run.caseUuid,
  };
}

function batchMessage(batch: StoredBatch): BatchMessage {
  const rows = batch.rows.map(({ state, groupName, planned, run }) => ({
    tcid: planned.tcid,
    caseName: planned.caseName,
    caseUuid: planned.caseUuid,
    groupName,
    datasetRowId: planned.datasetRowId,
    state,
    outcome: run?.outcome ?? null,
    reason: run?.reason ?? null,
    explanation: run === null ? null : explainOutcome(run),
    runId: run?.runId ?? null,
    stale: run?.stale ?? false,
  }));
  return {
    batchId: batch.batchId,
    startedAt: batch.startedAt,
    finishedAt: batch.finishedAt,
    status: batch.status,
    outcome: batch.status === "running" ? null : rollUpVerdicts(
      rows.map((row) => row.outcome ?? "not-executed"),
      { cancelledDispatch: batch.cancelledDispatch },
    ),
    rows,
  };
}

/** AT-06: a run that cannot even be planned is blocked, with the path that says why. */
function blockedExpansion(
  definition: CaseDefinition,
  profile: { baseUrl: string; environmentLabel: string },
  cause: ExpansionError,
): RunRecord {
  return {
    runId: randomUUID(),
    caseUuid: definition.uuid,
    tcid: definition.id,
    caseName: definition.name,
    revisionId: definition.revisionId,
    environmentLabel: profile.environmentLabel,
    baseUrl: profile.baseUrl,
    startedAt: new Date().toISOString(),
    durationMs: 0,
    outcome: "blocked",
    reason: `${cause.message} — at ${cause.path}`,
    datasetRowId: null,
    profile: profile.environmentLabel,
    browser: null,
    blockPins: [],
    steps: [],
  };
}

function stepMessage(step: RunStepRecord) {
  return {
    stepId: step.stepId,
    occurrence: step.occurrence,
    instruction: step.instruction,
    status: step.status,
    ...(step.expected === undefined ? {} : { expected: step.expected }),
    ...(step.observed === undefined ? {} : { observed: step.observed }),
    ...(step.reason === undefined ? {} : { reason: step.reason }),
    ...evidenceOf(step.evidencePath),
    durationMs: step.durationMs,
  };
}

function evidenceOf(path: string | undefined): { readonly evidence?: "available" | "expired" } {
  if (path === undefined || path === "") return {};
  return { evidence: existsSync(path) ? "available" : "expired" };
}

const MEDIA_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

export interface EditorServerOptions {
  /** Directory holding the built GUI. Assets are local; nothing is fetched remotely. */
  readonly guiRoot: string;
  readonly controller: TargetController;
  /** Supplying a recorder enables the REC and FORM commands. */
  readonly recorder?: RecorderSession;
  /** Supplying a store enables the LIB, EDIT and STORE commands. */
  readonly store?: WorkspaceStore;
  /** STORE-02: where approved images live; imports and exports go through it. */
  readonly assets?: AssetVault;
  readonly workspaceId?: string;
  /** Runs are headed for QA; automated verification sets this. */
  readonly runHeadless?: boolean;
  /** BROWSER-01: the one configuration service recording, setup and runs share. */
  readonly browsers?: BrowserService;
  /** CRED-01: where saved values are kept. Defaults to "no protected storage". */
  readonly secrets?: ProtectedStore;
  /** Where REPORT-02 folders are written. */
  readonly reportsRoot?: string;
  /** 0 selects a free loopback port (GUI-01). */
  readonly port?: number;
  /** Prefills the target field from the --url launch argument (GUI-01). */
  readonly prefillUrl?: string;
  readonly openManager?: (url: string) => void;
  readonly openFolder?: (folder: string) => Promise<void>;
}

export interface EditorAddress {
  readonly url: string;
  readonly port: number;
  readonly token: string;
}

function constantTimeEquals(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

/**
 * The localhost editor service (GUI-01, GUI-07, OPS-01).
 *
 * Loopback only, a per-session token on every privileged exchange, and an Origin
 * check on the socket upgrade. The application under test talks to none of this.
 */
async function readUpload(request: IncomingMessage, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += (chunk as Buffer).length;
    if (size > limit) throw new Error("The upload exceeds the size limit.");
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks, size);
}

const PLACES = { before: "Record before", after: "Record after", replace: "Record over", append: "Record at the end" } as const;

function placeWording(
  definition: CaseDefinition,
  { boundary, stepId, occurrence }: Pick<PreparePositionCommand, "boundary" | "stepId" | "occurrence">,
): string {
  if (boundary === "append") return PLACES.append;
  const instructions = definition.sections.flatMap((section) => resolveInstructions(section));
  const at = occurrence === undefined ? instructions.findIndex(({ operationIds }) => operationIds.includes(stepId ?? "")) : -1;
  return `${PLACES[boundary]} ${at === -1 ? "this step" : `Step ${at + 1}`}`;
}

interface ProjectValueUse extends NeededUse {
  readonly caseUuid: string;
  readonly declared: readonly CredentialReference[];
}

function fills(use: NeededUse, need: Pick<MissingBinding, "referenceId" | "site">): boolean {
  return use.referenceId === need.referenceId && sameSite(use.destination, need.site);
}

async function readImportPackage(request: IncomingMessage) {
  const staged = await stageMigration(await readUpload(request, 50_200_000));
  if (!staged.summary.ok) throw new MigrationRefused(staged.summary.problems);
  return { graph: confirmMigration(staged), migration: describeMigration(staged.summary) };
}

export class EditorServer {
  readonly #options: EditorServerOptions;
  readonly #token = newSessionToken();
  readonly #sockets = new Set<WebSocket>();
  #http: Server | null = null;
  #wss: WebSocketServer | null = null;
  #address: EditorAddress | null = null;
  #cancelRun: AbortController | null = null;
  #batchProgress: BatchProgressEvent | null = null;
  readonly #approvedPackageRuns = new Set<string>();
  readonly #reportFolders = new Set<string>();
  #importSession: { workspaceId: string; session: ImportSession; migration: readonly string[] } | null = null;
  readonly #collectionPreviews = new WeakMap<WebSocket, { token: string; workspaceId: string; selection: CollectionSelection; preview: CollectionPreview; draftVersions: string }>();
  readonly #askedValues = new WeakMap<WebSocket, readonly MissingBinding[]>();
  #targetOrigin: string | null = null;
  #setupRun: Promise<void> = Promise.resolve();
  #unsubscribe: (() => void) | null = null;
  readonly #browsers: BrowserService;
  readonly #saved: SavedValues;
  readonly #targetUses = new Set<ValueUse>();

  constructor(options: EditorServerOptions) {
    this.#options = options;
    this.#saved = new SavedValues(options.secrets ?? new NoProtectedStore());
    this.#browsers =
      options.browsers ??
      new BrowserService({
        settings: { replay: options.runHeadless === true ? "headless" : "headed" },
      });
  }

  get address(): EditorAddress | null {
    return this.#address;
  }

  async start(): Promise<EditorAddress> {
    this.#options.store?.recoverInterruptedBatches(isBatchAlive);
    const http = createServer((request, response) => {
      this.#serve(request, response).catch(() => {
        response.writeHead(500, { "content-type": "text/plain" }).end("editor error");
      });
    });

    await new Promise<void>((ready, failed) => {
      http.once("error", failed);
      http.listen(this.#options.port ?? 0, "127.0.0.1", ready);
    });

    const bound = http.address();
    if (bound === null || typeof bound === "string") {
      await new Promise<void>((done) => http.close(() => done()));
      throw new Error("the editor could not bind a loopback port");
    }

    const url = `http://127.0.0.1:${bound.port}/?token=${this.#token}`;
    this.#http = http;
    this.#address = { url, port: bound.port, token: this.#token };

    const wss = new WebSocketServer({ noServer: true });
    this.#wss = wss;
    http.on("upgrade", (request, socket, head) => this.#upgrade(request, socket, head));
    wss.on("connection", (socket) => this.#connect(socket));

    this.#options.controller.editorOrigin = this.#editorOrigin();
    this.#connectDesk();
    this.#options.recorder?.onChange(() => this.#publishRecorder());

    this.#unsubscribe = this.#options.controller.onChange((snapshot) => {
      if (snapshot.state !== "open") this.#releaseTargetValues();
      this.#broadcast({
        type: "status",
        target: snapshot.state,
        targetUrl: snapshot.url,
        environmentLabel: snapshot.environmentLabel,
        ...(snapshot.detail === undefined ? {} : { detail: snapshot.detail }),
      });
      const origin = snapshot.url === null ? null : siteOf(snapshot.url);
      if (origin === this.#targetOrigin) return;
      this.#targetOrigin = origin;
      this.#publishReadiness();
    });

    return this.#address;
  }

  #editorOrigin(): string {
    return `http://127.0.0.1:${this.#address?.port ?? 0}`;
  }

  #authorized(request: IncomingMessage): boolean {
    const site = request.headers["sec-fetch-site"];
    if (site !== undefined && site !== "same-origin" && site !== "none") return false;
    const prefix = `${this.#cookieName()}=`;
    const session = request.headers.cookie?.split("; ").find((entry) => entry.startsWith(prefix));
    return session !== undefined && constantTimeEquals(session.slice(prefix.length), this.#token);
  }

  #cookieName(): string {
    return `atomy_session_${this.#address?.port ?? 0}`;
  }

  #signIn(requested: URL, response: ServerResponse): void {
    const accepted = constantTimeEquals(requested.searchParams.get("token") ?? "", this.#token);
    const destination = new URL(requested);
    destination.searchParams.delete("token");
    response
      .writeHead(303, {
        location: destination.href,
        "cache-control": "no-store",
        "referrer-policy": "no-referrer",
        ...(accepted
          ? { "set-cookie": `${this.#cookieName()}=${this.#token}; Path=/; HttpOnly; SameSite=Strict` }
          : {}),
      })
      .end();
  }

  async #serve(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const origin = request.headers.origin;
    if (origin !== undefined && origin !== this.#editorOrigin()) {
      response.writeHead(403, { "content-type": "text/plain" }).end("forbidden origin");
      return;
    }

    const requested = new URL(request.url ?? "/", this.#editorOrigin());

    if (requested.pathname === "/session") {
      if (!this.#authorized(request)) {
        response.writeHead(401, { "content-type": "application/json" }).end('{"error":"unauthorized"}');
        return;
      }
      response.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" }).end(
        JSON.stringify({
          protocolVersion: PROTOCOL_VERSION,
          prefillUrl: this.#options.prefillUrl ?? null,
        }),
      );
      return;
    }

    if (requested.pathname.startsWith("/case-package/")) {
      if (!this.#authorized(request)) {
        response.writeHead(401).end();
        return;
      }
      const json = (status: number, body: unknown): void => {
        response.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" })
          .end(JSON.stringify(body));
      };
      try {
        const store = this.#store();
        const workspaceId = this.#workspaceId();
        if (requested.pathname === "/case-package/run-review") {
          const uuid = requested.searchParams.get("case") ?? "";
          if (!store.listCases(workspaceId).some((item) => item.uuid === uuid)) throw new Error("Case unavailable.");
          const definition = store.readActive(uuid);
          const origin =
            definition === null
              ? undefined
              : startingOrigin(definition) ?? this.#options.controller.profile?.baseUrl ?? this.#projectStartUrl() ?? undefined;
          if (!definition) throw new Error("Save the case before running it.");
          if (origin === undefined) {
            // NAV-01: there is no destination to review yet. The run itself refuses
            // with Needs destination rather than this prompt.
            json(200, { required: false, revisionId: definition.revisionId, origin: "", credentialSteps: [] });
            return;
          }
          const key = this.#reviewKey(definition.revisionId, origin);
          if (request.method === "POST") {
            if (requested.searchParams.get("revision") !== definition.revisionId ||
                requested.searchParams.get("origin") !== origin) {
              throw new Error("The revision or target changed. Review the run again.");
            }
            this.#approvedPackageRuns.add(key);
            json(200, {});
            return;
          }
          const credentialSteps = definition.sections.flatMap(({ steps }) => steps)
            .filter((step) => typeof step.value === "string" && /^\{credential:/.test(step.value))
            .map((step) => ({ field: step.target?.label ?? step.target?.name ?? "(unnamed)", reference: step.value }));
          json(200, { required: store.isImportedRevision(definition.revisionId) && !this.#approvedPackageRuns.has(key),
            revisionId: definition.revisionId, origin, credentialSteps });
          return;
        }
        if (requested.pathname === "/case-package/export" && request.method === "GET") {
          const uuid = requested.searchParams.get("case") ?? "";
          if (!store.listCases(workspaceId).some((item) => item.uuid === uuid)) throw new Error("Case unavailable.");
          const definition = store.readActive(uuid);
          if (!definition) throw new Error("Save a case revision before exporting.");
          const graph = graphFor([{ kind: "case", revisionId: definition.revisionId }], store.graphSources());
          const source = graph.entities.map((entity) => toCaseYaml(entity.definition)).reverse().join("---\n");
          const secrets = await this.#boundValues();
          if (secrets.some((value) => source.includes(value))) {
            throw new Error("The case contains a saved or session credential. Remove it and save before export.");
          }
          if (requested.searchParams.get("reviewed") !== "yes") {
            json(200, { source, revisionId: definition.revisionId });
            return;
          }
          if (requested.searchParams.get("revision") !== definition.revisionId) {
            throw new Error("The active revision changed. Review it again before exporting.");
          }
          const group = store.collectionCases(workspaceId).find((member) => member.uuid === uuid);
          const archive = await writeGraphPackage(
            graph,
            { readAsset: (assetId) => this.#options.assets?.read(assetId) ?? null },
            {
              echoes: secrets,
              history: store.exportHistory(graph.entities.map((entity) => entity.revisionId)),
              ...(group === undefined ? {} : { groups: new Map([[definition.revisionId, group.groupName]]) }),
            },
          );
          response.writeHead(200, { "content-type": "application/zip", "cache-control": "no-store",
            "content-disposition": 'attachment; filename="atomy-case.zip"' }).end(archive);
          return;
        }
        if (requested.pathname === "/case-package/workbook-export" && request.method === "GET") {
          const chosen = requested.searchParams.getAll("case");
          const workbook = await writeDefinitionWorkbook(store, workspaceId, {
            ...(chosen.length === 0 ? {} : { caseUuids: chosen }),
            secrets: await this.#boundValues(),
          });
          response.writeHead(200, {
            "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            "cache-control": "no-store",
            "content-disposition": 'attachment; filename="atomy-cases.xlsx"',
          }).end(workbook);
          return;
        }
        if (requested.pathname === "/case-package/instructions" && request.method === "GET") {
          const secrets = await this.#boundValues();
          const document = selectLatest(store, workspaceId, requested.searchParams.getAll("case"))
            .map((entry) => {
              const active = store.readActive(entry.definition.uuid)!;
              return renderInstructions(active, {
                tcid: active.id,
                revisionNumber: store.getCase(active.uuid)?.activeNumber ?? null,
                revisionId: active.revisionId,
                profile: "desktop",
                environmentLabel: this.#options.controller.profile?.environmentLabel ?? "Local",
                datasetLabel: null,
              }, { resolveBlock: store.blockResolver(), dataset: store.datasetFor(active) });
            })
            .join("\n");
          if (document === "") throw new Error("Select at least one saved case.");
          if (secrets.some((value) => document.includes(value))) {
            throw new Error("A selected case contains a saved or session credential.");
          }
          response.writeHead(200, { "content-type": "text/markdown; charset=utf-8", "cache-control": "no-store",
            "content-disposition": 'attachment; filename="Instructions.md"' }).end(document);
          return;
        }
        if (requested.pathname === "/case-package/workbook" && request.method === "POST") {
          this.#importSession = null;
          const reading = await readDefinitionWorkbook(
            await readUpload(request, 50_000_000),
            (assetId, sha256) => {
              const bytes = this.#options.assets?.read(assetId);
              return bytes != null && createHash("sha256").update(bytes).digest("hex") === sha256;
            },
          );
          if (!reading.ok) {
            json(200, { workbookProblems: reading.problems });
            return;
          }
          const session = openImport(store, workspaceId, reading.graph, reading.placement);
          this.#importSession = { workspaceId, session, migration: reading.notes };
          json(200, { ...reviewImport(store, workspaceId, session, {}, this.#options.assets), migration: reading.notes });
          return;
        }
        if (requested.pathname === "/case-package/preview" && request.method === "POST") {
          this.#importSession = null;
          const { graph, migration } = await readImportPackage(request);
          const session = openImport(store, workspaceId, graph);
          this.#importSession = { workspaceId, session, migration };
          json(200, { ...reviewImport(store, workspaceId, session, {}, this.#options.assets), migration });
          return;
        }
        if (request.method === "POST" &&
            ["/case-package/review", "/case-package/supply", "/case-package/commit"].includes(requested.pathname)) {
          const pending = this.#importSession;
          if (!pending || pending.workspaceId !== workspaceId || requested.searchParams.get("id") !== pending.session.id) {
            throw new Error("Review a package first.");
          }
          if (requested.pathname === "/case-package/supply") {
            const { graph } = await readImportPackage(request);
            pending.session = supplyShared(pending.session, graph);
            json(200, { ...reviewImport(store, workspaceId, pending.session, {}, this.#options.assets), migration: pending.migration });
            return;
          }
          const body = JSON.parse((await readUpload(request, 2_000_000)).toString("utf-8")) as {
            decisions?: PackageDecisions;
            basis?: string;
          };
          if (requested.pathname === "/case-package/review") {
            json(200, {
              ...reviewImport(store, workspaceId, pending.session, body.decisions, this.#options.assets),
              migration: pending.migration,
            });
            return;
          }
          const receipt = commitPackageImport(store, workspaceId, pending.session, body.decisions ?? {}, body.basis ?? "", this.#options.assets);
          this.#publishLibrary({});
          json(200, receipt);
          return;
        }
        json(404, { error: "Unknown case package operation." });
      } catch (cause) {
        json(400, { error: cause instanceof Error ? cause.message : String(cause) });
      }
      return;
    }

    // NAV-01: the start page Open browser lands on when nothing is chosen yet.
    if (requested.pathname === "/run-screenshot") {
      this.#serveRunScreenshot(request, requested, response);
      return;
    }

    if (requested.pathname === "/start") {
      const project = this.#projectStartUrl();
      response
        .writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" })
        .end(startPageHtml(project));
      return;
    }

    if (requested.searchParams.has("token")) {
      this.#signIn(requested, response);
      return;
    }

    const base = resolve(this.#options.guiRoot);
    const relative = normalize(decodeURIComponent(requested.pathname));
    const candidate = relative === sep || relative === "/" ? join(base, "index.html") : join(base, relative);
    const target = candidate.startsWith(base + sep) || candidate === base ? candidate : join(base, "index.html");

    try {
      const info = await stat(target);
      if (!info.isFile()) throw new Error("not a file");
      response.writeHead(200, {
        "content-type": MEDIA_TYPES[extname(target)] ?? "application/octet-stream",
        "cache-control": "no-store",
      });
      createReadStream(target).pipe(response);
    } catch {
      // The GUI is a single page; unknown paths fall back to it.
      try {
        const index = join(base, "index.html");
        await stat(index);
        response.writeHead(200, { "content-type": MEDIA_TYPES[".html"], "cache-control": "no-store" });
        createReadStream(index).pipe(response);
      } catch {
        response.writeHead(404, { "content-type": "text/plain" }).end("not found");
      }
    }
  }

  #serveRunScreenshot(request: IncomingMessage, requested: URL, response: ServerResponse): void {
    if (!this.#authorized(request)) {
      response.writeHead(401).end();
      return;
    }
    const run = this.#store().readRun(requested.searchParams.get("run") ?? "");
    const path =
      run !== null && this.#project().owns(run.caseUuid)
        ? run.steps.find((step) => step.occurrence === requested.searchParams.get("occurrence"))?.evidencePath
        : undefined;
    if (path === undefined || !existsSync(path)) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { "content-type": MEDIA_TYPES[".png"], "cache-control": "no-store" });
    createReadStream(path).on("error", () => response.destroy()).pipe(response);
  }

  #upgrade(request: IncomingMessage, socket: Duplex, head: Buffer): void {
    const requested = new URL(request.url ?? "/", this.#editorOrigin());
    const origin = request.headers.origin;

    const rejected =
      requested.pathname !== "/ws" ||
      !this.#authorized(request) ||
      (origin !== undefined && origin !== this.#editorOrigin());

    if (rejected) {
      socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }

    this.#wss?.handleUpgrade(request, socket, head, (ws) => this.#wss?.emit("connection", ws, request));
  }

  #connect(socket: WebSocket): void {
    this.#sockets.add(socket);
    socket.on("close", () => {
      this.#sockets.delete(socket);
      // REC-05: with no manager attached, capture pauses and waits for an explicit
      // resume rather than recording what nobody is watching.
      if (this.#sockets.size === 0 && this.#options.recorder?.mode === "recording") {
        void this.#options.recorder.pause(
          this.#options.controller.page,
          "The editor disconnected. Resume when you are ready.",
        );
      }
    });

    this.#send(socket, {
      type: "hello",
      protocolVersion: PROTOCOL_VERSION,
    });
    const snapshot = this.#options.controller.snapshot();
    this.#send(socket, {
      type: "status",
      target: snapshot.state,
      targetUrl: snapshot.url,
      environmentLabel: snapshot.environmentLabel,
      ...(snapshot.detail === undefined ? {} : { detail: snapshot.detail }),
    });
    if (this.#options.store !== undefined) {
      void this.#publishCredentials();
      this.#publishRecordings();
    }
    const resolution = this.#browsers.resolve("recording");
    this.#send(socket, {
      type: "browsers",
      installations: this.#browsers.installations,
      settings: this.#browsers.settings,
      platform: this.#browsers.platform,
      problem: resolution.ok ? null : { reason: resolution.reason, remedy: resolution.remedy },
    });

    socket.on("message", (data) => {
      void this.#handle(socket, data.toString());
    });
  }

  async #handle(socket: WebSocket, text: string): Promise<void> {
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      socket.close(1008, "malformed command");
      return;
    }

    const command = parseCommand(raw);
    if (command === null) {
      socket.close(1008, "unsupported command");
      return;
    }

    const { controller, recorder } = this.#options;
    try {
      const ok = (): void => this.#send(socket, { type: "ack", id: command.id, ok: true });
      const page = (): Page => {
        const open = controller.page;
        if (open === null) throw new Error("No target is open.");
        return open;
      };

      if ("caseUuid" in command.body && !this.#project().owns(command.body.caseUuid)) {
        throw new Error("That case is not in this project.");
      }

      switch (command.body.type) {
        case "ping":
          return ok();

        case "open-browser":
          await this.#openBrowser();
          return ok();

        case "refresh-browsers":
          this.#browsers.refresh();
          this.#publishBrowsers();
          return ok();

        case "select-browser": {
          const chosen = this.#browsers.select({
            channel: command.body.channel,
            viewport: command.body.viewport,
            replay: command.body.replay,
          });
          if (!chosen.ok) {
            this.#send(socket, { type: "ack", id: command.id, ok: false, error: chosen.error });
            return;
          }
          this.#publishBrowsers();
          return ok();
        }

        case "set-recording-kind": {
          if (recorder === undefined) throw new Error("Recording is not available.");
          if (!recorder.setKind(command.body.kind)) {
            this.#send(socket, {
              type: "ack",
              id: command.id,
              ok: false,
              error: "Save or discard this recording before changing what it becomes.",
            });
            return;
          }
          return ok();
        }

        case "list-credentials":
          await this.#publishCredentials();
          return ok();

        case "unlock-vault": {
          const { state } = await this.#saved.unlock();
          await this.#publishCredentials();
          if (state === "locked") throw new Error("Saved values are still locked. Nothing was changed.");
          return ok();
        }

        case "connect-values":
          await this.#connectValues(socket, command.body.values, this.#askedValues.get(socket) ?? []);
          return ok();

        case "rename-credential":
          this.#saved.rename(this.#project(), command.body.valueId, command.body.localName);
          await this.#publishCredentials();
          return ok();

        case "authenticate-credential":
          await this.#saved.authenticate(this.#project(), socket, command.body.valueId, this.#projectName());
          return ok();

        case "lock-credential":
          this.#saved.endManaging(socket);
          return ok();

        case "reveal-credential":
          this.#send(socket, {
            type: "credential-revealed",
            valueId: command.body.valueId,
            value: await this.#saved.reveal(this.#project(), socket, command.body.valueId),
          });
          return ok();

        case "update-credential":
          await this.#saved.update(this.#project(), socket, command.body.valueId, command.body.value);
          await this.#refreshMasking();
          await this.#publishCredentials();
          return ok();

        case "revoke-credential":
          try {
            await this.#saved.remove(this.#project(), command.body.valueId);
          } finally {
            if ([...this.#targetUses].some((use) => use.removed.aborted)) await this.#leaveTarget();
          }
          await this.#publishCredentials();
          await this.#refreshMasking();
          return ok();

        case "save-step":
          await this.#deskOrThrow().saveStep();
          return ok();

        case "publish-recording": {
          const store = this.#store();
          const definition = command.body.definition as CaseDefinition;

          if ((command.body.kind ?? recorder?.kind) === "block") {
            // REC-03: a standalone block publishes its steps together, and the
            // project gains no case.
            const block = store.publishBlockRecording(this.#workspaceId(), {
              block: {
                schemaVersion: definition.schemaVersion,
                kind: "block",
                uuid: definition.uuid,
                id: command.body.tcid.trim(),
                name: command.body.name.trim(),
                revisionId: definition.revisionId,
                inputs: [],
                steps: definition.sections.flatMap((section) => section.steps),
                // PROJ-05: the wording confirmed for each step travels with the
                // block, so a case that uses it later is offered the same sentence.
                instructions: definition.sections.flatMap((section) =>
                  resolveInstructions(section),
                ),
              },
              sessionId: command.body.sessionId ?? recorder?.sessionId ?? "",
            });
            this.#send(socket, {
              type: "recording-published",
              caseUuid: block.blockUuid,
              revisionId: block.revisionId,
              blocks: 1,
            });
            this.#publishBlocks(socket, {});
            this.#publishRecordings();
            return ok();
          }
          const published = store.publishRecording(this.#workspaceId(), {
            tcid: command.body.tcid.trim(),
            name: command.body.name.trim(),
            groupId: command.body.groupId,
            ...(command.body.newGroupName === undefined
              ? {}
              : { newGroupName: command.body.newGroupName }),
            blocks: command.body.blocks as readonly BlockDefinition[],
            definition: this.#withCredentials(definition),
            // REC-05: publishing clears the temporary state it came from, whether
            // that is the live recording or one the analyst recovered.
            sessionId: command.body.sessionId ?? recorder?.sessionId ?? "",
          });
          this.#send(socket, {
            type: "recording-published",
            caseUuid: published.caseUuid,
            revisionId: published.revisionId,
            blocks: published.blockUuids.length,
          });
          this.#publishLibrary({});
          this.#publishBlocks(socket, {});
          this.#publishRecordings();
          return ok();
        }

        case "recover-recording": {
          const stored = this.#store().readRecording(command.body.sessionId);
          if (stored === null) throw new Error("That recording is no longer stored.");
          if (stored.caseUuid === null) {
            if (controller.page === null) await this.#openStartPage();
            await this.#deskOrThrow().recover(stored.sessionId);
            return ok();
          }
          // REC-05: recovery opens the review. Nothing is executed and no target opens.
          this.#send(socket, {
            type: "recording-recovered",
            sessionId: stored.sessionId,
            payload: stored.payload,
            caseUuid: stored.caseUuid,
          });
          return ok();
        }

        case "discard-recording":
          this.#store().discardRecording(command.body.sessionId);
          this.#publishRecordings();
          return ok();

        case "set-project-url": {
          const trimmed = command.body.url.trim();
          if (trimmed !== "") {
            const parsed = parseTargetUrl(trimmed);
            if (!parsed.ok) {
              this.#send(socket, { type: "ack", id: command.id, ok: false, error: parsed.message });
              return;
            }
            this.#store().setWorkspaceStartUrl(this.#workspaceId(), parsed.url);
          } else {
            this.#store().setWorkspaceStartUrl(this.#workspaceId(), null);
          }
          this.#publishProjects();
          return ok();
        }

        case "close-target":
          await this.#leaveTarget();
          return ok();

        case "open-target": {
          const parsed = parseTargetUrl(command.body.url);
          if (!parsed.ok) {
            this.#send(socket, { type: "ack", id: command.id, ok: false, error: parsed.message });
            return;
          }
          await controller.openTarget(parsed.url);
          return ok();
        }

        case "set-credentials":
          recorder?.setCredentials({
            username: command.body.username,
            password: command.body.password,
          });
          this.#publishRecorder();
          this.#publishReadiness();
          return ok();

        case "clear-credentials":
          // FORM-05: clearing cancels credential-dependent activity.
          recorder?.clearCredentials();
          this.#publishRecorder();
          this.#publishReadiness();
          return ok();

        case "start-recording":
          await this.#deskOrThrow().start(command.body.purpose);
          return ok();

        case "pause-recording":
          await this.#deskOrThrow().pause();
          return ok();

        case "resume-recording":
          await this.#deskOrThrow().resume();
          return ok();

        case "finish-recording":
          await this.#deskOrThrow().stop();
          return ok();

        case "cancel-recording":
          await controller.desk?.cancel();
          return ok();

        case "inspect":
          await recorder?.inspect(page());
          return ok();

        case "discover-fields": {
          const candidates = (await recorder?.discoverFields(page())) ?? [];
          this.#broadcast({ type: "fields", candidates });
          return ok();
        }

        case "fill-fields":
          await recorder?.fillConfirmed(page(), command.body.mappings);
          return ok();

        case "apply-field-edits":
          await recorder?.applyFieldEdits(
            page(),
            command.body.edits.map((edit) => ({ ...edit, kind: edit.kind as never })),
          );
          return ok();

        case "list-cases":
          this.#publishLibrary(command.body);
          return ok();

        case "list-collections":
          this.#publishCollections(socket);
          return ok();

        case "save-selection-suite":
          try {
            this.#store().saveSelectionSuite(this.#workspaceId(), command.body);
          } finally {
            this.#publishCollections(socket);
          }
          this.#publishLibrary({});
          return ok();

        case "preview-collection": {
          const selection = this.#resolveCollectionSelection(command.body.selection);
          const preview = this.#previewCollection(selection);
          const token = newUuid();
          this.#collectionPreviews.set(socket, { token, workspaceId: this.#workspaceId(), selection: command.body.selection, preview, draftVersions: this.#collectionDraftVersions(preview) });
          const plans = preview.members.flatMap((member) => member.plans);
          const bound = new Map<RunPlan, readonly string[]>();
          let unreachable: string | null = null;
          try {
            for (const plan of plans) {
              const { values } = await this.#bindCredentials(plan.requiredCredentials, plan.baseUrl);
              bound.set(plan, [...values.keys()]);
            }
          } catch (cause) {
            if (!(cause instanceof SavedValuesUnreachable)) throw cause;
            unreachable = cause.message;
          }
          const uses: { referenceId: string; destination: string; where: string }[] = [];
          const declared: CredentialReference[] = [];
          const unapproved = new Map<string, Set<string>>();
          const members = preview.members.map((member) => {
            const blockers: string[] = member.planningProblem === undefined ? [] : [member.planningProblem];
            for (const plan of member.plans) {
              const known = unreachable === null ? (bound.get(plan) ?? []) : plan.requiredCredentials;
              if (unreachable !== null && known.length > 0) blockers.push(unreachable);
              blockers.push(...preflight(plan, { credentials: known }).map((item) => item.detail));
              const parsedOrigin = parseTargetUrl(plan.baseUrl);
              const origin = parsedOrigin.ok ? parsedOrigin.origin : plan.baseUrl;
              declared.push(...this.#declaredReferences(plan));
              uses.push(...plan.requiredCredentials.filter((id) => !known.includes(id))
                .map((referenceId) => ({ referenceId, destination: origin, where: plan.tcid })));
              if (this.#awaitsApproval(plan)) {
                unapproved.set(origin, (unapproved.get(origin) ?? new Set()).add(plan.tcid));
                blockers.push("Review the imported case's target and credential mappings before running it.");
              }
            }
            const browser = this.#browsers.resolve("run");
            if (!browser.ok) blockers.push(`${browser.reason} ${browser.remedy}`);
            const { tcid, name } = this.#store().getCase(member.caseUuid)!;
            return { caseUuid: member.caseUuid, tcid, name, groupName: member.groupName, rows: member.plans.length, hasDraft: member.hasDraft, blockers: [...new Set(blockers)] };
          });
          this.#send(socket, {
            type: "collection-preview", token, caseCount: preview.caseCount, rowCount: preview.rowCount, members, problems: preview.problems,
            missing: this.#ask(socket, missingBindings(uses, declared, [])),
            approvals: [...unapproved].map(([origin, tcids]) => ({ origin, tcids: [...tcids] })),
          });
          return ok();
        }

        case "approve-collection": {
          const pending = this.#collectionPreviews.get(socket);
          if (pending === undefined || pending.token !== command.body.token || pending.workspaceId !== this.#workspaceId()) throw new Error("Review this selection again before approving it.");
          for (const plan of pending.preview.members.flatMap((member) => member.plans)) {
            if (this.#awaitsApproval(plan)) this.#approvedPackageRuns.add(this.#reviewKey(plan.revisionId, plan.baseUrl));
          }
          return ok();
        }

        case "launch-collection": {
          const pending = this.#collectionPreviews.get(socket);
          if (pending === undefined || pending.token !== command.body.token || pending.workspaceId !== this.#workspaceId()) throw new Error("Review this selection again before running.");
          if (this.#cancelRun !== null) throw new Error("A run is already in progress.");
          const current = this.#previewCollection(this.#resolveCollectionSelection(pending.selection));
          if (command.body.saveDrafts === true) {
            freezeCollection(pending.preview, current, { runSavedDrafts: true });
            const store = this.#store();
            store.transaction(() => {
              if (pending.draftVersions !== this.#collectionDraftVersions(current)) {
                throw new Error("Drafts changed; review the selection again.");
              }
              for (const member of current.members) {
                const draft = store.readDraft(member.caseUuid);
                if (draft === null) continue;
                const row = store.getCase(member.caseUuid)!;
                const edited = JSON.parse(draft.payload) as CaseDraft;
                const definition = draftToDefinition(edited, { uuid: row.uuid, id: row.tcid, revisionId: newUuid() });
                store.publishNewBlocks(this.#workspaceId(), definition, edited.newBlocks ?? []);
                const prior = store.readActive(row.uuid);
                store.saveSnapshot(row.uuid, this.#withCredentials(definition, prior?.credentials), { expectedActiveRevisionId: draft.baseRevisionId });
              }
            });
            this.#collectionPreviews.delete(socket);
            this.#publishLibrary({});
            return ok();
          }
          const members = freezeCollection(pending.preview, current, { runSavedDrafts: command.body.runSavedDrafts });
          await this.#runCollection(pending.selection, pending.preview, members, pending.workspaceId, socket);
          return ok();
        }

        case "list-batches":
          this.#publishBatches(socket);
          if (this.#batchProgress !== null) this.#send(socket, this.#batchProgress);
          return ok();

        case "list-projects":
          this.#publishProjects();
          return ok();

        case "create-project": {
          const name = command.body.name.trim();
          if (name === "") throw new Error("Give the project a name.");
          this.#requireSwitchable();
          await this.#openProject(this.#store().createWorkspace(name).id, socket);
          return ok();
        }

        case "describe-project":
          this.#store().describeWorkspace(command.body.projectId, command.body.description.trim());
          this.#publishProjects();
          return ok();

        case "rename-project":
          if (command.body.name.trim() === "") throw new Error("Give the project a name.");
          this.#store().renameWorkspace(command.body.projectId, command.body.name.trim());
          this.#publishProjects();
          return ok();

        case "switch-project": {
          const store = this.#store();
          const target = command.body.projectId;
          const wanted = store.listWorkspaces().find((project) => project.id === target);
          if (wanted === undefined) throw new Error("That project is not in this workspace.");

          if (wanted.id !== this.#openProjectId()) this.#requireSwitchable();
          await this.#openProject(wanted.id, socket);
          return ok();
        }

        case "rename-case":
          if (command.body.name.trim() === "") throw new Error("Give the case a name.");
          this.#store().renameCase(command.body.caseUuid, command.body.name.trim());
          this.#publishLibrary({});
          return ok();

        case "create-group":
          this.#project().createGroup(command.body.name);
          this.#publishLibrary({});
          return ok();

        case "rename-group":
          this.#project().renameGroup(command.body.groupId, command.body.name);
          this.#publishLibrary({});
          return ok();

        case "move-case":
          this.#project().moveCase(command.body.caseUuid, command.body.groupId);
          this.#publishLibrary({});
          return ok();

        case "move-case-to-new-group":
          this.#project().moveCaseToNewGroup(command.body.caseUuid, command.body.name);
          this.#publishLibrary({});
          return ok();

        case "reorder-groups":
          this.#project().reorderGroups(command.body.groupIds);
          this.#publishLibrary({});
          return ok();

        case "reorder-cases":
          this.#project().reorderCases(command.body.caseUuids);
          this.#publishLibrary({});
          return ok();

        case "remove-group":
          this.#project().removeGroup(command.body.groupId, command.body.destinationGroupId);
          this.#publishLibrary({});
          return ok();

        case "list-blocks":
          this.#publishBlocks(socket, command.body);
          return ok();

        case "insert-block": {
          await this.#insertBlock(command.body.blockUuid, command.body.bindings);
          return ok();
        }

        case "prepare-position": {
          await this.#preparePosition(command.body, socket);
          return ok();
        }

        case "review-block":
          this.#send(socket, this.#blockReviewEvent(command.body.block as BlockDefinition));
          return ok();

        case "publish-block": {
          const block = command.body.block as BlockDefinition;
          this.#store().publishBlock(this.#workspaceId(), block, command.body.token);
          this.#send(socket, { type: "block-published", blockUuid: block.uuid });
          this.#publishBlocks(socket, {});
          this.#send(socket, this.#usageEvent(block.uuid));
          this.#publishLibrary({});
          return ok();
        }

        case "block-usage":
          this.#send(socket, this.#usageEvent(command.body.blockUuid));
          return ok();

        case "detach-block": {
          const definition = command.body.definition as CaseDefinition;
          const detached = detachOccurrence(
            definition,
            command.body.occurrenceId,
            this.#resolverWith(command.body.newBlocks),
          );
          this.#send(socket, {
            type: "block-extracted",
            reason: "detached",
            blockUuid: "",
            blockId: "",
            occurrenceId: command.body.occurrenceId,
            definition: detached,
          });
          return ok();
        }

        case "swap-block": {
          const store = this.#store();
          const target = store.readActiveBlock(command.body.blockUuid);
          if (target === null) throw new Error("that block is not available");
          const result = swapOccurrence(
            command.body.definition as CaseDefinition,
            command.body.occurrenceId,
            target,
          );
          if (result.problems.length > 0) {
            throw new Error(result.problems.map((problem) => problem.reason).join("; "));
          }
          this.#send(socket, {
            type: "block-extracted",
            reason: "swapped",
            blockUuid: command.body.blockUuid,
            blockId: target.id,
            occurrenceId: command.body.occurrenceId,
            definition: result.definition,
          });
          return ok();
        }

        case "find-runs": {
          const { type: _type, ...filter } = command.body;
          this.#send(socket, {
            type: "runs-found",
            runs: this.#store().findRuns(this.#workspaceId(), filter).map(summaryOf),
          });
          return ok();
        }

        case "list-datasets": {
          const store = this.#store();
          const rows = store.listCases(this.#workspaceId(), {
            ...command.body,
            kind: "dataset",
          });
          this.#send(socket, {
            type: "datasets",
            datasets: rows.flatMap((row) => {
              const dataset = store.readActiveDataset(row.uuid);
              if (dataset === null || row.activeRevisionId === null) return [];
              return [
                {
                  uuid: row.uuid,
                  id: row.tcid,
                  name: row.name,
                  activeRevisionId: row.activeRevisionId,
                  activeNumber: row.activeNumber,
                  columns: dataset.columns,
                  rows: dataset.rows,
                },
              ];
            }),
          });
          return ok();
        }

        case "expand-occurrence": {
          const definition = command.body.definition as CaseDefinition;
          const occurrenceId = command.body.occurrenceId;
          // BLK-02: the preview is the same expansion the run uses, so the order a
          // reader sees is the order that executes.
          const only: CaseDefinition = {
            ...definition,
            sections: definition.sections.map((section) => ({
              ...section,
              steps: section.steps.filter(
                (step) => step.kind === "block" && (step.occurrenceId ?? step.id) === occurrenceId,
              ),
            })),
          };
          try {
            const expanded = expandCase(only, this.#resolverWith(command.body.newBlocks));
            this.#send(socket, {
              type: "occurrence-expanded",
              occurrenceId,
              error: null,
              steps: expanded.map((entry) => ({
                occurrence: entry.occurrence,
                instruction: instructionFor(entry.step),
                // The leaf sits under the case, the section and its chain.
                depth: entry.occurrence.split("/").length - 3,
                kind: entry.step.kind,
                blockUuid: entry.blockUuid,
                blockRevisionId: entry.blockRevisionId,
              })),
            });
          } catch (cause) {
            this.#send(socket, {
              type: "occurrence-expanded",
              occurrenceId,
              steps: [],
              error:
                cause instanceof ExpansionError
                  ? `${cause.message} — at ${cause.path}`
                  : cause instanceof Error
                    ? cause.message
                    : String(cause),
            });
          }
          return ok();
        }

        case "upgrade-block": {
          const store = this.#store();
          const target = store.readBlockRevision(command.body.toRevisionId);
          if (target === null) throw new Error("that block revision is not available");

          const chosen = new Set(command.body.caseUuids);
          const upgraded: { tcid: string; revisionNumber: number }[] = [];
          const declined: string[] = [];
          const problems: string[] = [];

          for (const row of store.blockUsage(this.#workspaceId(), command.body.blockUuid)) {
            if (!chosen.has(row.caseUuid)) {
              // BLK-04: a consumer that was not chosen keeps its pins untouched.
              declined.push(row.tcid);
              continue;
            }
            const current = store.readActive(row.caseUuid);
            if (current === null) continue;
            const result = upgradeOccurrences(
              current,
              target,
              row.occurrences.map((entry) => entry.occurrenceId),
            );
            if (result.problems.length > 0) {
              problems.push(`${row.tcid}: ${result.problems.map((p) => p.reason).join("; ")}`);
              continue;
            }
            // BLK-04: an upgrade is a new case revision, never an edit in place.
            const saved = store.saveSnapshot(row.caseUuid, result.definition, {
              expectedActiveRevisionId: row.caseRevisionId,
              note: `Upgraded ${command.body.blockUuid} to revision ${target.revisionId}`,
            });
            upgraded.push({ tcid: row.tcid, revisionNumber: saved.number });
          }

          this.#send(socket, {
            type: "block-upgraded",
            blockUuid: command.body.blockUuid,
            upgraded,
            declined,
            problems,
          });
          this.#send(socket, this.#usageEvent(command.body.blockUuid));
          this.#publishLibrary({});
          return ok();
        }

        case "create-case": {
          const store = this.#store();
          store.createCase(this.#workspaceId(), command.body.tcid, command.body.name);
          this.#publishLibrary({});
          return ok();
        }

        case "duplicate-case": {
          const store = this.#store();
          store.duplicateCase(command.body.caseUuid, command.body.tcid, command.body.name);
          this.#publishLibrary({});
          return ok();
        }

        case "delete-case": {
          if (this.#cancelRun !== null) throw new Error("Finish or cancel the run before deleting a case.");
          const mode = recorder?.mode;
          if (mode === "recording" || mode === "paused") {
            throw new Error("Finish or cancel the recording before deleting a case.");
          }
          const evidence = this.#project().deleteCase(command.body.caseUuid);
          this.#publishRecordings();
          this.#publishLibrary({});
          await Promise.all(evidence.map((path) => rm(path, { force: true }).catch(() => undefined)));
          return ok();
        }

        case "archive-case":
          this.#store().setArchived(command.body.caseUuid, command.body.archived);
          this.#publishLibrary({});
          return ok();

        case "open-case":
          this.#publishCase(command.body.caseUuid, socket);
          return ok();

        case "list-history":
          this.#send(socket, {
            type: "revisions",
            caseUuid: command.body.caseUuid,
            history: this.#store().history(command.body.caseUuid),
          });
          return ok();

        case "save-case": {
          const store = this.#store();
          const { caseUuid, expectedActiveRevisionId, note, newBlocks = [] } = command.body;
          const definition = command.body.definition as CaseDefinition;
          store.transaction(() => {
            store.publishNewBlocks(this.#workspaceId(), definition, newBlocks as readonly BlockDefinition[]);
            store.saveSnapshot(caseUuid, this.#withCredentials(definition, store.readActive(caseUuid)?.credentials), {
              expectedActiveRevisionId,
              ...(note === undefined ? {} : { note }),
            });
          });
          // A save must not overwrite what the analyst has typed since.
          this.#publishCase(command.body.caseUuid, socket, "saved");
          this.#publishLibrary({});
          return ok();
        }

        case "restore-revision":
          this.#store().restoreRevision(command.body.caseUuid, command.body.revisionId);
          this.#publishCase(command.body.caseUuid, socket);
          this.#publishLibrary({});
          return ok();

        case "save-draft":
          this.#store().saveDraft(
            command.body.caseUuid,
            command.body.payload,
            command.body.baseRevisionId,
          );
          this.#publishLibrary({});
          return ok();

        case "discard-draft":
          this.#store().discardDraft(command.body.caseUuid);
          this.#publishCase(command.body.caseUuid, socket);
          this.#publishLibrary({});
          return ok();

        case "recover-draft":
          this.#publishCase(command.body.caseUuid, socket);
          return ok();

        case "export-report": {
          const store = this.#store();
          const { batchId, runId, caseUuids } = command.body;
          const selections = batchId !== undefined
            ? selectBatch(store, this.#workspaceId(), batchId)
            : runId !== undefined
              ? selectRun(store, this.#workspaceId(), runId)
              : selectLatest(store, this.#workspaceId(), caseUuids);
          if (selections.length === 0) throw new Error("Select at least one case to export.");

          // CRED-02: no bound value reaches an export, whether it came from the
          // session pair or from this project's protected storage.
          const secrets = await this.#boundValues();
          const result = await exportRunFolder(selections, {
            destination: this.#options.reportsRoot ?? join(homedir(), ".atomy", "reports"),
            runId: batchId ?? selections.find((entry) => entry.runs.length > 0)?.runs[0]?.runId ?? newUuid(),
            ...(secrets.length === 0 ? {} : { secrets }),
            onProgress: (done, total, tcid) => {
              this.#send(socket, { type: "export-progress", done, total, tcid });
            },
          });

          this.#reportFolders.add(result.folder);
          this.#send(socket, {
            type: "export-finished",
            folder: result.folder,
            workbook: result.workbook,
            cases: result.cases,
          });
          return ok();
        }

        case "open-report-folder": {
          const { folder } = command.body;
          if (!this.#reportFolders.has(folder)) throw new Error("Export the report again to open its folder.");
          if (!existsSync(folder)) throw new Error("This report folder was moved or deleted. Export the report again.");
          if (this.#options.openFolder === undefined) throw new Error("Atomy can’t open folders here. Use the path shown.");
          await this.#options.openFolder(folder).catch(() => {
            throw new Error("The folder could not be opened. Use the path shown.");
          });
          return ok();
        }

        case "run-case":
          if (this.#cancelRun !== null) throw new Error("A run is already in progress.");
          await this.#run(command.body.caseUuid, socket, {
            ...(command.body.throughStepId === undefined ? {} : { throughStepId: command.body.throughStepId }),
            ...(command.body.sectionId === undefined ? {} : { sectionId: command.body.sectionId }),
          });
          return ok();

        case "cancel-run":
          this.#cancelRun?.abort();
          // MVP-32: a run waiting at a breakpoint has to be let go before it can
          // notice it was cancelled.
          this.#releaseRun?.();
          return ok();

        case "resume-run":
          this.#releaseRun?.();
          return ok();

        case "open-run": {
          const stored = this.#store().readRun(command.body.runId);
          if (stored === null || !this.#project().owns(stored.caseUuid)) throw new Error(`unknown run ${command.body.runId}`);
          this.#send(socket, {
            type: "run-opened",
            summary: summaryOf(stored),
            revisionNumber: this.#store().history(stored.caseUuid).find((entry) => entry.revisionId === stored.revisionId)?.number ?? null,
            steps: stored.steps.map(({ evidencePath, ...step }) => ({
              ...step,
              ...evidenceOf(evidencePath),
            })),
          });
          return ok();
        }
      }
    } catch (cause) {
      const message =
        cause instanceof StaleWriteError
          ? cause.message
          : cause instanceof Error
            ? cause.message
            : String(cause);
      this.#send(socket, { type: "ack", id: command.id, ok: false, error: message });
    }
  }

  async #runCollection(selection: CollectionSelection, preview: CollectionPreview, members: readonly CollectionMember[], workspaceId: string, socket: WebSocket): Promise<void> {
    const rows = members.flatMap((member) => member.plans.map((plan) => ({ plan, problem: member.planningProblem })));
    const plans = rows.map((row) => row.plan);
    const approvals = plans.map((plan) => !this.#awaitsApproval(plan));
    const bindings: Map<string, string>[] = [];
    for (const plan of plans) {
      bindings.push((await this.#bindCredentials(plan.requiredCredentials, plan.baseUrl)).values);
    }
    freezeCollection(preview, this.#previewCollection(this.#resolveCollectionSelection(selection)), { runSavedDrafts: true });
    if (workspaceId !== this.#workspaceId() || this.#cancelRun !== null) throw new Error("Review this selection again before running.");
    const browser = this.#browsers.snapshot();
    const controller = new AbortController();
    this.#cancelRun = controller;
    this.#collectionPreviews.delete(socket);
    const uses = plans.map((plan, index) => this.#saved.use(this.#project(), plan.baseUrl, bindings[index]!));
    const projectName = this.#projectName();
    const groupNames = members.flatMap((member) => member.plans.map(() => member.groupName));
    let completed = 0;
    try {
      await runBatch({
        store: this.#store(),
        workspaceId,
        frozen: preview.snapshot,
        signal: controller.signal,
        members: rows.map(({ plan, problem }, index) => {
          const blockedReason = problem ?? (approvals[index] ? undefined : "Review the imported case's target and credential mappings before running it.");
          return { plan, groupName: groupNames[index]!, ...(blockedReason === undefined ? {} : { blockedReason }) };
        }),
        run: (plan, artifactsRoot, onStep) => runCase(plan, {
          browsers: browser,
          credentialValues: bindings[plans.indexOf(plan)]!,
          valueRemoved: uses[plans.indexOf(plan)]!.removed,
          signal: controller.signal,
          artifactsRoot,
          onProgress: onStep,
        }),
        onProgress: ({ active, ...progress }) => {
          completed = progress.completed;
          this.#batchProgress = {
            type: "batch-progress",
            projectName,
            ...progress,
            active: active === null ? null : {
              tcid: active.plan.tcid,
              datasetRowId: active.plan.datasetRowId,
              stepNumber: active.stepIndex + 1,
              stepCount: active.plan.steps.length,
              instruction: active.instruction,
            },
          };
          this.#broadcast(this.#batchProgress);
        },
      });
    } finally {
      for (const use of uses) use.end();
      this.#cancelRun = null;
      this.#batchProgress = null;
      this.#broadcast({ type: "collection-finished", completed, total: plans.length });
      this.#publishLibrary({});
      this.#publishBatches(socket);
    }
  }

  /** MVP-32: resolves the diagnostic replay that is waiting at a breakpoint. */
  #releaseRun: (() => void) | null = null;

  /** EDIT-04 / RUN-04: run the active revision against the open target, headed. */
  async #run(caseUuid: string, socket: WebSocket, range: RunRange = {}): Promise<void> {
    const store = this.#store();
    const definition = store.readActive(caseUuid);
    if (definition === null) throw new Error("Save the case before running it.");

    // RUN-01 / NAV-01: a case that owns its destination runs with the recorder
    // closed. Only a case that cannot name one needs an open window to borrow from.
    const profile = this.#options.controller.profile;
    const baseUrl = startingOrigin(definition) ?? profile?.baseUrl ?? this.#projectStartUrl();
    const diagnostic = range.throughStepId !== undefined || range.sectionId !== undefined;
    if (!diagnostic && definition.dataset !== undefined) {
      const selection = { kind: "case", caseUuid } as const;
      const preview = this.#previewCollection(selection);
      if (preview.rowCount !== 1 || preview.members.some((member) => member.planningProblem !== undefined)) {
        const members = freezeCollection(preview, preview, { runSavedDrafts: true });
        await this.#runCollection(selection, preview, members, this.#workspaceId(), socket);
        return;
      }
    }
    if (baseUrl === null) {
      throw new Error("Needs destination: give this case a start page, or open a browser to run it against.");
    }
    if (store.isImportedRevision(definition.revisionId) &&
        !this.#approvedPackageRuns.has(this.#reviewKey(definition.revisionId, baseUrl))) {
      throw new Error("Review the imported case's target and credential mappings before running it.");
    }


    // RUN-01: the table revision the case pinned, read once, before anything runs.
    const dataset = store.datasetFor(definition);
    const rows = selectedRows(definition.dataset, dataset);
    if (definition.dataset !== undefined && rows.length === 0) {
      throw new Error("The rows this case selected are not in the table revision it pinned.");
    }

    const controller = new AbortController();
    this.#cancelRun = controller;
    let running: ValueUse | null = null;
    try {
      let plan;
      try {
        plan = freezePlan(definition, {
          baseUrl,
          environmentLabel: profile?.environmentLabel ?? "Local",
          approvedOrigins: profile?.approvedOrigins ?? [],
          range,
          resolveBlock: store.blockResolver(),
          ...(rows[0] === undefined ? {} : { row: rows[0] }),
        });
      } catch (cause) {
        // AT-06: a graph that cannot be resolved is a blocked run with the dependency
        // path that explains it. No browser is asked for.
        if (!(cause instanceof ExpansionError)) throw cause;
        const record = blockedExpansion(
          definition,
          { baseUrl, environmentLabel: profile?.environmentLabel ?? "Local" },
          cause,
        );
        store.recordRun({ ...record, groupName: this.#groupNameOf(caseUuid) });
        this.#send(socket, {
          type: "run-finished",
          diagnostic: false,
          caseUuid,
          summary: summaryOf({ ...record, stale: false }),
          steps: [],
        });
        this.#publishCase(caseUuid, socket, "saved");
        this.#publishLibrary({});
        return;
      }

      // CRED-01: everything the run will fill, bound once. What is missing is
      // listed together, with where it is used, before anything opens.
      const resolved = await this.#credentialsFor(plan);
      if (resolved.missing.length > 0) {
        await this.#publishCredentials();
        this.#send(socket, { type: "credentials-missing", caseUuid, missing: this.#ask(socket, resolved.missing) });
        return;
      }

      running = this.#saved.use(this.#project(), plan.baseUrl, resolved.values, () => this.#releaseRun?.());
      const record = await runCase(plan, {
        credentialValues: resolved.values,
        valueRemoved: running.removed,
        browsers: this.#browsers,
        signal: controller.signal,
        onProgress: (step, index, total) => {
          this.#send(socket, { type: "run-progress", caseUuid, index, total, step: stepMessage(step) });
        },
        // MVP-32: only a diagnostic range stops here, and only until the analyst
        // says to continue. The breakpoint itself is never recorded as a step.
        onPause: async (planned, index) => {
          this.#send(socket, {
            type: "run-paused",
            caseUuid,
            stepId: planned.stepId,
            instruction: planned.instruction,
            index,
          });
          await new Promise<void>((resolve) => {
            this.#releaseRun = resolve;
          });
          this.#releaseRun = null;
        },
      });

      store.recordRun({ ...record, groupName: this.#groupNameOf(caseUuid) });
      this.#send(socket, {
        type: "run-finished",
        diagnostic: plan.diagnostic,
        caseUuid,
        summary: summaryOf({ ...record, stale: false }),
        steps: record.steps.map(stepMessage),
      });
      this.#publishCase(caseUuid, socket, "saved");
      this.#publishLibrary({});
    } finally {
      running?.end();
      this.#cancelRun = null;
      this.#releaseRun = null;
    }
  }

  /**
   * PROJ-05 / MVP-26: run one block at the live page and record it only if every
   * operation succeeded. Capture is suspended throughout, so the block's own
   * actions never become operations of the recording — one reference does.
   */
  async #valuesNeededBy(
    blockUuid: string,
    bindings: Readonly<Record<string, string>>,
  ): Promise<readonly NeededValue[]> {
    const { runnable, baseUrl } = this.#blockToInsert(blockUuid, bindings);
    const references = referencesIn(runnable.map(({ step }) => step), baseUrl);
    const { unbound } = await this.#bindCredentials(references.map(({ id }) => id), baseUrl);
    return references
      .filter(({ id }) => unbound.includes(id))
      .map(({ id, ...reference }) => ({ referenceId: id, ...reference }));
  }

  #blockToInsert(blockUuid: string, chosen: Readonly<Record<string, string>>) {
    const recorder = this.#recorderOrThrow();
    const store = this.#store();
    const page = this.#options.controller.page;
    if (page === null) throw new Error("No target is open.");
    if (recorder.mode !== "recording") throw new Error("Insert a block while recording.");

    const block = store.readActiveBlock(blockUuid);
    if (block === null) throw new Error("That block has no published revision yet.");

    const locked = Object.entries(suggestedBindings(block.inputs)).filter(([, value]) => value !== "");
    const bindings = { ...Object.fromEntries(locked), ...chosen };
    const occurrenceId = `${block.id}-${newUuid().slice(0, 8)}`;
    const binding = {
      uuid: block.uuid,
      revisionId: block.revisionId,
      id: block.id,
      name: block.name,
      follow: "latest" as const,
    };
    const reference = {
      id: occurrenceId,
      kind: "block" as const,
      enabled: true,
      occurrenceId,
      blockRef: binding,
      bindings,
    };

    // BLK-03: every required input bound, before anything touches the page.
    const problems = validateBinding(block, reference);
    if (problems.length > 0) {
      throw new Error(
        `This block cannot run yet: ${problems.map((problem) => problem.reason).join("; ")}.`,
      );
    }

    const holder: CaseDefinition = {
      schemaVersion: block.schemaVersion,
      kind: "case",
      uuid: newUuid(),
      id: `insert-${block.id}`,
      name: block.name,
      revisionId: newUuid(),
      sections: [{ id: "steps", name: "Steps", steps: [reference] }],
    };

    const expanded = expandCase(holder, store.blockResolver());
    const runnable = expanded.filter(
      (entry) => entry.step.kind === "action" || entry.step.kind === "assert",
    );
    if (runnable.length === 0) throw new Error("This block has nothing to run.");

    // NAV-01: a self-starting block opens its own page, and only an approved one.
    const opening = runnable[0]!.step;
    const selfStarting =
      opening.kind === "action" &&
      opening.action === "goto" &&
      /^https?:\/\//i.test(opening.value ?? "");
    const baseUrl = selfStarting ? (opening.value ?? page.url()) : page.url();
    if (selfStarting) {
      const approved = recorder.approvedOrigins;
      const origin = new URL(baseUrl).origin;
      if (approved.length > 0 && !approved.includes(origin)) {
        throw new Error(`${origin} is not an approved origin for this project.`);
      }
    }

    return { recorder, page, block, binding, bindings, occurrenceId, runnable, selfStarting, baseUrl };
  }

  async #insertBlock(blockUuid: string, chosen: Readonly<Record<string, string>>): Promise<void> {
    const { recorder, page, block, binding, bindings, occurrenceId, runnable, selfStarting, baseUrl } =
      this.#blockToInsert(blockUuid, chosen);

    const values = await this.#credentialsForSteps(runnable.map(({ step }) => step), baseUrl);

    await recorder.beginInsertion(page);
    const execution: ExecutionContext = {
      page,
      baseUrl,
      ...(values.size === 0 ? {} : { credentials: values }),
      timeoutMs: 10_000,
    };
    const wording = blockWording(block);
    let decided = false;

    try {
      for (const [index, entry] of runnable.entries()) {
        if (recorder.insertionCancelled) return;
        try {
          await replayStep(execution, entry.step);
        } catch (cause) {
          const reason = await replayProblem(page, entry.step, cause);
          // MVP-26: the failure names the block, the action and the page it is on.
          // Nothing partial is recorded and no retry is attempted.
          decided = true;
          await recorder.failInsertion(page, {
            blockName: block.name,
            operationNumber: index + 1,
            instruction: instructionFor(entry.step),
            reason,
            url: page.url(),
          });
          return;
        }
      }

      await settle(page, 2000).catch(() => undefined);
      decided = true;
      await recorder.completeInsertion(page, {
        binding,
        bindings,
        occurrenceId,
        selfStarting,
        ...(wording === undefined ? {} : { wording }),
      });
    } finally {
      // However this ends, capture never stays suspended behind it.
      if (!decided) await recorder.abandonInsertion(page);
    }
  }

  /**
   * REC-04: put the live page where an edit will be made. Without a confirmation
   * this only previews what would be replayed; with one it replays exactly that
   * setup with capture suspended and hands the same page to the recorder.
   */
  async #preparePosition(body: Omit<PreparePositionCommand, "type">, socket: WebSocket): Promise<void> {
    const { definition, baseUrl, setup, review } = this.#setupFor(body);
    const { controller } = this.#options;

    if (body.confirm === undefined) {
      const needed = this.#setupNeeds(definition, setup).filter((need) => !this.#isAvailable(need));
      this.#send(socket, {
        type: "setup-preview",
        caseUuid: body.caseUuid,
        boundary: body.boundary,
        stepId: body.stepId ?? null,
        setup: setup.setup.map((planned) => planned.instruction),
        repeats: setup.repeatedSubmissions.map((entry) => entry.instruction),
        blockers: setup.blockers.map((blocker) => ({ kind: blocker.kind, detail: blocker.detail })),
        asksFor: needed.map(({ field }) => field),
        unlocks: this.#usesVault(setup) && (await this.#saved.status()).state !== "ready",
        review,
      });
      return;
    }

    if (body.confirm !== review) {
      throw new Error("This case changed after you reviewed what runs first. Choose Record again.");
    }
    if (setup.blockers.length > 0) {
      throw new Error(setup.blockers.map((blocker) => blocker.detail).join("; "));
    }

    const recorder = this.#recorderOrThrow();
    const requireIdle = (): void => {
      if (recorder.mode === "recording" || recorder.mode === "paused") {
        throw new Error("Finish or cancel the recording in progress first.");
      }
    };
    if (controller.page !== null) requireIdle();
    await this.#setupRun;
    if (controller.page === null) {
      await controller.desk?.leave();
      await controller.openTarget(baseUrl);
    }
    const page = controller.page;
    if (page === null) throw new Error("The browser could not be opened.");
    requireIdle();

    const run = this.#runSetup(page, definition, setup, body);
    this.#setupRun = run.then(
      () => undefined,
      () => undefined,
    );
    if (!(await run)) return;
    this.#send(socket, {
      type: "position-prepared",
      caseUuid: body.caseUuid,
      boundary: body.boundary,
      stepId: body.stepId ?? null,
    });
  }

  #setupFor(body: Omit<PreparePositionCommand, "type">) {
    const store = this.#store();
    // PROJ-04: the setup is the one the case would actually run, so it is resolved
    // from the saved revision and never from an unsaved draft.
    const definition = store.readActive(body.caseUuid);
    if (definition === null) throw new Error("Save the case before preparing the page for an edit.");

    const profile = this.#options.controller.profile;
    const baseUrl = startingOrigin(definition) ?? profile?.baseUrl ?? this.#projectStartUrl();
    if (baseUrl === null) {
      throw new Error("Needs destination: give this case a start page, or open a browser to prepare it.");
    }

    const position: EditPosition = {
      boundary: body.boundary,
      ...(body.stepId === undefined ? {} : { stepId: body.stepId }),
      ...(body.occurrence === undefined ? {} : { occurrence: body.occurrence }),
    };
    const [row] = selectedRows(definition.dataset, store.datasetFor(definition));
    const resolved = resolveSetup(definition, {
      position,
      baseUrl,
      environmentLabel: profile?.environmentLabel ?? "Local",
      approvedOrigins: profile?.approvedOrigins ?? [],
      resolveBlock: store.blockResolver(),
      ...(row === undefined ? {} : { row }),
    });
    const setup = { ...resolved, blockers: resolved.blockers.filter(({ kind }) => kind !== "missing-credential") };
    const review = createHash("sha256")
      .update(JSON.stringify([setup.revisionId, setup.datasetRowId, baseUrl, position, setup.setup, setup.replaced]))
      .digest("hex");
    return { definition, baseUrl, setup, review };
  }

  #setupNeeds(definition: CaseDefinition, setup: SetupPlan): readonly MissingBinding[] {
    const destination = siteOf(setup.baseUrl);
    const uses = setup.setup.flatMap(({ step, blockRevisionIds }) => {
      const block = blockRevisionIds?.[0] === undefined ? undefined : this.#store().readBlockRevision(blockRevisionIds[0])?.name;
      return credentialIdsIn(step.value).map((referenceId) => ({
        referenceId,
        destination,
        where: definition.id,
        ...(block === undefined ? {} : { block }),
      }));
    });
    return this.#withEveryUse(missingBindings(uses, this.#declaredReferences({ ...setup, steps: setup.setup }), []));
  }

  #sessionProvides(referenceId: string): boolean {
    return this.#options.recorder?.hasCredentials === true && isLegacyAlias(referenceId);
  }

  #isAvailable(need: MissingBinding): boolean {
    const entries = this.#saved.entries(this.#project());
    if (isConnected(need, entries)) return true;
    const bound = entries.some((entry) => entry.referenceId === need.referenceId && sameSite(entry.site, need.site));
    return !bound && this.#sessionProvides(need.referenceId);
  }

  #usesVault(setup: SetupPlan): boolean {
    return setup.requiredCredentials.some(
      (id) => this.#project().credentialFor(id, setup.baseUrl) !== null || !this.#sessionProvides(id),
    );
  }

  async #runSetup(
    page: Page,
    definition: CaseDefinition,
    setup: SetupPlan,
    body: Omit<PreparePositionCommand, "type">,
  ): Promise<boolean> {
    const recorder = this.#recorderOrThrow();
    const desk = this.#deskOrThrow();
    const needs = this.#setupNeeds(definition, setup);
    const usesVault = this.#usesVault(setup);
    const signal = desk.beginSetup();
    const reviewOf = (note: string, asked: readonly MissingBinding[], needsVault: boolean): ValueReview => ({
      note,
      needsVault,
      requests: () => {
        const entries = this.#saved.entries(this.#project());
        return asked.flatMap((need, index) =>
          this.#isAvailable(need) ? [] : [valueRequest(String(index), need, entries)],
        );
      },
      connect: (answers) =>
        this.#connectValues(
          recorder,
          answers.map(({ key, source }) => {
            const need = asked[Number(key)];
            if (need === undefined) throw new Error("What’s missing has changed. Check the list and confirm again.");
            return { referenceId: need.referenceId, site: need.site, source };
          }),
          asked,
        ),
    });

    let handedOver = false;
    try {
      // REC-04: when setup replayed, the page is already where the edit belongs and
      // the case already carries its own start, so the recording suggests none. A
      // position with nothing before it still owns the opening navigation.
      await recorder.start(page, { seedStart: setup.setup.length === 0, preparing: true });
      // MVP-14: both sides of the edit, so an interruption can be recovered exactly.
      desk.adoptDraft();
      recorder.setEdit({
        caseUuid: body.caseUuid,
        boundary: body.boundary,
        stepId: body.stepId ?? null,
        replacing: setup.replaced.map((planned) => planned.stepId),
        ...(body.occurrence === undefined ? {} : { occurrence: body.occurrence }),
      });
      await page.bringToFront();

      const lacking = needs.some((need) => !this.#isAvailable(need));
      if (lacking || (usesVault && (await this.#saved.status()).state !== "ready")) {
        const note = `${placeWording(definition, body)} · Capture is off. Confirm these values to run the earlier steps once.`;
        if (!(await desk.askForValues(reviewOf(note, needs, usesVault)))) return false;
      }

      const outcome = await replaySetup({
        page,
        baseUrl: setup.baseUrl,
        steps: setup.setup,
        signal,
        approves: (url) => recorder.approves(url),
        resolve: (referenceIds) => this.#valuesForFill(referenceIds, setup.baseUrl),
        ask: (planned) => {
          const asked = needs.filter(({ referenceId }) => credentialIdsIn(planned.step.value).includes(referenceId));
          return desk.askForValues(
            reviewOf(`Setup is waiting at “${planned.instruction}” · Capture is off. Earlier steps won’t run again.`, asked, true),
          );
        },
      });
      if (outcome.kind === "cancelled") return false;
      handedOver = true;
      desk.endSetup();
      if (outcome.kind === "ready") {
        await recorder.abandonInsertion(page);
        return true;
      }
      // REC-04: the draft is untouched and capture waits, paused, for the
      // analyst to put the page right by hand.
      await recorder.failInsertion(page, {
        blockName: "Setup",
        operationNumber: outcome.index + 1,
        instruction: setup.setup[outcome.index]!.instruction,
        reason: outcome.reason,
        url: page.url(),
      });
      return true;
    } finally {
      if (!handedOver && !signal.aborted) await desk.cancel();
      desk.endSetup();
    }
  }

  async #valuesForFill(referenceIds: readonly string[], destination: string): Promise<SetupValues | null> {
    try {
      const { values, unbound } = await this.#bindCredentials(referenceIds, destination);
      if (unbound.length > 0) return null;
      await this.#refreshMasking();
      return { values, removed: this.#holdInTarget(values, destination) };
    } catch (cause) {
      if (cause instanceof SavedValuesUnreachable) return null;
      throw cause;
    }
  }

  #deskOrThrow(): RecorderDesk {
    const desk = this.#options.controller.desk;
    if (desk === null) throw new Error("Recording is not available.");
    return desk;
  }

  async #openBrowser(): Promise<void> {
    const { controller, prefillUrl } = this.#options;
    if (controller.page !== null && controller.snapshot().detail === undefined) {
      await controller.page.bringToFront();
      return;
    }
    const destination = this.#projectStartUrl() ?? prefillUrl;
    if (destination === undefined) await this.#openStartPage();
    else await controller.openTarget(destination);
    const { detail } = controller.snapshot();
    if (detail !== undefined) throw new Error(detail);
  }

  async #openStartPage(): Promise<void> {
    const project = this.#projectStartUrl();
    const page = `${this.#editorOrigin()}/start${project === null ? "" : `?project=${encodeURIComponent(project)}`}`;
    await this.#options.controller.openStartPage(page);
  }

  #connectDesk(): void {
    const { controller, recorder, store, openManager } = this.#options;
    if (controller.desk === null || recorder === undefined || store === undefined) return;
    controller.desk.services = {
      blocks: () =>
        store.listCases(this.#workspaceId(), { kind: "block" }).flatMap((row) => {
          const block = store.readActiveBlock(row.uuid);
          return block === null
            ? []
            : [
                {
                  uuid: row.uuid,
                  name: row.name,
                  steps: Math.max(1, (block.instructions ?? []).length),
                  inputs: unlockedInputs(block.inputs),
                },
              ];
        }),
      blockNames: () => store.listCases(this.#workspaceId(), { kind: "block" }).map((row) => row.name),
      caseIds: () => store.takenIds(this.#workspaceId()),
      groups: () => this.#project().listGroups().map(({ id, name }) => ({ id, name })),
      projectName: () => this.#projectName(),
      savedValues: (site, role) =>
        this.#saved
          .entries(this.#project())
          .filter((entry) => entry.stored && entry.site === site && (role === undefined || entry.role === role))
          .map((entry) => ({ value: entry.referenceId, label: entry.localName })),
      savedName: (referenceId) => this.#project().credentialFor(referenceId)?.localName ?? null,
      vault: () => this.#saved.status(),
      unlockVault: async () => {
        const status = await this.#saved.unlock();
        await this.#publishCredentials();
        return status;
      },
      saveValue: async ({ role, site, field, localName, value, referenceId }) => {
        const id = referenceId ?? newCredentialId(() => randomUUID().replaceAll("-", ""));
        await this.#saved.save(this.#project(), recorder, { id, role, site, field }, localName, value);
        await this.#refreshMasking();
        await this.#publishCredentials();
        return id;
      },
      fillValue: async (referenceId, site) => {
        const page = controller.page;
        if (page === null) throw new Error("No target is open.");
        await this.#fillInTarget(page, referenceId, site);
      },
      neededValues: (uuid, bindings) => this.#valuesNeededBy(uuid, bindings),
      insertBlock: (uuid, bindings) => this.#insertBlock(uuid, bindings),
      checkpoint: () => this.#checkpointRecording(recorder),
      recordings: () =>
        store
          .listRecordings(this.#workspaceId())
          .filter((row) => row.caseUuid === null)
          .map((row) => {
            const { boundaries, kind } = JSON.parse(row.payload) as RecordingCheckpoint;
            return {
              sessionId: row.sessionId,
              label: boundaries[0]?.text ?? "Unfinished recording",
              detail: `${kind === "block" ? "Block" : "Case"} · ${boundaries.length} step${boundaries.length === 1 ? "" : "s"}`,
            };
          }),
      readRecording: (id) => {
        const row = store.readRecording(id);
        return row === null ? null : (JSON.parse(row.payload) as RecordingCheckpoint);
      },
      discardRecording: (id) => {
        store.discardRecording(id);
        this.#publishRecordings();
      },
      publish: (publication) => this.#publishFromBrowser(recorder, publication),
      ...(openManager === undefined
        ? {}
        : {
            viewCase: (uuid: string) => {
              if (this.#showInOpenManager(uuid)) return "shown" as const;
              openManager(`${this.#address?.url ?? ""}&case=${encodeURIComponent(uuid)}`);
              return "opened" as const;
            },
          }),
    };
  }

  #publishFromBrowser(recorder: RecorderSession, publication: RecordingPublication): PublishedRecording {
    const store = this.#store();
    const steps = publication.kind === "block" ? recorder.steps().filter((entry) => !isPageOpening(entry)) : recorder.steps();
    const recorded = draftFromRecording(steps, recorder.boundaries, publication.name);
    const issue = [...draftErrors(recorded.draft).values()][0]?.[0];
    if (issue !== undefined) throw new Error(issue.message);
    const definition = draftToDefinition(recorded.draft, {
      uuid: recorded.draft.uuid,
      id: publication.tcid,
      revisionId: newUuid(),
    }) as CaseDefinition;

    const published =
      publication.kind === "block"
        ? this.#publishStandaloneBlock(recorder, publication, definition)
        : store.publishRecording(this.#workspaceId(), {
            tcid: publication.tcid,
            name: publication.name,
            groupId: publication.groupId,
            ...(publication.newGroupName === "" ? {} : { newGroupName: publication.newGroupName }),
            blocks: recorded.blocks,
            definition: this.#withCredentials(definition),
            sessionId: recorder.recordingId,
          });
    this.#publishLibrary({});
    for (const socket of this.#sockets) this.#publishBlocks(socket, {});
    this.#publishRecordings();
    const uuid = "caseUuid" in published ? published.caseUuid : published.blockUuid;
    return {
      uuid,
      number: store.history(uuid).find((revision) => revision.revisionId === published.revisionId)?.number ?? 1,
      blocks: publication.kind === "block" ? [] : recorded.blocks.map((block) => block.name),
    };
  }

  #publishStandaloneBlock(
    recorder: RecorderSession,
    publication: RecordingPublication,
    definition: CaseDefinition,
  ): { blockUuid: string; revisionId: string } {
    const section = definition.sections[0]!;
    const { block } = stageBlock(
      section.steps,
      section.steps.map((step) => step.id),
      { uuid: definition.uuid, id: publication.tcid, name: publication.name, revisionId: definition.revisionId },
    );
    const kept = new Set(block.steps.map((step) => step.id));
    const instructions = resolveInstructions(section)
      .map((instruction) => ({
        ...instruction,
        operationIds: instruction.operationIds.filter((id) => kept.has(id)),
      }))
      .filter((instruction) => instruction.operationIds.length > 0);
    return this.#store().publishBlockRecording(this.#workspaceId(), {
      block: { ...block, instructions },
      sessionId: recorder.recordingId,
    });
  }

  #recorderOrThrow(): RecorderSession {
    const recorder = this.#options.recorder;
    if (recorder === undefined) throw new Error("This editor has no recorder.");
    return recorder;
  }

  #store(): WorkspaceStore {
    const store = this.#options.store;
    if (store === undefined) throw new Error("This editor has no local library.");
    return store;
  }

  /** PROJ-01: the project the analyst switched to, over the one the editor opened. */
  #selectedProject: string | null = null;

  #openProjectId(): string | null {
    return this.#selectedProject ?? this.#options.workspaceId ?? null;
  }

  #workspaceId(): string {
    const id = this.#openProjectId();
    if (id === null) throw new Error("Open a project first.");
    return id;
  }

  #requireSwitchable(): void {
    const mode = this.#options.recorder?.mode;
    if (mode === "recording" || mode === "paused") {
      throw new Error("Finish or cancel the recording before switching project.");
    }
    if (this.#cancelRun !== null && this.#batchProgress === null) {
      throw new Error("Finish or cancel the run before switching project.");
    }
  }

  async #openProject(id: string, socket: WebSocket): Promise<void> {
    this.#store().markWorkspaceOpened(id, new Date().toISOString());
    this.#selectedProject = id;
    this.#saved.endManaging(socket);
    this.#publishProjects();
    this.#publishLibrary({});
    this.#publishBlocks(socket, {});
    this.#publishRecordings();
    await this.#publishCredentials();
  }

  #groupNameOf(caseUuid: string): string {
    return this.#store().collectionCases(this.#workspaceId()).find((member) => member.uuid === caseUuid)?.groupName ?? "";
  }

  #projectName(): string {
    const id = this.#workspaceId();
    return this.#store().listWorkspaces().find((project) => project.id === id)?.name ?? "";
  }

  #project(): ProjectView {
    return this.#store().project(this.#workspaceId());
  }

  async #publishCredentials(): Promise<void> {
    if (this.#options.store === undefined || this.#openProjectId() === null) return;
    const vault = await this.#saved.status();
    this.#broadcast({ type: "credentials", authenticates: this.#saved.authenticates, entries: this.#saved.entries(this.#project()), vault });
    this.#publishReadiness();
    this.#options.controller.desk?.valuesChanged();
  }

  async #bindCredentials(referenceIds: readonly string[], destination: string): Promise<ResolvedValues> {
    try {
      return await this.#saved.resolve(
        this.#project(),
        referenceIds,
        destination,
        this.#options.recorder?.credentials,
      );
    } catch (cause) {
      await this.#publishCredentials();
      throw cause;
    }
  }

  async #fillInTarget(page: Page, referenceId: string, site: string): Promise<void> {
    const binding = this.#project().credentialFor(referenceId, site) ?? this.#project().credentialFor(referenceId);
    if (binding === null) throw new Error("That saved value is not bound in this project.");
    const { values } = await this.#bindCredentials([referenceId], binding.site);
    const value = values.get(referenceId);
    if (value === undefined) throw new SecretMissing();
    await this.#refreshMasking();
    this.#holdInTarget(values, binding.site);
    await this.#options.recorder!.fillCredential(
      page,
      { referenceId, site: binding.site, role: binding.role },
      value,
    );
  }

  #holdInTarget(values: Map<string, string>, destination: string): AbortSignal {
    const use = this.#saved.use(this.#project(), destination, values);
    if (values.size > 0) this.#targetUses.add(use);
    return use.removed;
  }

  #releaseTargetValues(): void {
    for (const use of this.#targetUses) use.end();
    this.#targetUses.clear();
  }

  async #leaveTarget(): Promise<void> {
    const { controller, recorder } = this.#options;
    recorder?.cancelInsertion();
    await controller.desk?.leave();
    this.#publishRecordings();
    await controller.closeTarget();
  }

  /** CRED-01: everything an insertion will fill, bound before the block runs. */
  async #credentialsForSteps(steps: readonly Step[], destination: string): Promise<Map<string, string>> {
    const references = referencesIn(steps, destination);
    const { values, unbound } = await this.#bindCredentials(references.map(({ id }) => id), destination);
    if (unbound.length > 0) {
      const fields = references.filter(({ id }) => unbound.includes(id)).map(({ field }) => field);
      throw new Error(`Save ${fields.join(" and ")} to your vault before running this.`);
    }
    await this.#refreshMasking();
    this.#holdInTarget(values, destination);
    return values;
  }

  async #credentialsFor(plan: RunPlan): Promise<{
    values: Map<string, string>;
    missing: readonly MissingBinding[];
  }> {
    const { values, unbound } = await this.#bindCredentials(plan.requiredCredentials, plan.baseUrl);
    const declared = this.#declaredReferences(plan);
    return {
      values,
      missing: missingBindings(
        unbound.map((referenceId) => ({
          referenceId,
          destination: plan.baseUrl,
          where: plan.tcid,
        })),
        declared,
        [],
      ),
    };
  }

  /** REC-05: write the confirmed recording, and say so plainly if it cannot be written. */
  #checkpointRecording(recorder: RecorderSession): void {
    if (this.#options.store === undefined) return;
    const checkpoint = recorder.confirmedCheckpoint();
    try {
      this.#store().checkpointRecording(
        this.#workspaceId(),
        checkpoint.sessionId,
        JSON.stringify(checkpoint),
        // REC-04: a recording prepared at a position belongs to the case it edits.
        checkpoint.edit?.caseUuid ?? null,
      );
      this.#publishRecordings();
    } catch (cause) {
      this.#broadcast({
        type: "checkpoint-failed",
        reason: cause instanceof Error ? cause.message : String(cause),
      });
      throw cause;
    }
  }

  #publishRecordings(): void {
    if (this.#options.store === undefined || this.#openProjectId() === null) return;
    this.#broadcast({
      type: "recordings",
      recordings: this.#store()
        .listRecordings(this.#workspaceId())
        .map((row) => {
          const payload = JSON.parse(row.payload) as {
            kind: RecordingKind;
            boundaries: readonly unknown[];
            steps: readonly unknown[];
          };
          return {
            sessionId: row.sessionId,
            updatedAt: row.updatedAt,
            kind: payload.kind,
            steps: payload.steps.length,
            instructions: payload.boundaries.length,
            caseUuid: row.caseUuid,
          };
        }),
    });
  }

  /** CRED-02: keep the recorder's mask list level with what this project has bound. */
  async #refreshMasking(): Promise<void> {
    const recorder = this.#options.recorder;
    if (recorder === undefined || this.#options.store === undefined) return;
    recorder.setMaskedValues(await this.#saved.allValues(this.#project()));
  }

  /** CRED-02: every value that must never appear in anything Atomy writes out. */
  async #boundValues(): Promise<readonly string[]> {
    const session = this.#options.recorder?.credentials;
    const values = session === undefined ? [] : [session.username, session.password];
    if (this.#options.store === undefined) return values.filter((value) => value !== "");
    values.push(...(await this.#saved.allValues(this.#project())));
    return values.filter((value) => value !== "");
  }

  #valueUses(): readonly ProjectValueUse[] {
    const store = this.#store();
    const names = new Map<string, string | undefined>();
    const blockName = (revisionId: string): string | undefined => {
      if (!names.has(revisionId)) names.set(revisionId, store.readBlockRevision(revisionId)?.name);
      return names.get(revisionId);
    };
    return this.#previewCollection({ kind: "all" }).members.flatMap(({ caseUuid, plans }) =>
      plans.flatMap((plan) => {
        const destination = parseTargetUrl(plan.baseUrl);
        if (!destination.ok || plan.requiredCredentials.length === 0) return [];
        const declared = this.#declaredReferences(plan);
        return plan.steps.flatMap(({ step, blockRevisionIds }) => {
          const block = blockRevisionIds?.[0] === undefined ? undefined : blockName(blockRevisionIds[0]);
          return credentialIdsIn(step.value).map((referenceId) => ({
            referenceId,
            destination: destination.origin,
            where: plan.tcid,
            caseUuid,
            declared,
            ...(block === undefined ? {} : { block }),
          }));
        });
      }),
    );
  }

  #valueNeeds(uses = this.#valueUses()): readonly ValueNeed[] {
    const entries = this.#saved.entries(this.#project());
    const missing = uses.filter(({ referenceId, destination }) => {
      const binding = entries.find((entry) => entry.referenceId === referenceId && sameSite(entry.site, destination));
      if (binding === undefined) return !this.#sessionProvides(referenceId);
      return !binding.stored && this.#saved.reachable;
    });
    return missingBindings(missing, missing.flatMap(({ declared }) => declared), []).map((need) => ({
      ...need,
      caseUuids: [...new Set(missing.filter((use) => fills(use, need)).map(({ caseUuid }) => caseUuid))],
    }));
  }

  #publishReadiness(): void {
    if (this.#options.store === undefined || this.#openProjectId() === null) return;
    const uses = this.#valueUses();
    this.#broadcast({
      type: "value-readiness",
      needs: this.#valueNeeds(uses),
      using: [...new Set(uses.map(({ caseUuid }) => caseUuid))],
    });
  }

  /** CRED-01: name every case here that fills the same value at the same destination. */
  #withEveryUse(missing: readonly MissingBinding[]): readonly MissingBinding[] {
    const uses = this.#valueUses();
    return missing.map((entry) => {
      const site = siteOf(entry.site);
      const shared = uses.filter((use) => fills(use, { ...entry, site }));
      return {
        ...entry,
        site,
        usedBy: [...new Set([...entry.usedBy, ...shared.map(({ where }) => where)])].sort(),
        blocks: [...new Set([...entry.blocks, ...shared.flatMap(({ block }) => block ?? [])])],
      };
    });
  }

  #ask(socket: WebSocket, missing: readonly MissingBinding[]): readonly MissingBinding[] {
    const asked = this.#withEveryUse(missing);
    this.#askedValues.set(socket, asked);
    return asked;
  }

  async #connectValues(
    holder: object,
    connections: readonly ValueConnection[],
    asked: readonly MissingBinding[],
  ): Promise<void> {
    const project = this.#project();
    const entries = this.#saved.entries(project);
    const needs = [...this.#valueNeeds(), ...asked.filter((need) => !isConnected(need, entries))];
    const confirmed = connections.map((connection, at) => {
      const need = needs.find((entry) => entry.referenceId === connection.referenceId && sameSite(entry.site, connection.site));
      const repeated = connections.findIndex(
        (other) => other.referenceId === connection.referenceId && sameSite(other.site, connection.site),
      ) !== at;
      if (need === undefined || repeated) throw new Error("What’s missing has changed. Check the list and confirm again.");
      const { referenceId: id, role, site, field } = need;
      if (connection.source.kind === "existing") {
        this.#saved.requireCompatible(project, need, connection.source.valueId);
      } else if (connection.source.localName.trim() === "" || connection.source.value === "") {
        throw new Error(`Enter a name and a value for ${field}.`);
      }
      return { reference: { id, role, site, field }, source: connection.source };
    });
    try {
      for (const { reference, source } of confirmed) {
        if (source.kind === "existing") this.#saved.bind(project, reference, source.valueId);
        else await this.#saved.save(project, holder, reference, source.localName, source.value);
      }
      await this.#refreshMasking();
    } finally {
      await this.#publishCredentials();
    }
  }

  #awaitsApproval(plan: RunPlan): boolean {
    return this.#store().isImportedRevision(plan.revisionId) && !this.#approvedPackageRuns.has(this.#reviewKey(plan.revisionId, plan.baseUrl));
  }

  #resolverWith(newBlocks: readonly unknown[] = []): BlockResolver {
    return withNewBlocks(this.#store().blockResolver(), newBlocks as readonly BlockDefinition[]);
  }

  #withCredentials(definition: CaseDefinition, declared: readonly CredentialReference[] = []): CaseDefinition {
    const steps = definition.sections.flatMap((section) => section.steps);
    const opening = steps.find((step) => step.action === "goto")?.value ?? "";
    const known = [...(definition.credentials ?? []), ...declared];
    const saved = this.#saved.entries(this.#project());
    const credentials = referencesIn(steps, opening)
      .filter(({ id }) => !isLegacyAlias(id))
      .map((reference) => {
        const existing = known.find(({ id }) => id === reference.id);
        if (existing !== undefined) return existing;
        const entry = saved.find(({ referenceId }) => referenceId === reference.id);
        return entry === undefined
          ? reference
          : { id: reference.id, role: entry.role, site: entry.site, field: entry.field };
      });
    const unused = known.filter(({ id }, at) =>
      !credentials.some((reference) => reference.id === id) && known.findIndex((entry) => entry.id === id) === at);
    const all = [...unused, ...credentials];
    return all.length === 0 ? definition : { ...definition, credentials: all };
  }

  #declaredReferences(plan: Pick<RunPlan, "revisionId" | "steps" | "baseUrl">): readonly CredentialReference[] {
    const definition = this.#options.store?.readRevision(plan.revisionId);
    const declared = definition?.credentials ?? [];
    return [
      ...declared,
      ...referencesIn(plan.steps.map(({ step }) => step), plan.baseUrl).filter(
        ({ id }) => !declared.some((reference) => reference.id === id),
      ),
    ];
  }

  /** NAV-01: an origin approval belongs to the project that reviewed it. */
  #reviewKey(revisionId: string, origin: string): string {
    return `${this.#workspaceId()} ${revisionId} ${origin}`;
  }

  #projectStartUrl(): string | null {
    const id = this.#openProjectId();
    const project = this.#options.store?.listWorkspaces().find((entry) => entry.id === id);
    return project?.startUrl ?? null;
  }

  #publishBrowsers(): void {
    const resolution = this.#browsers.resolve("recording");
    this.#broadcast({
      type: "browsers",
      installations: this.#browsers.installations,
      settings: this.#browsers.settings,
      platform: this.#browsers.platform,
      problem: resolution.ok ? null : { reason: resolution.reason, remedy: resolution.remedy },
    });
  }

  #publishProjects(): void {
    const current = this.#openProjectId();
    this.#broadcast({
      type: "projects",
      projects: this.#store()
        .summarizeWorkspaces()
        .map((project) => ({ ...project, current: project.id === current })),
    });
  }

  #publishCollections(socket: WebSocket): void {
    const store = this.#store();
    const workspaceId = this.#workspaceId();
    const cases = store.collectionCases(workspaceId).map((entry) => {
      const row = store.getCase(entry.uuid)!;
      return { ...entry, tcid: row.tcid, name: row.name };
    });
    const suites = store.listCases(workspaceId, { kind: "suite" }).flatMap((row) => {
      const suite = store.readActiveSuite(row.uuid);
      return suite === null ? [] : [{ uuid: suite.uuid, name: suite.name, revisionId: suite.revisionId, entries: suite.entries }];
    });
    this.#send(socket, { type: "collections", cases, suites });
  }

  #resolveCollectionSelection(selection: CollectionSelection): CollectionSelection {
    if (selection.kind !== "suite" || selection.suiteUuid === undefined) return selection;
    const row = this.#store().listCases(this.#workspaceId(), { kind: "suite" }).find((item) => item.uuid === selection.suiteUuid);
    const suite = row === undefined ? null : this.#store().readActiveSuite(row.uuid);
    if (suite === null) throw new Error("This suite is no longer available.");
    return {
      kind: "suite", suiteUuid: suite.uuid, suiteRevisionId: suite.revisionId,
      entries: suite.entries.map((entry) => ({
        caseUuid: entry.caseUuid,
        ...(entry.follow === true ? {} : { revisionId: entry.revisionId }),
        ...(entry.range === undefined ? {} : { range: entry.range }),
      })),
    };
  }

  #collectionDraftVersions(preview: CollectionPreview): string {
    return createHash("sha256").update(JSON.stringify(preview.members.map((member) => {
      const draft = this.#store().readDraft(member.caseUuid);
      return [member.caseUuid, draft?.baseRevisionId, draft?.payload];
    }))).digest("hex");
  }

  #previewCollection(selection: CollectionSelection): CollectionPreview {
    const store = this.#store();
    const profile = this.#options.controller.profile;
    return previewCollection(selection, {
      cases: store.collectionCases(this.#workspaceId()),
      readRevision: (id) => store.readRevision(id),
      readDataset: (definition) => store.datasetFor(definition),
      resolveBlock: store.blockResolver(),
      destination: (definition) => ({
        baseUrl: startingOrigin(definition) ?? profile?.baseUrl ?? this.#projectStartUrl() ?? "",
        environmentLabel: profile?.environmentLabel ?? "Local",
        approvedOrigins: profile?.approvedOrigins ?? [],
      }),
      launchSettings: this.#browsers.settings,
    });
  }

  #publishBatches(socket: WebSocket): void {
    this.#send(socket, {
      type: "batches",
      batches: this.#store().listBatches(this.#workspaceId()).map(batchMessage),
    });
  }

  #publishLibrary(filter: { query?: string; tag?: string; includeArchived?: boolean }): void {
    const store = this.#store();
    const project = this.#project();
    const rows = store.listCases(this.#workspaceId(), { includeArchived: true, ...filter });
    this.#broadcast({
      type: "library",
      groups: project.listGroups().map((group) => ({
        id: group.id,
        name: group.name,
        cases: group.cases,
      })),
      ungrouped: project.ungroupedCount(),
      cases: rows.map((row) => ({
        uuid: row.uuid,
        tcid: row.tcid,
        name: row.name,
        groupId: store.groupOf(row.uuid),
        suite: row.suite,
        tags: row.tags,
        archived: row.archived,
        activeNumber: row.activeNumber,
        hasDraft: store.readDraft(row.uuid) !== null,
        lastRun: (() => {
          const latest = store.latestRun(row.uuid);
          return latest === null ? null : summaryOf(latest);
        })(),
        ...this.#missingDestination(row.uuid),
        ...this.#firstIssue(row.uuid),
      })),
    });
    this.#publishReadiness();
    this.#publishProjects();
  }

  #firstIssue(caseUuid: string): { issue?: { stepId: string; message: string } } {
    const definition = this.#store().readActive(caseUuid);
    if (definition === null) return {};
    const [found] = draftErrors(definitionToDraft(definition));
    if (found === undefined) return {};
    const [stepId, errors] = found;
    return { issue: { stepId, message: errors[0]!.message } };
  }

  #missingDestination(caseUuid: string): { destination?: { proposed: string | null } } {
    const store = this.#store();
    const definition = store.readActive(caseUuid);
    if (definition === null || startingOrigin(definition) !== null || this.#projectStartUrl() !== null) return {};
    try {
      const plan = freezePlan(definition, { baseUrl: "http://unconfirmed.invalid", resolveBlock: store.blockResolver() });
      if (!lacksOwnPage(plan)) return {};
    } catch (cause) {
      if (cause instanceof ExpansionError) return {};
      throw cause;
    }
    const latest = store.latestRun(caseUuid);
    const target = latest === null ? null : store.readRun(latest.runId)?.baseUrl ?? null;
    const parsed = target === null ? null : parseTargetUrl(target);
    return { destination: { proposed: parsed?.ok === true ? parsed.origin : null } };
  }

  /**
   * EDIT-05: a case opens into the window that asked for it. Broadcasting it would
   * overwrite the draft another window is editing.
   */
  #usageEvent(blockUuid: string): ServerEvent {
    const store = this.#store();
    const active = store.readActiveBlock(blockUuid);
    return {
      type: "block-usage",
      blockUuid,
      entries: store.blockUsage(this.#workspaceId(), blockUuid).map((row) => {
        const behind = row.occurrences.some(
          (entry) => entry.pinnedRevisionId !== active?.revisionId,
        );
        const stale = row.occurrences.find((entry) => entry.pinnedRevisionId !== active?.revisionId);
        const pinned = stale === undefined ? null : store.readBlockRevision(stale.pinnedRevisionId);
        return {
          caseUuid: row.caseUuid,
          tcid: row.tcid,
          name: row.name,
          caseRevisionNumber: row.caseRevisionNumber,
          occurrences: row.occurrences,
          behind,
          changes:
            pinned === null || active === null ? [] : blockRevisionDiff(pinned, active),
        };
      }),
    };
  }

  #blockReviewEvent(block: BlockDefinition): ServerEvent {
    const review = this.#store().reviewBlock(this.#workspaceId(), block);
    return { type: "block-review", blockUuid: block.uuid, ...review };
  }

  #publishBlocks(socket: WebSocket, filter: { query?: string; tag?: string }): void {
    const store = this.#store();
    const workspaceId = this.#workspaceId();
    const rows = store.listCases(workspaceId, { ...filter, kind: "block" });
    this.#send(socket, {
      type: "blocks",
      blocks: rows.flatMap((row) => {
        const block = store.readActiveBlock(row.uuid);
        if (block === null || row.activeRevisionId === null) return [];
        return [
          {
            uuid: row.uuid,
            id: row.tcid,
            name: row.name,
            activeRevisionId: row.activeRevisionId,
            activeNumber: row.activeNumber,
            inputs: block.inputs,
            steps: block.steps,
            usedBy: store.blockUsage(workspaceId, row.uuid).length,
            definition: block,
            revisions: store.history(row.uuid).map(({ revisionId, number }) => ({ revisionId, number })),
          },
        ];
      }),
    });
  }

  #publishCase(caseUuid: string, socket: WebSocket, reason: "opened" | "saved" = "opened"): void {
    const store = this.#store();
    const row = store.getCase(caseUuid);
    if (row === null) throw new Error(`unknown case ${caseUuid}`);
    this.#send(socket, {
      type: "case-opened",
      reason,
      caseUuid,
      tcid: row.tcid,
      name: row.name,
      definition: store.readActive(caseUuid),
      activeRevisionId: row.activeRevisionId,
      history: store.history(caseUuid),
      draftPayload: store.readDraft(caseUuid)?.payload ?? null,
      runs: store.listRuns(caseUuid).map(summaryOf),
    });
  }

  #publishRecorder(): void {
    const recorder = this.#options.recorder;
    if (recorder === undefined) return;
    const snapshot = recorder.snapshot();
    this.#broadcast({
      type: "recorder",
      sessionId: recorder.sessionId,
      kind: recorder.kind,
      kindLocked: recorder.kindLocked,
      pending: recorder.pendingOperations,
      mode: snapshot.mode,
      boundaries: recorder.boundaries.map((boundary) => ({
        ...(boundary.text === undefined ? {} : { text: boundary.text }),
        ...(boundary.expectedResult === undefined
          ? {}
          : { expectedResult: boundary.expectedResult }),
        ...(boundary.block === undefined ? {} : { block: boundary.block }),
      })),
      steps: snapshot.steps.map((entry) => ({
        recorded: entry.step,
        kind: entry.step.kind,
        // NAV-01: the seeded start carries no captured operation behind it.
        ...(entry.sequences.length === 0 ? { provisional: true } : {}),
        // REC-03: which confirmed step this operation belongs to.
        ...(() => {
          const at = entry.sequences.length === 0 ? 0 : Math.min(...entry.sequences);
          const index = recorder.boundaries.findIndex((boundary) => at <= boundary.to);
          return index === -1 ? {} : { boundary: index };
        })(),
        ...(entry.step.action === undefined ? {} : { action: entry.step.action }),
        ...(entry.step.target?.role === undefined ? {} : { targetRole: entry.step.target.role }),
        ...(entry.step.target?.name === undefined ? {} : { targetName: entry.step.target.name }),
        ...(entry.step.target?.label === undefined ? {} : { targetLabel: entry.step.target.label }),
        ...(entry.step.value === undefined
          ? entry.step.description === undefined
            ? {}
            : { value: entry.step.description }
          : { value: entry.step.value }),
        ...(entry.step.unresolved === true ? { unresolved: true } : {}),
        ...(entry.step.blockRef === undefined ? {} : { blockRef: entry.step.blockRef }),
        ...(entry.step.bindings === undefined ? {} : { bindings: entry.step.bindings }),
        ...(entry.step.occurrenceId === undefined ? {} : { occurrenceId: entry.step.occurrenceId }),
      })),
      gapFlagged: snapshot.gapFlagged,
      pauseReason: snapshot.pauseReason,
      preparing: snapshot.preparing,
      credentialsSet: recorder.hasCredentials,
      insertion: recorder.insertion,
    });
  }

  #send(socket: WebSocket, event: ServerEvent): void {
    if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(event));
  }

  #showInOpenManager(caseUuid: string): boolean {
    const manager = [...this.#sockets].filter((socket) => socket.readyState === socket.OPEN).at(-1);
    const saved = this.#store().listCases(this.#workspaceId(), {}).find((row) => row.uuid === caseUuid);
    if (manager === undefined || saved === undefined) return false;
    this.#send(manager, { type: "show-case", caseUuid, name: saved.name });
    return true;
  }

  #broadcast(event: ServerEvent): void {
    for (const socket of this.#sockets) this.#send(socket, event);
  }

  /** Stops every service this process owns (GUI-01, OPS-01). */
  async stop(): Promise<void> {
    this.#unsubscribe?.();
    this.#unsubscribe = null;
    for (const socket of this.#sockets) socket.terminate();
    this.#sockets.clear();
    await new Promise<void>((done) => {
      if (this.#wss === null) return done();
      this.#wss.close(() => done());
    });
    this.#wss = null;
    const http = this.#http;
    this.#http = null;
    if (http !== null) {
      http.closeAllConnections();
      await new Promise<void>((done) => http.close(() => done()));
    }
    this.#address = null;
    this.#saved.close();
    await this.#options.controller.dispose();
  }
}
