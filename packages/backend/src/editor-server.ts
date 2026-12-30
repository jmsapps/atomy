import { randomUUID } from "node:crypto";
import type { AssetVault } from "./asset-vault.js";
import { readBundleFile } from "./bundle-file.js";
import { importBundle, StaleImport } from "./bundle-import.js";
import { openBundle, reviewBundle, supplyEarlier, type BundleSession } from "./bundle-review.js";
import { bundleContents, projectBasis, writeProjectBundle, type BundleSource } from "./project-bundle.js";
import { createReadStream, existsSync } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { isDeepStrictEqual } from "node:util";
import { extname, join, normalize, resolve, sep } from "node:path";
import type { Duplex } from "node:stream";
import { createHash, timingSafeEqual } from "node:crypto";
import type { BlockDefinition, BundleAnswers, CaseDefinition } from "@atomy/core";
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
  PROTOCOL_VERSION,
  credentialIdsIn,
  isConnected,
  isLegacyAlias,
  missingBindings,
  sameSite,
  siteOf,
  destinationOf,
  ENVIRONMENT_SITE,
  credentialsInBlocks,
  resolveSite,
  portableSite,
  resolveAddress,
  lacksStartPage,
  newCredentialId,
  resolveInstructions,
  validateBinding,
  swapOccurrence,
  upgradeOccurrences,
  type CredentialReference,
  type EnvironmentFields,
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
  rollUpVerdicts,
  type BatchMessage,
  type LastRunMessage,
  type BatchProgressEvent,
} from "@atomy/core";
import { WebSocketServer, type WebSocket } from "ws";
import { TargetController } from "./target-controller.js";
import { BrowserService } from "./browser-service.js";
import { SavedValues, SavedValuesUnreachable, type ResolvedValues, type ValueUse } from "./saved-values.js";
import { NoProtectedStore, SecretMissing, type ProtectedStore } from "./secret-store.js";
import type { NeededValue, PublishedRecording, RecorderDesk, RecordingPublication, ValueReview } from "./recorder-desk.js";
import type { RecorderSession, RecordingCheckpoint } from "./recorder-session.js";
import {
  StaleWriteError,
  type EnvironmentRow,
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
import { rm } from "node:fs/promises";
import { explainRun, selectBatch, selectRun } from "./report-selection.js";
import { batchWorkbookName, runWorkbookName, writeBatchWorkbook, writeRunWorkbook } from "./results-workbook.js";
import type { Page } from "playwright";

function summaryOf(store: WorkspaceStore, run: StoredRun) {
  return {
    runId: run.runId,
    outcome: run.outcome,
    reason: run.reason,
    explanation: explainRun(store, run),
    startedAt: run.startedAt,
    environmentId: run.environmentId,
    environmentLabel: run.environmentLabel,
    baseUrl: run.baseUrl,
    stale: run.stale,
    tcid: run.tcid,
    revisionId: run.revisionId,
    datasetRowId: run.datasetRowId ?? null,
    profile: run.profile ?? null,
    caseUuid: run.caseUuid,
  };
}

function batchMessage(store: WorkspaceStore, batch: StoredBatch): BatchMessage {
  const rows = batch.rows.map(({ state, groupName, planned, run }) => ({
    tcid: planned.tcid,
    caseName: planned.caseName,
    caseUuid: planned.caseUuid,
    groupName,
    datasetRowId: planned.datasetRowId,
    state,
    outcome: run?.outcome ?? null,
    reason: run?.reason ?? null,
    explanation: run === null ? null : explainRun(store, run),
    runId: run?.runId ?? null,
    stale: run?.stale ?? false,
  }));
  return {
    batchId: batch.batchId,
    environmentLabel: batch.rows[0]?.planned.environmentLabel ?? "",
    baseUrl: batch.rows[0]?.planned.baseUrl ?? "",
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
  environment: EnvironmentRow,
  cause: ExpansionError,
): RunRecord {
  return {
    runId: randomUUID(),
    caseUuid: definition.uuid,
    tcid: definition.id,
    caseName: definition.name,
    revisionId: definition.revisionId,
    environmentId: environment.id,
    environmentLabel: environment.name,
    baseUrl: environment.baseUrl,
    startedAt: new Date().toISOString(),
    durationMs: 0,
    outcome: "blocked",
    reason: `${cause.message} — at ${cause.path}`,
    datasetRowId: null,
    profile: environment.name,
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

function attachment(name: string): string {
  return `attachment; filename="${name.replace(/[^\x20-\x7e]|["\\]/g, "_")}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

const MAX_BUNDLE = 200_000_000;

const NOTHING_ANSWERED: BundleAnswers = { picks: {}, accepted: [] };

interface ProjectItem {
  readonly uuid: string;
  readonly name: string;
  readonly activeRevisionId: string | null;
}

function projectItems(store: WorkspaceStore, workspaceId: string): readonly ProjectItem[] {
  return (["case", "block", "dataset"] as const).flatMap((kind) =>
    store.listCases(workspaceId, { kind, includeArchived: true }).map(({ uuid, name, activeRevisionId }) => ({ uuid, name, activeRevisionId })),
  );
}

function whatChanged(before: readonly ProjectItem[], after: readonly ProjectItem[]): string {
  const earlier = new Map(before.map((item) => [item.uuid, item]));
  const updated = after.find((item) => earlier.get(item.uuid)?.activeRevisionId !== item.activeRevisionId);
  return updated === undefined ? "Something in this project changed." : `${updated.name} has a newer version.`;
}

const UNCHOSEN_BASE = "http://environment.invalid";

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
  /** 0 selects a free loopback port (GUI-01). */
  readonly port?: number;
  readonly openManager?: (url: string) => void;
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

type CredentialSites = Readonly<Record<string, string>>;

function freshCredentialId(): string {
  return newCredentialId(() => randomUUID().replaceAll("-", ""));
}

interface ProjectValueUse extends NeededUse {
  readonly caseUuid: string;
  readonly declared: readonly CredentialReference[];
}

function fills(use: NeededUse, need: Pick<MissingBinding, "referenceId" | "site">): boolean {
  return use.referenceId === need.referenceId && sameSite(use.destination, need.site);
}

export class EditorServer {
  readonly #options: EditorServerOptions;
  readonly #token = newSessionToken();
  readonly #sockets = new Set<WebSocket>();
  #http: Server | null = null;
  #wss: WebSocketServer | null = null;
  #address: EditorAddress | null = null;
  #cancelRun: AbortController | null = null;
  #runningIn: string | null = null;
  #preparing = false;
  #batchProgress: BatchProgressEvent | null = null;
  readonly #approvedPackageRuns = new Set<string>();
  #importSession: { workspaceId: string; session: BundleSession; seen: readonly ProjectItem[] } | null = null;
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
    this.#selectedProject = options.workspaceId ?? null;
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
        JSON.stringify({ protocolVersion: PROTOCOL_VERSION }),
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
          const environment = this.#environment();
          if (!definition) throw new Error("Save the case before running it.");
          if (environment === null) {
            json(200, { required: false, revisionId: definition.revisionId, origin: "", credentialSteps: [] });
            return;
          }
          const origin = environment.baseUrl;
          const key = this.#reviewKey(definition.revisionId, environment.id);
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
        json(404, { error: "Unknown case package operation." });
      } catch (cause) {
        json(400, { error: cause instanceof Error ? cause.message : String(cause) });
      }
      return;
    }

    if (requested.pathname.startsWith("/project-bundle/")) {
      await this.#serveProjectBundle(request, requested, response);
      return;
    }

    if (requested.pathname === "/run-screenshot") {
      this.#serveRunScreenshot(request, requested, response);
      return;
    }

    if (requested.pathname === "/run-workbook") {
      await this.#serveRunWorkbook(request, requested, response);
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

  async #bundleSource(): Promise<BundleSource> {
    return {
      store: this.#store(),
      workspaceId: this.#workspaceId(),
      assets: { readAsset: (assetId) => this.#options.assets?.read(assetId) ?? null },
      secrets: await this.#boundValues(),
    };
  }

  async #serveProjectBundle(request: IncomingMessage, requested: URL, response: ServerResponse): Promise<void> {
    if (!this.#authorized(request)) {
      response.writeHead(401).end();
      return;
    }
    const json = (status: number, body: unknown): void => {
      response.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify(body));
    };
    const operation = `${request.method} ${requested.pathname.slice("/project-bundle/".length)}`;
    try {
      if (operation === "GET contents") return json(200, bundleContents(await this.#bundleSource()));
      if (operation === "GET download") {
        const { name, bytes } = await writeProjectBundle(await this.#bundleSource(), requested.searchParams.get("basis") ?? "");
        response
          .writeHead(200, { "content-type": "application/zip", "content-disposition": attachment(name), "cache-control": "no-store" })
          .end(bytes);
        return;
      }
      if (operation === "POST open") return json(200, await this.#openImport(request, requested));
      if (["POST review", "POST supply", "POST commit"].includes(operation)) {
        return json(200, await this.#continueImport(request, requested, operation));
      }
      json(404, { error: "Unknown project bundle operation." });
    } catch (cause) {
      if (cause instanceof StaleImport) return json(200, { stale: cause.message });
      json(400, { error: cause instanceof Error ? cause.message : String(cause) });
    }
  }

  async #openImport(request: IncomingMessage, requested: URL) {
    this.#importSession = null;
    const store = this.#store();
    const workspaceId = this.#workspaceId();
    const file = await readBundleFile(await readUpload(request, MAX_BUNDLE));
    const session = openBundle(store, workspaceId, { ...file, fileName: requested.searchParams.get("name") ?? "" });
    this.#importSession = { workspaceId, session, seen: projectItems(store, workspaceId) };
    return reviewBundle(store, workspaceId, session, NOTHING_ANSWERED, this.#options.assets);
  }

  async #continueImport(request: IncomingMessage, requested: URL, operation: string) {
    const store = this.#store();
    const workspaceId = this.#workspaceId();
    const pending = this.#importSession;
    if (pending === null || pending.workspaceId !== workspaceId || requested.searchParams.get("id") !== pending.session.id) {
      throw new Error("This review is no longer open. Choose the bundle again.");
    }
    if (operation === "POST supply") {
      const { graph } = await readBundleFile(await readUpload(request, MAX_BUNDLE));
      pending.session = supplyEarlier(pending.session, graph);
      return reviewBundle(store, workspaceId, pending.session, NOTHING_ANSWERED, this.#options.assets);
    }
    const { basis, ...answers } = JSON.parse((await readUpload(request, 2_000_000)).toString("utf-8")) as BundleAnswers & {
      basis: string | null;
    };
    if (basis !== null && basis !== projectBasis(store, workspaceId) && store.importReceipt(pending.session.id) === null) {
      throw new StaleImport(whatChanged(pending.seen, projectItems(store, workspaceId)));
    }
    pending.seen = projectItems(store, workspaceId);
    if (operation === "POST review") return reviewBundle(store, workspaceId, pending.session, answers, this.#options.assets);
    const receipt = importBundle(store, workspaceId, pending.session, answers, basis ?? "", this.#options.assets);
    this.#publishLibrary({});
    return receipt;
  }

  async #resultsWorkbook(wanted: URLSearchParams): Promise<{ name: string; workbook: Buffer }> {
    const secrets = await this.#boundValues();
    const batchId = wanted.get("batch");
    if (batchId !== null) {
      const batch = selectBatch(this.#store(), this.#workspaceId(), batchId);
      return { name: batchWorkbookName(batch), workbook: await writeBatchWorkbook(batch, secrets) };
    }
    const run = selectRun(this.#store(), this.#workspaceId(), wanted.get("run") ?? "");
    return { name: runWorkbookName(run), workbook: await writeRunWorkbook(run, secrets) };
  }

  async #serveRunWorkbook(request: IncomingMessage, requested: URL, response: ServerResponse): Promise<void> {
    if (!this.#authorized(request)) {
      response.writeHead(401).end();
      return;
    }
    try {
      const { name, workbook } = await this.#resultsWorkbook(requested.searchParams);
      response
        .writeHead(200, {
          "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          "content-disposition": attachment(name),
          "cache-control": "no-store",
        })
        .end(workbook);
    } catch (cause) {
      response
        .writeHead(400, { "content-type": "application/json", "cache-control": "no-store" })
        .end(JSON.stringify({ error: cause instanceof Error ? cause.message : String(cause) }));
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
    const { recorder } = this.#options;
    if (this.#sockets.size === 0 && recorder?.mode === "stopped") void recorder.cancel(null);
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

        case "unlink-credential":
        case "revoke-credential":
          try {
            if (command.body.type === "unlink-credential") this.#saved.unlink(this.#project(), command.body.valueId);
            else await this.#saved.remove(this.#project(), command.body.valueId);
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
          this.#requireRecordedHere(stored.environmentId);
          if (stored.caseUuid === null) {
            if (controller.page === null) await controller.openEnvironment(this.#requireEnvironment());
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

        case "create-environment":
          await this.#createEnvironment(command.body);
          return ok();

        case "update-environment":
          await this.#updateEnvironment(command.body.environmentId, command.body);
          return ok();

        case "select-environment":
          await this.#selectEnvironment(command.body.environmentId);
          return ok();

        case "review-environment":
          this.#store().reviewEnvironment(this.#ownEnvironment(command.body.environmentId).id);
          this.#publishProjects();
          return ok();

        case "save-site": {
          const { site, replaces, environmentIds } = command.body;
          await this.#changeSites([site, replaces], environmentIds, (store, workspaceId) =>
            store.saveSite(workspaceId, { site, replaces, environmentIds }));
          return ok();
        }

        case "remove-site": {
          const { site } = command.body;
          await this.#changeSites([site], [], (store, workspaceId) => store.removeSite(workspaceId, site));
          return ok();
        }

        case "archive-environment":
          await this.#archiveEnvironment(command.body.environmentId, command.body.archived);
          return ok();

        case "delete-environment":
          await this.#deleteEnvironment(command.body.environmentId);
          return ok();

        case "close-target":
          await this.#leaveTarget();
          return ok();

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
          const environment = this.#requireEnvironment();
          const selection = this.#resolveCollectionSelection(command.body.selection);
          const preview = this.#previewCollection(selection, environment);
          const token = newUuid();
          this.#collectionPreviews.set(socket, { token, workspaceId: this.#workspaceId(), selection: command.body.selection, preview, draftVersions: this.#collectionDraftVersions(preview) });
          const plans = preview.members.flatMap((member) => member.plans);
          const bound = new Map<RunPlan, readonly string[]>();
          let unreachable: string | null = null;
          try {
            for (const plan of plans) {
              const { values } = await this.#bindCredentials(plan.requiredCredentials, plan.credentialSites);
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
              declared.push(...this.#declaredReferences(plan));
              uses.push(...plan.requiredCredentials.filter((id) => !known.includes(id))
                .map((referenceId) => ({ referenceId, destination: plan.credentialSites[referenceId]!, where: plan.tcid })));
              if (this.#awaitsApproval(plan)) {
                unapproved.set(plan.baseUrl, (unapproved.get(plan.baseUrl) ?? new Set()).add(plan.tcid));
                blockers.push("Review the imported case's target and credential mappings before running it.");
              }
            }
            const browser = this.#browsers.resolve("run");
            if (!browser.ok) blockers.push(`${browser.reason} ${browser.remedy}`);
            const { tcid, name } = this.#store().getCase(member.caseUuid)!;
            return { caseUuid: member.caseUuid, tcid, name, groupName: member.groupName, rows: member.plans.length, hasDraft: member.hasDraft, blockers: [...new Set(blockers)] };
          });
          this.#send(socket, {
            type: "collection-preview", token, environment: { name: environment.name, baseUrl: environment.baseUrl }, caseCount: preview.caseCount, rowCount: preview.rowCount, members, problems: preview.problems,
            missing: this.#ask(socket, missingBindings(uses, declared, [])),
            approvals: [...unapproved].map(([origin, tcids]) => ({ origin, tcids: [...tcids] })),
          });
          return ok();
        }

        case "approve-collection": {
          const pending = this.#collectionPreviews.get(socket);
          if (pending === undefined || pending.token !== command.body.token || pending.workspaceId !== this.#workspaceId()) throw new Error("Review this selection again before approving it.");
          for (const plan of pending.preview.members.flatMap((member) => member.plans)) {
            if (this.#awaitsApproval(plan)) this.#approvedPackageRuns.add(this.#reviewKey(plan.revisionId, plan.environmentId));
          }
          return ok();
        }

        case "launch-collection": {
          const pending = this.#collectionPreviews.get(socket);
          if (pending === undefined || pending.token !== command.body.token || pending.workspaceId !== this.#workspaceId()) throw new Error("Review this selection again before running.");
          if (this.#cancelRun !== null) throw new Error("A run is already in progress.");
          const current = this.#previewCollection(this.#resolveCollectionSelection(pending.selection), this.#requireEnvironment());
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
                store.saveSnapshot(row.uuid, this.#withCredentials(definition, prior), { expectedActiveRevisionId: draft.baseRevisionId });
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

        case "delete-project":
          await this.#deleteProject(command.body.projectId);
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

        case "rename-block":
          this.#project().renameBlock(command.body.blockUuid, command.body.name);
          this.#publishLibrary({});
          return ok();

        case "delete-block":
          this.#requireNotRecording("deleting a block");
          this.#project().deleteBlock(command.body.blockUuid);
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
          const asked = command.body.environmentId;
          const environmentId = (asked === undefined ? this.#environment() : this.#ownEnvironment(asked))?.id ?? null;
          const runs = environmentId === null ? [] : this.#store().findRuns(this.#workspaceId(), { ...filter, environmentId });
          this.#send(socket, {
            type: "runs-found",
            environmentId,
            runs: runs.map((run) => summaryOf(this.#store(), run)),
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
            store.saveSnapshot(caseUuid, this.#withCredentials(definition, store.readActive(caseUuid)), {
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

        case "open-run":
        case "read-run": {
          const stored = this.#store().readRun(command.body.runId);
          if (stored === null || !this.#project().owns(stored.caseUuid)) throw new Error(`unknown run ${command.body.runId}`);
          this.#send(socket, {
            type: command.body.type === "open-run" ? "run-opened" : "run-details",
            summary: summaryOf(this.#store(), stored),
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
    const environment = this.#requireEnvironment();
    const project = this.#project();
    const rows = members.flatMap((member) => member.plans.map((plan) => ({ plan, problem: member.planningProblem })));
    const plans = rows.map((row) => row.plan);
    const approvals = plans.map((plan) => !this.#awaitsApproval(plan));
    const bindings: Map<string, string>[] = [];
    for (const plan of plans) {
      bindings.push((await this.#bindCredentials(plan.requiredCredentials, plan.credentialSites, project)).values);
    }
    freezeCollection(preview, this.#previewCollection(this.#resolveCollectionSelection(selection), this.#requireEnvironment()), { runSavedDrafts: true });
    if (workspaceId !== this.#workspaceId() || this.#cancelRun !== null) throw new Error("Review this selection again before running.");
    const browser = this.#browsers.snapshot();
    const controller = new AbortController();
    this.#cancelRun = controller;
    this.#runningIn = environment.id;
    this.#collectionPreviews.delete(socket);
    const uses = plans.map((plan, index) => this.#saved.use(project, (id) => plan.credentialSites[id]!, bindings[index]!));
    const projectName = this.#projectName();
    const groupNames = members.flatMap((member) => member.plans.map(() => member.groupName));
    let completed = 0;
    try {
      await runBatch({
        store: this.#store(),
        workspaceId,
        environmentId: environment.id,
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
            environmentLabel: environment.name,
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
      this.#runningIn = null;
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

    const environment = this.#requireEnvironment();
    const project = this.#project();
    const diagnostic = range.throughStepId !== undefined || range.sectionId !== undefined;
    if (!diagnostic && definition.dataset !== undefined) {
      const selection = { kind: "case", caseUuid } as const;
      const preview = this.#previewCollection(selection, environment);
      if (preview.rowCount !== 1 || preview.members.some((member) => member.planningProblem !== undefined)) {
        const members = freezeCollection(preview, preview, { runSavedDrafts: true });
        await this.#runCollection(selection, preview, members, this.#workspaceId(), socket);
        return;
      }
    }
    if (store.isImportedRevision(definition.revisionId) &&
        !this.#approvedPackageRuns.has(this.#reviewKey(definition.revisionId, environment.id))) {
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
    this.#runningIn = environment.id;
    let running: ValueUse | null = null;
    try {
      let plan;
      try {
        plan = freezePlan(definition, {
          ...destinationOf(environment),
          range,
          resolveBlock: store.blockResolver(),
          ...(rows[0] === undefined ? {} : { row: rows[0] }),
        });
      } catch (cause) {
        // AT-06: a graph that cannot be resolved is a blocked run with the dependency
        // path that explains it. No browser is asked for.
        if (!(cause instanceof ExpansionError)) throw cause;
        const record = blockedExpansion(definition, environment, cause);
        store.recordRun({ ...record, groupName: this.#groupNameOf(caseUuid) });
        this.#send(socket, {
          type: "run-finished",
          diagnostic: false,
          caseUuid,
          summary: summaryOf(this.#store(), { ...record, stale: false }),
          steps: [],
        });
        this.#publishCase(caseUuid, socket, "saved");
        this.#publishLibrary({});
        return;
      }

      // CRED-01: everything the run will fill, bound once. What is missing is
      // listed together, with where it is used, before anything opens.
      const resolved = await this.#credentialsFor(plan, project);
      if (resolved.missing.length > 0) {
        await this.#publishCredentials();
        this.#send(socket, { type: "credentials-missing", caseUuid, missing: this.#ask(socket, resolved.missing) });
        return;
      }

      running = this.#saved.use(project, (id) => plan.credentialSites[id]!, resolved.values, () => this.#releaseRun?.());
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
        summary: summaryOf(this.#store(), { ...record, stale: false }),
        steps: record.steps.map(stepMessage),
      });
      this.#publishCase(caseUuid, socket, "saved");
      this.#publishLibrary({});
    } finally {
      running?.end();
      this.#cancelRun = null;
      this.#runningIn = null;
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
    const { references, credentialSites } = this.#blockToInsert(blockUuid, bindings);
    const { unbound } = await this.#bindCredentials(references.map(({ id }) => id), credentialSites);
    return references
      .filter(({ id }) => unbound.includes(id))
      .map(({ id, ...reference }) => ({ referenceId: id, ...reference }));
  }

  #blockToInsert(blockUuid: string, chosen: Readonly<Record<string, string>>) {
    const recorder = this.#recorderOrThrow();
    const store = this.#store();
    const { baseUrl } = this.#requireEnvironment();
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

    const steps = runnable.map(({ step }) => step);
    const opening = steps[0]!;
    for (const { action, value } of steps) {
      if (action !== "goto") continue;
      const opened = resolveAddress(value ?? "", baseUrl);
      if (!opened.ok) throw new Error(opened.message);
      if (!recorder.approves(opened.url)) {
        throw new Error(`${opened.origin} is not one of this environment’s sites. Add it under Manage environments first.`);
      }
    }
    const declared = credentialsInBlocks([reference], store.blockResolver());
    const references = referencesIn(steps, baseUrl, page.url()).map((inferred) => {
      const known = declared.find(({ id }) => id === inferred.id);
      return known === undefined ? inferred : { ...known, site: resolveSite(known.site, baseUrl) };
    });

    return {
      recorder,
      page,
      block,
      binding,
      bindings,
      occurrenceId,
      runnable,
      selfStarting: opening.kind === "action" && opening.action === "goto",
      baseUrl,
      references,
      credentialSites: Object.fromEntries(references.map(({ id, site }) => [id, site])),
    };
  }

  async #insertBlock(blockUuid: string, chosen: Readonly<Record<string, string>>): Promise<void> {
    const { recorder, page, block, binding, bindings, occurrenceId, runnable, selfStarting, baseUrl, references, credentialSites } =
      this.#blockToInsert(blockUuid, chosen);

    const values = await this.#credentialsForInsertion(references, credentialSites);

    await recorder.beginInsertion(page);
    const execution: ExecutionContext = {
      page,
      baseUrl,
      credentialSites,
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
    const { definition, environment, setup, review } = this.#setupFor(body);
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
      throw new Error("The case or its environment changed after you reviewed what runs first. Choose Record again.");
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
    if (environment.id !== this.#environment()?.id) throw new Error("The environment changed. Choose Record again.");
    if (controller.page === null) {
      this.#preparing = true;
      try {
        await controller.desk?.leave();
        await controller.openEnvironment(environment);
      } finally {
        this.#preparing = false;
      }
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

    const environment = this.#requireEnvironment();
    const position: EditPosition = {
      boundary: body.boundary,
      ...(body.stepId === undefined ? {} : { stepId: body.stepId }),
      ...(body.occurrence === undefined ? {} : { occurrence: body.occurrence }),
    };
    const [row] = selectedRows(definition.dataset, store.datasetFor(definition));
    const resolved = resolveSetup(definition, {
      position,
      ...destinationOf(environment),
      resolveBlock: store.blockResolver(),
      ...(row === undefined ? {} : { row }),
    });
    const setup = { ...resolved, blockers: resolved.blockers.filter(({ kind }) => kind !== "missing-credential") };
    const review = createHash("sha256")
      .update(JSON.stringify([setup.revisionId, setup.datasetRowId, destinationOf(environment), position, setup.setup, setup.replaced]))
      .digest("hex");
    return { definition, environment, setup, review };
  }

  #setupNeeds(definition: CaseDefinition, setup: SetupPlan): readonly MissingBinding[] {
    const uses = setup.setup.flatMap(({ step, blockRevisionIds }) => {
      const block = blockRevisionIds?.[0] === undefined ? undefined : this.#store().readBlockRevision(blockRevisionIds[0])?.name;
      return credentialIdsIn(step.value).map((referenceId) => ({
        referenceId,
        destination: setup.credentialSites[referenceId]!,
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
      (id) => this.#project().credentialFor(id, setup.credentialSites[id]!) !== null || !this.#sessionProvides(id),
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
        const values = this.#saved.values(this.#project());
        return asked.flatMap((need, index) =>
          this.#isAvailable(need) ? [] : [valueRequest(String(index), need, entries, values)],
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
        credentialSites: setup.credentialSites,
        steps: setup.setup,
        signal,
        approves: (url) => recorder.approves(url),
        resolve: (referenceIds) => this.#valuesForFill(referenceIds, setup.credentialSites),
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

  async #valuesForFill(referenceIds: readonly string[], sites: CredentialSites): Promise<SetupValues | null> {
    try {
      const { values, unbound } = await this.#bindCredentials(referenceIds, sites);
      if (unbound.length > 0) return null;
      await this.#refreshMasking();
      return { values, removed: this.#holdInTarget(values, sites) };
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
    const { controller } = this.#options;
    const environment = this.#requireEnvironment();
    if (controller.page !== null && controller.snapshot().detail === undefined) {
      await controller.page.bringToFront();
      return;
    }
    await controller.openEnvironment(environment);
    const { detail } = controller.snapshot();
    if (detail !== undefined) throw new Error(detail);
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
      otherValues: (site, role) => {
        const here = new Set(this.#saved.entries(this.#project()).filter((entry) => entry.site === site).map(({ valueId }) => valueId));
        return this.#saved
          .values(this.#project())
          .filter((value) => value.stored && (role === undefined || value.role === role) && !here.has(value.valueId))
          .map(({ valueId, localName, usedIn }) => ({
            value: valueId,
            label: usedIn.length === 0 ? localName : `${localName} · used in ${usedIn.join(", ")}`,
          }));
      },
      connectValue: (valueId, { referenceId, ...use }) => {
        const project = this.#project();
        const chosen = this.#saved.values(project).find((value) => value.valueId === valueId);
        const reference = { ...use, role: use.role === "other" ? (chosen?.role ?? use.role) : use.role };
        const id = referenceId ?? this.#saved.connect(project, reference, valueId, freshCredentialId);
        if (referenceId !== undefined) this.#saved.bind(project, { id, ...reference }, valueId);
        void this.#refreshMasking().then(() => this.#publishCredentials());
        return id;
      },
      savedName: (referenceId) =>
        this.#project().listCredentials().find((binding) => binding.referenceId === referenceId)?.localName ?? null,
      vault: () => this.#saved.status(),
      unlockVault: async () => {
        const status = await this.#saved.unlock();
        await this.#publishCredentials();
        return status;
      },
      saveValue: async ({ role, site, field, localName, value, referenceId }) => {
        const id = referenceId ?? freshCredentialId();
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
          .filter((row) => row.caseUuid === null && row.environmentId === this.#environment()?.id)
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
    return this.#selectedProject;
  }

  #workspaceId(): string {
    const id = this.#openProjectId();
    if (id === null) throw new Error("Open a project first.");
    return id;
  }

  #environment(): EnvironmentRow | null {
    const id = this.#openProjectId();
    return id === null ? null : this.#store().selectedEnvironment(id);
  }

  #requireEnvironment(): EnvironmentRow {
    const environment = this.#environment();
    if (environment === null) throw new Error("Choose an environment for this project first.");
    if (!environment.reviewed) {
      throw new Error(`${environment.name} came from a project bundle. Check its addresses under Manage environments before using it.`);
    }
    return environment;
  }

  #ownEnvironment(environmentId: string): EnvironmentRow {
    const found = this.#store().listEnvironments(this.#workspaceId()).find(({ id }) => id === environmentId);
    if (found === undefined) throw new Error("That environment is no longer in this project.");
    return found;
  }

  #requireRecordedHere(environmentId: string): void {
    if (environmentId === this.#environment()?.id) return;
    throw new Error(`This was recorded in ${this.#ownEnvironment(environmentId).name}. Switch to that environment to continue it.`);
  }

  #requireNotRecording(before: string): void {
    const { recorder, controller } = this.#options;
    if (recorder !== undefined && recorder.mode !== "idle") {
      throw new Error(`Finish or cancel the recording before ${before}.`);
    }
    if (this.#preparing || controller.snapshot().state === "opening") {
      throw new Error(`Wait for the browser to open before ${before}.`);
    }
  }

  async #createEnvironment(fields: EnvironmentFields): Promise<void> {
    const store = this.#store();
    const workspaceId = this.#workspaceId();
    const first = store.listEnvironments(workspaceId).every(({ archived }) => archived);
    const id = store.createEnvironment(workspaceId, fields);
    if (first) await this.#selectEnvironment(id);
    else this.#publishProjects();
  }

  async #updateEnvironment(environmentId: string, fields: EnvironmentFields): Promise<void> {
    const store = this.#store();
    const before = this.#ownEnvironment(environmentId);
    const selected = environmentId === this.#environment()?.id;
    if (selected) this.#requireNotRecording(`changing ${before.name}`);
    store.updateEnvironment(environmentId, fields);
    const after = this.#ownEnvironment(environmentId);
    const moved = !isDeepStrictEqual([before.baseUrl, before.sites], [after.baseUrl, after.sites]);
    if (selected && moved) await this.#leaveTarget();
    this.#publishLibrary({});
    await this.#publishCredentials();
  }

  async #changeSites(
    named: readonly (string | null)[],
    environmentIds: readonly string[],
    change: (store: WorkspaceStore, workspaceId: string) => void,
  ): Promise<void> {
    const before = this.#environment();
    const touchesSelected = before !== null && (environmentIds.includes(before.id) || before.sites.some((site) => named.includes(site)));
    if (touchesSelected) this.#requireNotRecording(`changing the sites of ${before.name}`);
    change(this.#store(), this.#workspaceId());
    if (!isDeepStrictEqual(before?.sites, this.#environment()?.sites)) await this.#leaveTarget();
    this.#publishLibrary({});
    await this.#publishCredentials();
  }

  async #selectEnvironment(environmentId: string): Promise<void> {
    if (environmentId === this.#environment()?.id) return;
    this.#requireNotRecording("switching environment");
    this.#store().selectEnvironment(this.#workspaceId(), environmentId);
    await this.#environmentChanged();
  }

  async #archiveEnvironment(environmentId: string, archived: boolean): Promise<void> {
    const { name } = this.#ownEnvironment(environmentId);
    const selected = environmentId === this.#environment()?.id;
    if (selected && archived) this.#requireNotRecording(`archiving ${name}`);
    this.#store().archiveEnvironment(environmentId, archived);
    if (selected && archived) await this.#environmentChanged();
    else this.#publishProjects();
  }

  async #deleteEnvironment(environmentId: string): Promise<void> {
    const { name } = this.#ownEnvironment(environmentId);
    if (this.#runningIn === environmentId) {
      throw new Error(`A run in ${name} is still going. Finish or cancel it before deleting ${name}.`);
    }
    const selected = environmentId === this.#environment()?.id;
    if (selected) this.#requireNotRecording(`deleting ${name}`);
    const evidence = this.#store().deleteEnvironment(environmentId);
    if (selected) await this.#environmentChanged();
    else this.#publishProjects();
    await this.#publishCredentials();
    await Promise.all(evidence.map((path) => rm(path, { force: true }).catch(() => undefined)));
  }

  async #environmentChanged(): Promise<void> {
    this.#options.recorder?.clearCredentials();
    this.#publishProjects();
    await this.#leaveTarget();
    this.#publishLibrary({});
    for (const socket of this.#sockets) this.#publishBatches(socket);
    await this.#publishCredentials();
  }

  #requireSwitchable(): void {
    this.#requireNotRecording("switching project");
    if (this.#cancelRun !== null && this.#batchProgress === null) {
      throw new Error("Finish or cancel the run before switching project.");
    }
  }

  async #openProject(id: string, socket: WebSocket): Promise<void> {
    if (id !== this.#openProjectId()) {
      this.#options.recorder?.clearCredentials();
      await this.#leaveTarget();
    }
    this.#store().markWorkspaceOpened(id, new Date().toISOString());
    this.#selectedProject = id;
    this.#saved.endManaging(socket);
    this.#publishProjects();
    this.#publishLibrary({});
    this.#publishBlocks(socket, {});
    this.#publishRecordings();
    await this.#publishCredentials();
  }

  async #deleteProject(projectId: string): Promise<void> {
    this.#requireNotRecording("deleting a project");
    if (this.#cancelRun !== null) throw new Error("Finish or cancel the run before deleting a project.");
    const { evidence, handles } = this.#store().deleteWorkspace(projectId);
    if (projectId === this.#openProjectId()) {
      this.#selectedProject = null;
      this.#options.recorder?.clearCredentials();
      this.#options.recorder?.setMaskedValues([]);
      await this.#leaveTarget();
    }
    this.#publishProjects();
    await Promise.all(evidence.map((path) => rm(path, { force: true }).catch(() => undefined)));
    await this.#saved.eraseAll(handles);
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
    const project = this.#project();
    this.#broadcast({
      type: "credentials",
      environmentId: project.environmentId,
      authenticates: this.#saved.authenticates,
      entries: this.#saved.entries(project),
      values: this.#saved.values(project),
      vault,
    });
    this.#publishReadiness();
    this.#options.controller.desk?.valuesChanged();
  }

  async #bindCredentials(
    referenceIds: readonly string[],
    sites: CredentialSites,
    project = this.#project(),
  ): Promise<ResolvedValues> {
    try {
      return await this.#saved.resolve(
        project,
        referenceIds,
        (id) => sites[id]!,
        this.#options.recorder?.credentials,
      );
    } catch (cause) {
      await this.#publishCredentials();
      throw cause;
    }
  }

  async #fillInTarget(page: Page, referenceId: string, site: string): Promise<void> {
    const binding = this.#project().credentialFor(referenceId, site);
    if (binding === null) throw new Error("That saved value is not connected in this environment.");
    const sites = { [referenceId]: binding.site };
    const { values } = await this.#bindCredentials([referenceId], sites);
    const value = values.get(referenceId);
    if (value === undefined) throw new SecretMissing();
    await this.#refreshMasking();
    this.#holdInTarget(values, sites);
    await this.#options.recorder!.fillCredential(
      page,
      { referenceId, site: binding.site, role: binding.role },
      value,
    );
  }

  #holdInTarget(values: Map<string, string>, sites: CredentialSites): AbortSignal {
    const use = this.#saved.use(this.#project(), (id) => sites[id]!, values);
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
  async #credentialsForInsertion(
    references: readonly CredentialReference[],
    sites: CredentialSites,
  ): Promise<Map<string, string>> {
    const { values, unbound } = await this.#bindCredentials(references.map(({ id }) => id), sites);
    if (unbound.length > 0) {
      const fields = references.filter(({ id }) => unbound.includes(id)).map(({ field }) => field);
      throw new Error(`Save ${fields.join(" and ")} to your vault before running this.`);
    }
    await this.#refreshMasking();
    this.#holdInTarget(values, sites);
    return values;
  }

  async #credentialsFor(plan: RunPlan, project: ProjectView): Promise<{
    values: Map<string, string>;
    missing: readonly MissingBinding[];
  }> {
    const { values, unbound } = await this.#bindCredentials(plan.requiredCredentials, plan.credentialSites, project);
    const declared = this.#declaredReferences(plan);
    return {
      values,
      missing: missingBindings(
        unbound.map((referenceId) => ({
          referenceId,
          destination: plan.credentialSites[referenceId]!,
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
        this.#requireEnvironment().id,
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
            environmentId: row.environmentId,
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
    const environment = this.#environment();
    if (environment === null) return [];
    return this.#previewCollection({ kind: "all" }, environment).members.flatMap(({ caseUuid, plans }) =>
      plans.flatMap((plan) => {
        if (plan.requiredCredentials.length === 0) return [];
        const declared = this.#declaredReferences(plan);
        return plan.steps.flatMap(({ step, blockRevisionIds }) => {
          const block = blockRevisionIds?.[0] === undefined ? undefined : blockName(blockRevisionIds[0]);
          return credentialIdsIn(step.value).map((referenceId) => ({
            referenceId,
            destination: plan.credentialSites[referenceId]!,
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
      environmentId: this.#environment()?.id ?? null,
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
    return this.#store().isImportedRevision(plan.revisionId) && !this.#approvedPackageRuns.has(this.#reviewKey(plan.revisionId, plan.environmentId));
  }

  #resolverWith(newBlocks: readonly unknown[] = []): BlockResolver {
    return withNewBlocks(this.#store().blockResolver(), newBlocks as readonly BlockDefinition[]);
  }

  #withCredentials(definition: CaseDefinition, prior: CaseDefinition | null = null): CaseDefinition {
    const steps = definition.sections.flatMap((section) => section.steps);
    const baseUrl = this.#environment()?.baseUrl ?? UNCHOSEN_BASE;
    const known = [...(definition.credentials ?? []), ...(prior?.credentials ?? [])];
    const detached = prior === null ? [] : this.#credentialsInBlocksOf(prior);
    const saved = this.#saved
      .entries(this.#project())
      .map(({ referenceId, role, site, field }) => ({ id: referenceId, role, site: portableSite(site, baseUrl), field }));
    const filled = referencesIn(steps, baseUrl)
      .filter(({ id }) => !isLegacyAlias(id))
      .map((reference) => ({ ...reference, site: portableSite(reference.site, baseUrl) }));
    const passedToBlocks = new Set(steps.flatMap(({ bindings }) => Object.values(bindings ?? {}).flatMap(credentialIdsIn)));
    const elsewhere = saved.filter(
      ({ id, site }) => passedToBlocks.has(id) && site !== ENVIRONMENT_SITE && !filled.some((reference) => reference.id === id),
    );
    const credentials = [...filled, ...elsewhere].map((reference) => {
      const sameId = ({ id }: CredentialReference): boolean => id === reference.id;
      return known.find(sameId) ?? saved.find(sameId) ?? detached.find(sameId) ?? reference;
    });
    const unused = known.filter(({ id }, at) =>
      !credentials.some((reference) => reference.id === id) && known.findIndex((entry) => entry.id === id) === at);
    const all = [...unused, ...credentials];
    return all.length === 0 ? definition : { ...definition, credentials: all };
  }

  #credentialsInBlocksOf(definition: CaseDefinition): readonly CredentialReference[] {
    return credentialsInBlocks(definition.sections.flatMap((section) => section.steps), this.#store().blockResolver());
  }

  #declaredReferences(plan: Pick<RunPlan, "revisionId" | "steps" | "baseUrl">): readonly CredentialReference[] {
    const definition = this.#options.store?.readRevision(plan.revisionId);
    const declared = definition == null
      ? []
      : [...(definition.credentials ?? []), ...this.#credentialsInBlocksOf(definition)];
    return [
      ...declared,
      ...referencesIn(plan.steps.map(({ step }) => step), plan.baseUrl).filter(
        ({ id }) => !declared.some((reference) => reference.id === id),
      ),
    ];
  }

  /** NAV-01: an origin approval belongs to the project that reviewed it. */
  #reviewKey(revisionId: string, environmentId: string): string {
    return `${this.#workspaceId()} ${revisionId} ${environmentId}`;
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
    const store = this.#store();
    const current = this.#openProjectId();
    this.#broadcast({
      type: "projects",
      projects: store.summarizeWorkspaces().map(({ selectedEnvironmentId, ...project }) => ({
        ...project,
        environments: store.listEnvironments(project.id),
        environmentId: selectedEnvironmentId,
        current: project.id === current,
      })),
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

  #previewCollection(selection: CollectionSelection, environment: EnvironmentRow): CollectionPreview {
    const store = this.#store();
    return previewCollection(selection, {
      cases: store.collectionCases(this.#workspaceId()),
      readRevision: (id) => store.readRevision(id),
      readDataset: (definition) => store.datasetFor(definition),
      resolveBlock: store.blockResolver(),
      destination: destinationOf(environment),
      launchSettings: this.#browsers.settings,
    });
  }

  #publishBatches(socket: WebSocket): void {
    const store = this.#store();
    const environmentId = this.#environment()?.id ?? null;
    const batches = environmentId === null ? [] : store.listBatches(this.#workspaceId(), environmentId);
    this.#send(socket, { type: "batches", environmentId, batches: batches.map((batch) => batchMessage(store, batch)) });
  }

  #publishLibrary(filter: { query?: string; tag?: string; includeArchived?: boolean }): void {
    const store = this.#store();
    const project = this.#project();
    const environmentId = this.#environment()?.id ?? null;
    const rows = store.listCases(this.#workspaceId(), { includeArchived: true, ...filter });
    this.#broadcast({
      type: "library",
      environmentId,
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
        lastRun: environmentId === null ? null : this.#lastRun(row.uuid, environmentId),
        ...(this.#needsStart(row.uuid) ? { needsStart: true as const } : {}),
        ...this.#firstIssue(row.uuid),
      })),
    });
    this.#publishReadiness();
    this.#publishProjects();
  }

  #lastRun(caseUuid: string, environmentId: string): LastRunMessage | null {
    const store = this.#store();
    const rows = store.latestRunRows(caseUuid, environmentId);
    const outcome = rollUpVerdicts(rows.map((run) => run.outcome));
    const shown = rows.find((run) => run.outcome === outcome) ?? rows[0];
    if (shown === undefined) return null;
    return {
      ...summaryOf(this.#store(), shown),
      revisionNumber: store.revisionRow(caseUuid, shown.revisionId)?.number ?? null,
      runIds: rows.map((run) => run.runId),
    };
  }

  #firstIssue(caseUuid: string): { issue?: { stepId: string; message: string } } {
    const definition = this.#store().readActive(caseUuid);
    if (definition === null) return {};
    const [found] = draftErrors(definitionToDraft(definition));
    if (found === undefined) return {};
    const [stepId, errors] = found;
    return { issue: { stepId, message: errors[0]!.message } };
  }

  #needsStart(caseUuid: string): boolean {
    const store = this.#store();
    const definition = store.readActive(caseUuid);
    if (definition === null) return false;
    try {
      return lacksStartPage(freezePlan(definition, { baseUrl: UNCHOSEN_BASE, resolveBlock: store.blockResolver() }));
    } catch (cause) {
      if (cause instanceof ExpansionError) return false;
      throw cause;
    }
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
    const users = store.blockUsers(workspaceId);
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
            users: users.get(row.uuid) ?? [],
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
    const environmentId = this.#environment()?.id;
    const runs = environmentId === undefined ? [] : store.listRuns(caseUuid, environmentId);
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
      runs: runs.map((run) => summaryOf(this.#store(), run)),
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
