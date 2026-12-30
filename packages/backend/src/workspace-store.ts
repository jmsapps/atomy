import { isDeepStrictEqual } from "node:util";
import {
  newUuid,
  blockUses,
  credentialsFilledBy,
  reachedBlocks,
  stepsIn,
  withNewBlocks,
  type BlockUser,
  type CaseDraft,
  ExpansionError,
  type BlockResolver,
  expandCase,
  validateBlock,
  validateDataset,
  validateDatasetUse,
  validateDefinition,
  validateSuite,
  type BlockBinding,
  type BlockDefinition,
  type CaseDefinition,
  type DatasetDefinition,
  type GraphRoot,
  type GraphSources,
  type SuiteDefinition,
  type SuiteSources,
  type CollectionCase,
  followsLatest,
  validateRevisionBundle,
  type HistoryRecord,
  type LocalRevisions,
  type RevisionBundle,
  type VersionedDefinition,
  remapPins,
  type CredentialBinding,
  type CredentialReference,
  type CredentialRole,
  environmentKey,
  InvalidEnvironment,
  portableSite,
  readEnvironmentFields,
  readSite,
  resolveSite,
  type Environment,
  type EnvironmentFields,
  type SiteAssignment,
  usedNewBlocks,
} from "@atomy/core";
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname } from "node:path";
import { refuseUnusableStore, STORE_VERSION } from "./store-format.js";

// node:sqlite is loaded through createRequire because bundlers do not yet recognise
// it as a Node builtin and try to resolve a package called "sqlite".
interface StatementSync {
  run(...values: unknown[]): unknown;
  get(...values: unknown[]): unknown;
  all(...values: unknown[]): unknown[];
}

interface DatabaseSync {
  exec(sql: string): void;
  prepare(sql: string): StatementSync;
  close(): void;
}

interface SqliteModule {
  DatabaseSync: new (path: string) => DatabaseSync;
}

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as SqliteModule;

export interface WorkspaceSummary extends WorkspaceRow {
  readonly description: string;
  readonly openedAt: string | null;
  readonly cases: number;
  readonly blocks: number;
  readonly suites: number;
}

export interface WorkspaceRow {
  readonly id: string;
  readonly name: string;
  readonly selectedEnvironmentId: string | null;
}

export interface EnvironmentRow extends Environment {
  readonly runs: number;
}

export interface SavedValueRow {
  readonly handle: string;
  readonly localName: string;
  readonly role: CredentialRole;
  readonly field: string;
}

export interface CaseRow {
  readonly uuid: string;
  /** LIB-04: the workbook row this case was imported from, if any. */
  readonly sourceSnapshot: string | null;
  readonly tcid: string;
  readonly name: string;
  readonly suite: string | null;
  readonly tags: readonly string[];
  readonly archived: boolean;
  readonly activeRevisionId: string | null;
  readonly activeNumber: number | null;
  readonly kind: "case" | "block" | "dataset" | "suite";
}

export interface BlockImportOutcome {
  readonly uuid: string;
  readonly revisionId: string;
  readonly outcome: "reused" | "added-revision" | "created" | "copied";
}

export interface BlockOccurrenceRow {
  readonly occurrenceId: string;
  /** DATA-04: the chain of occurrences that reaches this use. */
  readonly path: string;
  /** False when the case reaches this block through another block. */
  readonly direct: boolean;
  readonly pinnedRevisionId: string;
  readonly follows: boolean;
}

function blocksInDraft(payload: string | undefined, resolve: BlockResolver): ReadonlySet<string> {
  if (payload === undefined) return new Set();
  const { sections = [], newBlocks = [] } = JSON.parse(payload) as Partial<CaseDraft>;
  return reachedBlocks(sections.flatMap((section) => section.steps), withNewBlocks(resolve, newBlocks));
}

/** BLK-04: one dependent case and the revisions of the block it pinned. */
export interface BlockUsageRow {
  readonly caseUuid: string;
  readonly tcid: string;
  readonly name: string;
  readonly caseRevisionId: string;
  readonly caseRevisionNumber: number;
  readonly occurrences: readonly BlockOccurrenceRow[];
  readonly problem: string | null;
}

export interface BlockReviewCase {
  readonly caseUuid: string;
  readonly tcid: string;
  readonly name: string;
  readonly problem: string | null;
}

export interface BlockReview {
  readonly token: string;
  readonly following: readonly BlockReviewCase[];
  readonly pinned: readonly BlockReviewCase[];
}

/** PROJ-03: one flat, ordered group of cases inside a project. */
export interface GroupRow {
  readonly id: string;
  readonly name: string;
  readonly position: number;
  readonly cases: number;
}

export interface PortableId {
  readonly portableId: string;
  readonly localId: string;
  readonly kind: "same" | "copy" | "kept";
}

export class DuplicateGroupError extends Error {
  constructor(name: string) {
    super(`${name} is already a group in this project.`);
    this.name = "DuplicateGroupError";
  }
}

export interface RevisionRow {
  readonly revisionId: string;
  readonly number: number;
  readonly note: string | null;
  readonly createdAt: string;
  readonly active: boolean;
  /**
   * PROJ-04: the revisions this snapshot was published from, in order. An empty list
   * is a new entity's root; null is ancestry this workspace has never been told.
   */
  readonly parents: readonly string[] | null;
  readonly baseRevisionId: string | null;
  readonly restoredFrom: string | null;
}

/** REC-05: a recording checkpointed at a confirmed boundary, awaiting review. */
export interface RecordingRow {
  readonly sessionId: string;
  readonly environmentId: string;
  readonly caseUuid: string | null;
  readonly payload: string;
  readonly updatedAt: string;
}

export interface DraftRow {
  readonly caseUuid: string;
  readonly payload: string;
  readonly baseRevisionId: string | null;
  readonly updatedAt: string;
}

export interface StoredRunStep {
  readonly occurrence: string;
  readonly stepId: string;
  readonly instruction: string;
  readonly status: string;
  readonly expected?: string;
  readonly observed?: string;
  readonly reason?: string;
  readonly errorCategory?: string;
  readonly screenshotRequested?: boolean;
  readonly evidencePath?: string;
  readonly durationMs: number;
  readonly blockRevisionIds?: readonly string[];
}

export interface StoredRunSummary {
  readonly groupName?: string | null;
  readonly runId: string;
  readonly caseUuid: string;
  readonly revisionId: string;
  readonly tcid: string;
  readonly caseName: string;
  readonly environmentId: string;
  readonly environmentLabel: string;
  readonly baseUrl: string;
  readonly startedAt: string;
  readonly durationMs: number;
  readonly outcome: string;
  readonly reason: string | null;
  readonly stale: boolean;
  /** REPORT-01: the dataset row this run was frozen against, if any. */
  readonly datasetRowId: string | null;
  /** REPORT-01: the rendering profile the run was pinned to. */
  readonly profile: string | null;
  /** BROWSER-01: the browser build and rendering profile the run actually used. */
  readonly browser: string | null;
  /** REPORT-01: the block revisions the frozen plan expanded. */
  readonly blockPins: readonly string[];
}

export interface StoredRun extends StoredRunSummary {
  readonly steps: readonly StoredRunStep[];
}

export interface StoredBatchRow {
  readonly state: "queued" | "active" | "completed";
  readonly groupName: string;
  readonly planned: Omit<StoredRun, "stale">;
  readonly run: StoredRun | null;
}

export interface StoredBatch {
  readonly batchId: string;
  readonly environmentId: string;
  readonly startedAt: string;
  readonly finishedAt: string | null;
  readonly status: "running" | "finished" | "cancelled" | "interrupted";
  readonly cancelledDispatch: boolean;
  readonly groupOrder: readonly string[];
  readonly rows: readonly StoredBatchRow[];
}

export interface PublishOptions {
  readonly expectedActiveRevisionId?: string | null;
  readonly note?: string;
  /** PROJ-04: retrying an acknowledged save under the same identity publishes once. */
  readonly requestId?: string;
  /** PROJ-04: explicit ancestry, such as both sides of a combined revision. */
  readonly parents?: readonly string[];
  /** PROJ-04: the snapshot a restore copied its content from. */
  readonly restoredFrom?: string;
  readonly revisionId?: string;
}

export class StaleWriteError extends Error {
  readonly expected: string | null;
  readonly actual: string | null;

  constructor(expected: string | null, actual: string | null) {
    super("The case changed since this draft was opened. The draft was kept for review.");
    this.name = "StaleWriteError";
    this.expected = expected;
    this.actual = actual;
  }
}

/** PROJ-01: a UUID from another project is not addressable from this one. */
export class ForeignToProjectError extends Error {
  constructor(
    readonly workspaceId: string,
    readonly uuid: string,
  ) {
    super("That item belongs to a different project.");
    this.name = "ForeignToProjectError";
  }
}

export class DuplicateTcidError extends Error {
  constructor(tcid: string) {
    super(`${tcid} already exists in this workspace, including archived cases.`);
    this.name = "DuplicateTcidError";
  }
}

const PRAGMAS = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
`;

const SCHEMA = `

CREATE TABLE IF NOT EXISTS workspaces (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  created_at TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  opened_at  TEXT,
  selected_environment_id TEXT
);

CREATE TABLE IF NOT EXISTS environments (
  id           TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  name         TEXT NOT NULL,
  name_key     TEXT NOT NULL,
  base_url     TEXT NOT NULL,
  sites        TEXT NOT NULL,
  archived     INTEGER NOT NULL DEFAULT 0,
  reviewed     INTEGER NOT NULL DEFAULT 1,
  created_at   TEXT NOT NULL,
  UNIQUE (workspace_id, name_key)
);

CREATE TABLE IF NOT EXISTS cases (
  uuid         TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  kind         TEXT NOT NULL DEFAULT 'case',
  tcid         TEXT NOT NULL,
  name         TEXT NOT NULL,
  suite        TEXT,
  tags         TEXT NOT NULL DEFAULT '',
  archived     INTEGER NOT NULL DEFAULT 0,
  source_snapshot TEXT,
  active_revision_id TEXT,
  created_at   TEXT NOT NULL,
  group_id     TEXT,
  position     INTEGER,
  UNIQUE (workspace_id, tcid)
);

CREATE TABLE IF NOT EXISTS groups (
  id           TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  name         TEXT NOT NULL,
  position     INTEGER NOT NULL,
  created_at   TEXT NOT NULL,
  UNIQUE (workspace_id, name)
);

CREATE TABLE IF NOT EXISTS revisions (
  revision_id TEXT PRIMARY KEY,
  case_uuid   TEXT NOT NULL REFERENCES cases(uuid),
  number      INTEGER NOT NULL,
  definition  TEXT NOT NULL,
  note        TEXT,
  created_at  TEXT NOT NULL,
  parents     TEXT,
  base_revision_id TEXT,
  restored_from    TEXT,
  request_id  TEXT,
  UNIQUE (case_uuid, number)
);

CREATE UNIQUE INDEX IF NOT EXISTS revisions_by_request ON revisions (case_uuid, request_id);

CREATE TABLE IF NOT EXISTS runs (
  run_id      TEXT PRIMARY KEY,
  case_uuid   TEXT NOT NULL REFERENCES cases(uuid),
  revision_id TEXT NOT NULL,
  tcid        TEXT NOT NULL,
  case_name   TEXT NOT NULL,
  environment_id TEXT NOT NULL,
  environment TEXT NOT NULL,
  base_url    TEXT NOT NULL,
  started_at  TEXT NOT NULL,
  duration_ms INTEGER NOT NULL,
  outcome     TEXT NOT NULL,
  reason      TEXT,
  steps       TEXT NOT NULL,
  dataset_row TEXT,
  profile     TEXT,
  browser     TEXT,
  block_pins  TEXT,
  group_name  TEXT
);

CREATE INDEX IF NOT EXISTS runs_by_case ON runs (case_uuid, environment_id, started_at);

CREATE TABLE IF NOT EXISTS batches (
  batch_id     TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  environment_id TEXT NOT NULL,
  started_at   TEXT NOT NULL,
  finished_at  TEXT,
  status       TEXT NOT NULL,
  cancelled    INTEGER NOT NULL DEFAULT 0,
  owner_pid    INTEGER NOT NULL,
  frozen       TEXT NOT NULL,
  group_order  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS batch_rows (
  batch_id   TEXT NOT NULL REFERENCES batches(batch_id),
  position   INTEGER NOT NULL,
  state      TEXT NOT NULL,
  run_id     TEXT NOT NULL,
  group_name TEXT NOT NULL,
  planned    TEXT NOT NULL,
  PRIMARY KEY (batch_id, position)
);

CREATE TABLE IF NOT EXISTS saved_values (
  handle       TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  local_name   TEXT NOT NULL,
  role         TEXT NOT NULL,
  field        TEXT NOT NULL,
  created_at   TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS credential_bindings (
  environment_id TEXT NOT NULL REFERENCES environments(id),
  reference_id   TEXT NOT NULL,
  site           TEXT NOT NULL,
  role           TEXT NOT NULL,
  field          TEXT NOT NULL,
  handle         TEXT NOT NULL REFERENCES saved_values(handle),
  PRIMARY KEY (environment_id, reference_id, site)
);

CREATE TABLE IF NOT EXISTS ancestry (
  revision_id TEXT PRIMARY KEY,
  entity_id   TEXT NOT NULL,
  parents     TEXT
);

CREATE TABLE IF NOT EXISTS import_receipts (
  operation_id TEXT PRIMARY KEY,
  receipt      TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS portable_ids (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  portable_id  TEXT NOT NULL,
  local_id     TEXT NOT NULL,
  kind         TEXT NOT NULL,
  PRIMARY KEY (workspace_id, portable_id)
);

CREATE TABLE IF NOT EXISTS imported_revisions (
  revision_id TEXT PRIMARY KEY REFERENCES revisions(revision_id)
);

CREATE TABLE IF NOT EXISTS recordings (
  session_id   TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  environment_id TEXT NOT NULL,
  case_uuid    TEXT,
  payload      TEXT NOT NULL,
  updated_at   TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS drafts (
  case_uuid        TEXT PRIMARY KEY REFERENCES cases(uuid),
  payload          TEXT NOT NULL,
  base_revision_id TEXT,
  updated_at       TEXT NOT NULL
);
`;

export interface DeletedWorkspace {
  readonly evidence: readonly string[];
  readonly handles: readonly string[];
}

interface SqlRow {
  readonly [column: string]: unknown;
}

function text(row: SqlRow, column: string): string {
  return String(row[column] ?? "");
}

function evidenceIn(steps: readonly StoredRunStep[]): readonly string[] {
  return steps.map((step) => step.evidencePath).filter((path): path is string => path !== undefined && path !== "");
}

function optional(row: SqlRow, column: string): string | null {
  const value = row[column];
  return value === null || value === undefined ? null : String(value);
}

export function expansionProblem(definition: CaseDefinition, resolve: BlockResolver): string | null {
  try {
    expandCase(definition, resolve);
    return null;
  } catch (cause) {
    if (!(cause instanceof ExpansionError)) throw cause;
    return `${cause.message} — at ${cause.path}`;
  }
}

/**
 * STORE-01..03: SQLite owns identities, immutable snapshots, separate drafts and the
 * active pointer. Every publish runs in one transaction that checks the expected
 * active revision first, so a stale save is blocked rather than silently winning.
 */
export class WorkspaceStore {
  readonly #db: DatabaseSync;
  readonly #statements = new Map<string, StatementSync>();

  constructor(file: string) {
    if (file !== ":memory:") mkdirSync(dirname(file), { recursive: true });
    if (file !== ":memory:") refuseUnusableStore(file);
    this.#db = new DatabaseSync(file);
    try {
      this.#prepareSchema();
    } catch (cause) {
      this.#db.close();
      throw cause;
    }
  }

  #prepareSchema(): void {
    this.#db.exec(PRAGMAS);
    this.#transaction(() => {
      this.#db.exec(SCHEMA);
      this.#db.exec(`PRAGMA user_version = ${STORE_VERSION}`);
    });
  }

  #prepare(sql: string): StatementSync {
    const existing = this.#statements.get(sql);
    if (existing !== undefined) return existing;
    const statement = this.#db.prepare(sql);
    this.#statements.set(sql, statement);
    return statement;
  }

  /**
   * STORE-03: one transaction, however many layers ask for one. The outermost call
   * owns the commit, so a failure anywhere inside rolls the whole thing back.
   */
  #depth = 0;

  #transaction<T>(work: () => T): T {
    if (this.#depth > 0) {
      this.#depth += 1;
      try {
        return work();
      } finally {
        this.#depth -= 1;
      }
    }

    this.#db.exec("BEGIN IMMEDIATE");
    this.#depth = 1;
    try {
      const result = work();
      this.#db.exec("COMMIT");
      return result;
    } catch (cause) {
      this.#db.exec("ROLLBACK");
      throw cause;
    } finally {
      this.#depth = 0;
    }
  }

  close(): void {
    this.#db.close();
  }

  // ------------------------------------------------------------ credentials

  saveValue(workspaceId: string, value: SavedValueRow): void {
    const name = value.localName.trim();
    if (name === "") throw new Error("A saved value needs a local name.");
    this.#prepare(
      `INSERT INTO saved_values (handle, workspace_id, local_name, role, field, created_at)
       VALUES (?, ?, ?, ?, ?, datetime('now'))
       ON CONFLICT (handle) DO UPDATE SET local_name = excluded.local_name`,
    ).run(value.handle, workspaceId, name, value.role, value.field);
  }

  listValues(workspaceId: string): readonly SavedValueRow[] {
    return this.#prepare(
      "SELECT handle, local_name, role, field FROM saved_values WHERE workspace_id = ? ORDER BY local_name, rowid",
    )
      .all(workspaceId)
      .map((raw) => {
        const row = raw as SqlRow;
        return {
          handle: text(row, "handle"),
          localName: text(row, "local_name"),
          role: text(row, "role") as CredentialRole,
          field: text(row, "field"),
        };
      });
  }

  bindCredential(environmentId: string, reference: CredentialReference, handle: string): void {
    this.#prepare(
      `INSERT INTO credential_bindings (environment_id, reference_id, site, role, field, handle)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (environment_id, reference_id, site) DO UPDATE SET
         role = excluded.role, field = excluded.field, handle = excluded.handle`,
    ).run(
      environmentId,
      reference.id,
      portableSite(reference.site, this.#requireEnvironment(environmentId).baseUrl),
      reference.role,
      reference.field,
      handle,
    );
  }

  listCredentials(environmentId: string): readonly CredentialBinding[] {
    const environment = this.readEnvironment(environmentId);
    if (environment === null) return [];
    return this.#prepare(
      `SELECT b.reference_id, b.site, b.role, b.field, b.handle, v.local_name
         FROM credential_bindings b JOIN saved_values v ON v.handle = b.handle
        WHERE b.environment_id = ? ORDER BY v.local_name, b.site, b.rowid`,
    )
      .all(environmentId)
      .map((raw) => {
        const row = raw as SqlRow;
        return {
          referenceId: text(row, "reference_id"),
          role: text(row, "role") as CredentialRole,
          site: resolveSite(text(row, "site"), environment.baseUrl),
          field: text(row, "field"),
          localName: text(row, "local_name"),
          handle: text(row, "handle"),
        };
      });
  }

  credentialFor(environmentId: string, referenceId: string, site: string): CredentialBinding | null {
    const environment = this.readEnvironment(environmentId);
    if (environment === null) return null;
    const wanted = resolveSite(site, environment.baseUrl);
    return (
      this.listCredentials(environmentId).find((entry) => entry.referenceId === referenceId && entry.site === wanted) ?? null
    );
  }

  environmentsUsing(handle: string): readonly string[] {
    return this.#prepare(
      `SELECT DISTINCT e.id FROM credential_bindings b JOIN environments e ON e.id = b.environment_id
        WHERE b.handle = ? ORDER BY e.rowid`,
    ).all(handle).map((row) => text(row as SqlRow, "id"));
  }

  sharedReference(environmentId: string, handle: string, site: string): string | null {
    const row = this.#prepare(
      `SELECT reference_id FROM credential_bindings
        WHERE handle = ? AND site = ? AND environment_id <> ?
          AND reference_id NOT IN (SELECT reference_id FROM credential_bindings WHERE environment_id = ?)
     ORDER BY rowid LIMIT 1`,
    ).get(handle, portableSite(site, this.#requireEnvironment(environmentId).baseUrl), environmentId, environmentId) as
      | SqlRow
      | undefined;
    return row === undefined ? null : text(row, "reference_id");
  }

  unlinkValue(environmentId: string, handle: string): void {
    this.#prepare("DELETE FROM credential_bindings WHERE environment_id = ? AND handle = ?").run(environmentId, handle);
  }

  renameValue(workspaceId: string, handle: string, localName: string): void {
    const name = localName.trim();
    if (name === "") throw new Error("A saved value needs a local name.");
    this.#prepare("UPDATE saved_values SET local_name = ? WHERE workspace_id = ? AND handle = ?").run(
      name,
      workspaceId,
      handle,
    );
  }

  deleteValue(workspaceId: string, handle: string): void {
    this.#transaction(() => {
      this.#prepare(
        `DELETE FROM credential_bindings WHERE handle IN
           (SELECT handle FROM saved_values WHERE workspace_id = ? AND handle = ?)`,
      ).run(workspaceId, handle);
      this.#prepare("DELETE FROM saved_values WHERE workspace_id = ? AND handle = ?").run(workspaceId, handle);
    });
  }

  listEnvironments(workspaceId: string): readonly EnvironmentRow[] {
    return this.#prepare(
      `SELECT e.*, (SELECT COUNT(*) FROM runs r WHERE r.environment_id = e.id) AS runs
         FROM environments e WHERE e.workspace_id = ? ORDER BY e.rowid`,
    ).all(workspaceId).map((row) => this.#toEnvironment(row as SqlRow));
  }

  readEnvironment(environmentId: string): EnvironmentRow | null {
    const row = this.#prepare(
      "SELECT e.*, (SELECT COUNT(*) FROM runs r WHERE r.environment_id = e.id) AS runs FROM environments e WHERE e.id = ?",
    ).get(environmentId) as SqlRow | undefined;
    return row === undefined ? null : this.#toEnvironment(row);
  }

  #toEnvironment(row: SqlRow): EnvironmentRow {
    return {
      id: text(row, "id"),
      name: text(row, "name"),
      baseUrl: text(row, "base_url"),
      sites: JSON.parse(text(row, "sites")) as readonly string[],
      archived: Number(row["archived"]) === 1,
      reviewed: Number(row["reviewed"]) === 1,
      runs: Number(row["runs"]),
    };
  }

  #requireEnvironment(environmentId: string): EnvironmentRow {
    const environment = this.readEnvironment(environmentId);
    if (environment === null) throw new Error("That environment is no longer in this project.");
    return environment;
  }

  environmentNamed(workspaceId: string, name: string): EnvironmentRow | null {
    const key = environmentKey(name);
    return this.listEnvironments(workspaceId).find((entry) => environmentKey(entry.name) === key) ?? null;
  }

  createEnvironment(
    workspaceId: string,
    input: EnvironmentFields,
    { reviewed = true }: { readonly reviewed?: boolean } = {},
  ): string {
    const fields = readEnvironmentFields(input);
    return this.#transaction(() => {
      this.#requireFreeName(workspaceId, fields.name);
      const id = newUuid();
      this.#prepare(
        `INSERT INTO environments (id, workspace_id, name, name_key, base_url, sites, reviewed, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'))`,
      ).run(
        id,
        workspaceId,
        fields.name,
        environmentKey(fields.name),
        fields.baseUrl,
        JSON.stringify(fields.sites),
        reviewed ? 1 : 0,
      );
      return id;
    });
  }

  updateEnvironment(environmentId: string, input: EnvironmentFields): void {
    const fields = readEnvironmentFields(input);
    this.#transaction(() => {
      const row = this.#prepare("SELECT workspace_id FROM environments WHERE id = ?").get(environmentId) as SqlRow | undefined;
      if (row === undefined) throw new Error("That environment is no longer in this project.");
      this.#requireFreeName(text(row, "workspace_id"), fields.name, environmentId);
      this.#prepare(
        "UPDATE environments SET name = ?, name_key = ?, base_url = ?, sites = ?, reviewed = 1 WHERE id = ?",
      ).run(fields.name, environmentKey(fields.name), fields.baseUrl, JSON.stringify(fields.sites), environmentId);
    });
  }

  #requireFreeName(workspaceId: string, name: string, except?: string): void {
    const taken = this.environmentNamed(workspaceId, name);
    if (taken === null || taken.id === except) return;
    throw new InvalidEnvironment(
      "name",
      taken.archived
        ? `${taken.name} is an archived environment in this project. Restore it or choose another name.`
        : `${taken.name} is already an environment in this project.`,
    );
  }

  saveSite(workspaceId: string, { site, replaces, environmentIds }: SiteAssignment): void {
    const saved = readSite(site);
    this.#transaction(() => {
      const environments = this.listEnvironments(workspaceId);
      if (saved !== replaces && environments.some(({ sites }) => sites.includes(saved))) {
        throw new InvalidEnvironment("sites", `${saved} is already in the list. Edit it there.`);
      }
      const chosen = environments.filter(({ id }) => environmentIds.includes(id));
      if (chosen.length === 0) throw new Error("Choose at least one environment for this site.");
      if (chosen.length !== new Set(environmentIds).size) throw new Error("That environment is no longer in this project.");
      if (chosen.every(({ baseUrl }) => baseUrl === saved)) {
        throw new InvalidEnvironment("sites", `${saved} is already the base URL there, so it needs no entry.`);
      }
      this.#dropSite(environments, replaces);
      for (const { id, baseUrl } of chosen) {
        if (baseUrl !== saved) this.#writeSites(id, [...this.#requireEnvironment(id).sites, saved]);
      }
    });
  }

  removeSite(workspaceId: string, site: string): void {
    this.#transaction(() => this.#dropSite(this.listEnvironments(workspaceId), site));
  }

  #dropSite(environments: readonly EnvironmentRow[], dropped: string | null): void {
    for (const { id, sites } of environments) {
      if (dropped !== null && sites.includes(dropped)) this.#writeSites(id, sites.filter((site) => site !== dropped));
    }
  }

  #writeSites(environmentId: string, sites: readonly string[]): void {
    this.#prepare("UPDATE environments SET sites = ? WHERE id = ?").run(JSON.stringify(sites), environmentId);
  }

  reviewEnvironment(environmentId: string): void {
    this.#prepare("UPDATE environments SET reviewed = 1 WHERE id = ?").run(environmentId);
  }

  archiveEnvironment(environmentId: string, archived: boolean): void {
    this.#transaction(() => {
      this.#requireEnvironment(environmentId);
      this.#prepare("UPDATE environments SET archived = ? WHERE id = ?").run(archived ? 1 : 0, environmentId);
      if (archived) this.#clearSelection(environmentId);
    });
  }

  #clearSelection(environmentId: string): void {
    this.#prepare("UPDATE workspaces SET selected_environment_id = NULL WHERE selected_environment_id = ?").run(environmentId);
  }

  deleteEnvironment(environmentId: string): readonly string[] {
    return this.#transaction(() => {
      const { name } = this.#requireEnvironment(environmentId);
      const holds = (sql: string): boolean => this.#prepare(sql).get(environmentId) !== undefined;
      if (holds("SELECT 1 FROM batches WHERE environment_id = ? AND status = 'running'")) {
        throw new Error(`A run in ${name} is still going. Finish or cancel it before deleting ${name}.`);
      }
      if (holds("SELECT 1 FROM recordings WHERE environment_id = ?")) {
        throw new Error(`An unfinished recording is waiting in ${name}. Save or discard it before deleting ${name}.`);
      }
      const evidence = this.#prepare("SELECT steps FROM runs WHERE environment_id = ?")
        .all(environmentId)
        .flatMap((row) => evidenceIn(JSON.parse(text(row as SqlRow, "steps")) as readonly StoredRunStep[]));
      this.#prepare("DELETE FROM batch_rows WHERE batch_id IN (SELECT batch_id FROM batches WHERE environment_id = ?)").run(environmentId);
      for (const table of ["batches", "runs", "credential_bindings"]) {
        this.#prepare(`DELETE FROM ${table} WHERE environment_id = ?`).run(environmentId);
      }
      this.#clearSelection(environmentId);
      this.#prepare("DELETE FROM environments WHERE id = ?").run(environmentId);
      return evidence;
    });
  }

  selectEnvironment(workspaceId: string, environmentId: string): void {
    const chosen = this.listEnvironments(workspaceId).find((entry) => entry.id === environmentId);
    if (chosen === undefined) throw new Error("That environment is no longer in this project.");
    if (chosen.archived) throw new Error(`${chosen.name} is archived. Restore it before selecting it.`);
    this.#prepare("UPDATE workspaces SET selected_environment_id = ? WHERE id = ?").run(environmentId, workspaceId);
  }

  selectedEnvironment(workspaceId: string): EnvironmentRow | null {
    const row = this.#prepare("SELECT selected_environment_id FROM workspaces WHERE id = ?").get(workspaceId) as SqlRow | undefined;
    const id = row === undefined ? null : optional(row, "selected_environment_id");
    return id === null ? null : this.readEnvironment(id);
  }

  // ------------------------------------------------------------- workspaces

  createWorkspace(name: string): WorkspaceRow {
    const id = newUuid();
    this.#prepare("INSERT INTO workspaces (id, name, created_at) VALUES (?, ?, datetime('now'))").run(
      id,
      name,
    );
    return { id, name, selectedEnvironmentId: null };
  }

  listWorkspaces(): readonly WorkspaceRow[] {
    return this.#prepare("SELECT id, name, selected_environment_id FROM workspaces ORDER BY created_at, rowid")
      .all()
      .map((raw) => {
        const row = raw as SqlRow;
        return {
          id: text(row, "id"),
          name: text(row, "name"),
          selectedEnvironmentId: optional(row, "selected_environment_id"),
        };
      });
  }

  renameWorkspace(id: string, name: string): void {
    this.#prepare("UPDATE workspaces SET name = ? WHERE id = ?").run(name, id);
  }

  describeWorkspace(id: string, description: string): void {
    this.#prepare("UPDATE workspaces SET description = ? WHERE id = ?").run(description, id);
  }

  deleteWorkspace(id: string): DeletedWorkspace {
    return this.#transaction(() => {
      const project = this.listWorkspaces().find((entry) => entry.id === id);
      if (project === undefined) throw new Error("That project is no longer here.");
      if (this.#prepare("SELECT 1 FROM batches WHERE workspace_id = ? AND status = 'running'").get(id) !== undefined) {
        throw new Error(`A run in ${project.name} is still going. Finish or cancel it before deleting the project.`);
      }
      const ownCases = "SELECT uuid FROM cases WHERE workspace_id = ?";
      const evidence = this.#prepare(`SELECT steps FROM runs WHERE case_uuid IN (${ownCases})`)
        .all(id)
        .flatMap((row) => evidenceIn(JSON.parse(text(row as SqlRow, "steps")) as readonly StoredRunStep[]));
      const handles = this.listValues(id).map(({ handle }) => handle);
      for (const owned of [
        "batch_rows WHERE batch_id IN (SELECT batch_id FROM batches WHERE workspace_id = ?)",
        "batches WHERE workspace_id = ?",
        `runs WHERE case_uuid IN (${ownCases})`,
        "credential_bindings WHERE environment_id IN (SELECT id FROM environments WHERE workspace_id = ?)",
        "saved_values WHERE workspace_id = ?",
        "recordings WHERE workspace_id = ?",
        "portable_ids WHERE workspace_id = ?",
        `drafts WHERE case_uuid IN (${ownCases})`,
        `imported_revisions WHERE revision_id IN (SELECT revision_id FROM revisions WHERE case_uuid IN (${ownCases}))`,
        `ancestry WHERE entity_id IN (${ownCases})`,
        `revisions WHERE case_uuid IN (${ownCases})`,
        "cases WHERE workspace_id = ?",
        "groups WHERE workspace_id = ?",
        "environments WHERE workspace_id = ?",
        "workspaces WHERE id = ?",
      ]) {
        this.#prepare(`DELETE FROM ${owned}`).run(id);
      }
      return { evidence, handles };
    });
  }

  markWorkspaceOpened(id: string, at: string): void {
    this.#prepare("UPDATE workspaces SET opened_at = ? WHERE id = ?").run(at, id);
  }

  summarizeWorkspaces(): readonly WorkspaceSummary[] {
    const count = (kind: string): string =>
      `(SELECT COUNT(*) FROM cases c WHERE c.workspace_id = w.id AND c.kind = '${kind}' AND c.archived = 0)`;
    return this.#prepare(
      `SELECT w.id, w.name, w.description, w.selected_environment_id, w.opened_at,
              ${count("case")} AS cases, ${count("block")} AS blocks, ${count("suite")} AS suites
         FROM workspaces w
     ORDER BY w.opened_at IS NULL, w.opened_at DESC, w.created_at DESC, w.rowid DESC`,
    )
      .all()
      .map((raw) => {
        const row = raw as SqlRow;
        return {
          id: text(row, "id"),
          name: text(row, "name"),
          description: text(row, "description"),
          selectedEnvironmentId: optional(row, "selected_environment_id"),
          openedAt: optional(row, "opened_at"),
          cases: Number(row["cases"]),
          blocks: Number(row["blocks"]),
          suites: Number(row["suites"]),
        };
      });
  }

  /** PROJ-01: which project owns this identity, or null when nothing does. */
  workspaceOf(uuid: string): string | null {
    const row = this.#prepare("SELECT workspace_id FROM cases WHERE uuid = ?").get(uuid) as
      | SqlRow
      | undefined;
    return row === undefined ? null : text(row, "workspace_id");
  }

  /**
   * PROJ-01: every lookup and mutation in one project, refusing an identity that
   * belongs to another. A store holding several projects is addressed through one
   * of these rather than by raw UUID.
   */
  project(
    workspaceId: string,
    environmentId: string | null = this.selectedEnvironment(workspaceId)?.id ?? null,
  ): ProjectView {
    return new ProjectView(this, workspaceId, environmentId);
  }

  // ----------------------------------------------------------------- groups

  /** PROJ-03: Ungrouped is permanent and is not a row; it is the absence of one. */
  listGroups(workspaceId: string): readonly GroupRow[] {
    return this.#prepare(
      `SELECT g.id, g.name, g.position,
              (SELECT COUNT(*) FROM cases c WHERE c.group_id = g.id AND c.archived = 0) AS cases
         FROM groups g
        WHERE g.workspace_id = ?
        ORDER BY g.position, g.name`,
    )
      .all(workspaceId)
      .map((raw) => {
        const row = raw as SqlRow;
        return {
          id: text(row, "id"),
          name: text(row, "name"),
          position: Number(row["position"]),
          cases: Number(row["cases"]),
        };
      });
  }

  ungroupedCount(workspaceId: string): number {
    const row = this.#prepare(
      "SELECT COUNT(*) AS cases FROM cases WHERE workspace_id = ? AND group_id IS NULL AND archived = 0 AND kind = 'case'",
    ).get(workspaceId) as SqlRow;
    return Number(row["cases"]);
  }

  /** RUN-01: complete project membership in group and case order, without UI filters. */
  collectionCases(workspaceId: string): readonly CollectionCase[] {
    return this.#prepare(
      `SELECT c.uuid, c.group_id, c.archived, c.active_revision_id,
              g.name AS group_name, d.case_uuid AS draft_case
         FROM cases c
    LEFT JOIN groups g ON g.id = c.group_id AND g.workspace_id = c.workspace_id
    LEFT JOIN drafts d ON d.case_uuid = c.uuid
        WHERE c.workspace_id = ? AND c.kind = 'case'
     ORDER BY CASE WHEN g.id IS NULL THEN 1 ELSE 0 END, g.position,
              c.position IS NULL, c.position, c.tcid, c.uuid`,
    ).all(workspaceId).map((raw) => {
      const row = raw as SqlRow;
      return {
        uuid: text(row, "uuid"),
        groupId: optional(row, "group_id"),
        groupName: optional(row, "group_name") ?? "Ungrouped",
        archived: Number(row["archived"]) === 1,
        hasDraft: optional(row, "draft_case") !== null,
        activeRevisionId: optional(row, "active_revision_id"),
      };
    });
  }

  createGroup(workspaceId: string, name: string): string {
    const trimmed = name.trim();
    if (trimmed === "") throw new Error("A group needs a name.");
    return this.#transaction(() => {
      const taken = this.#prepare(
        "SELECT 1 FROM groups WHERE workspace_id = ? AND name = ?",
      ).get(workspaceId, trimmed);
      if (taken !== undefined) throw new DuplicateGroupError(trimmed);

      const highest = this.#prepare(
        "SELECT COALESCE(MAX(position), 0) AS highest FROM groups WHERE workspace_id = ?",
      ).get(workspaceId) as SqlRow;
      const id = newUuid();
      this.#prepare(
        "INSERT INTO groups (id, workspace_id, name, position, created_at) VALUES (?, ?, ?, ?, datetime('now'))",
      ).run(id, workspaceId, trimmed, Number(highest["highest"]) + 1);
      return id;
    });
  }

  renameGroup(workspaceId: string, groupId: string, name: string): void {
    const trimmed = name.trim();
    if (trimmed === "") throw new Error("A group needs a name.");
    this.#transaction(() => {
      const clash = this.#prepare(
        "SELECT 1 FROM groups WHERE workspace_id = ? AND name = ? AND id <> ?",
      ).get(workspaceId, trimmed, groupId);
      if (clash !== undefined) throw new DuplicateGroupError(trimmed);
      this.#prepare("UPDATE groups SET name = ? WHERE id = ? AND workspace_id = ?").run(
        trimmed,
        groupId,
        workspaceId,
      );
    });
  }

  reorderGroups(workspaceId: string, orderedIds: readonly string[]): void {
    this.#transaction(() => {
      for (const [index, id] of orderedIds.entries()) {
        this.#prepare("UPDATE groups SET position = ? WHERE id = ? AND workspace_id = ?").run(
          index + 1,
          id,
          workspaceId,
        );
      }
    });
  }

  /**
   * PROJ-03: moving a case changes only its membership. Its revisions, pins and
   * run history stay exactly where they were.
   */
  moveCase(workspaceId: string, uuid: string, groupId: string | null): void {
    this.#transaction(() => {
      if (this.workspaceOf(uuid) !== workspaceId) {
        throw new ForeignToProjectError(workspaceId, uuid);
      }
      if (groupId !== null && !this.#groupExists(workspaceId, groupId)) {
        throw new Error("That group is not in this project.");
      }
      this.#prepare(
        "UPDATE cases SET position = CASE WHEN group_id IS ? THEN position END, group_id = ? WHERE uuid = ?",
      ).run(groupId, groupId, uuid);
    });
  }

  reorderCases(workspaceId: string, orderedUuids: readonly string[]): void {
    this.#transaction(() => {
      for (const [index, uuid] of orderedUuids.entries()) {
        this.#prepare("UPDATE cases SET position = ? WHERE uuid = ? AND workspace_id = ? AND kind = 'case'").run(
          index + 1,
          uuid,
          workspaceId,
        );
      }
    });
  }

  moveCaseToNewGroup(workspaceId: string, uuid: string, name: string): void {
    this.#transaction(() => this.moveCase(workspaceId, uuid, this.createGroup(workspaceId, name)));
  }

  #groupExists(workspaceId: string, groupId: string): boolean {
    return (
      this.#prepare("SELECT 1 FROM groups WHERE id = ? AND workspace_id = ?").get(
        groupId,
        workspaceId,
      ) !== undefined
    );
  }

  /** PROJ-03: what removing this group would move, before anything is removed. */
  groupRemovalPreview(workspaceId: string, groupId: string): { moving: number } {
    const row = this.#prepare(
      "SELECT COUNT(*) AS moving FROM cases WHERE workspace_id = ? AND group_id = ?",
    ).get(workspaceId, groupId) as SqlRow;
    return { moving: Number(row["moving"]) };
  }

  removeGroup(workspaceId: string, groupId: string, destination: string | null = null): void {
    this.#transaction(() => {
      if (!this.#groupExists(workspaceId, groupId)) return;
      if (destination !== null && !this.#groupExists(workspaceId, destination)) {
        throw new Error("That destination group is not in this project.");
      }
      if (destination === groupId) throw new Error("A group cannot be its own destination.");
      this.#prepare("UPDATE cases SET group_id = ?, position = NULL WHERE workspace_id = ? AND group_id = ?").run(
        destination,
        workspaceId,
        groupId,
      );
      this.#prepare("DELETE FROM groups WHERE id = ? AND workspace_id = ?").run(groupId, workspaceId);
    });
  }

  groupOf(uuid: string): string | null {
    const row = this.#prepare("SELECT group_id FROM cases WHERE uuid = ?").get(uuid) as
      | SqlRow
      | undefined;
    return row === undefined ? null : optional(row, "group_id");
  }

  // ------------------------------------------------------------------ cases

  /** EDIT-06: a TCID is unique per workspace, and an archived one stays reserved. */
  takenIds(workspaceId: string): readonly string[] {
    return this.#prepare("SELECT tcid FROM cases WHERE workspace_id = ?")
      .all(workspaceId)
      .map((row) => text(row as SqlRow, "tcid"));
  }

  createCase(workspaceId: string, tcid: string, name: string): string {
    return this.#create(workspaceId, tcid, name, "case");
  }

  /** BLK-01: a block is an identity with revisions, like a case, under its own kind. */
  createBlock(workspaceId: string, blockId: string, name: string): string {
    return this.#create(workspaceId, blockId, name, "block");
  }

  /** BLK-04: a named data table is an identity with revisions, like a block. */
  createDataset(workspaceId: string, datasetId: string, name: string): string {
    return this.#create(workspaceId, datasetId, name, "dataset");
  }

  /** RUN-01: a suite is an identity with revisions, so a run pins what it ran. */
  createSuite(workspaceId: string, suiteId: string, name: string): string {
    return this.#create(workspaceId, suiteId, name, "suite");
  }

  #create(
    workspaceId: string,
    tcid: string,
    name: string,
    kind: "case" | "block" | "dataset" | "suite",
    uuid: string = newUuid(),
  ): string {
    return this.#transaction(() => {
      const existing = this.#prepare(
        "SELECT uuid FROM cases WHERE workspace_id = ? AND tcid = ?",
      ).get(workspaceId, tcid);
      if (existing !== undefined) throw new DuplicateTcidError(tcid);

      this.#prepare(
        "INSERT INTO cases (uuid, workspace_id, kind, tcid, name, created_at) VALUES (?, ?, ?, ?, ?, datetime('now'))",
      ).run(uuid, workspaceId, kind, tcid, name);
      return uuid;
    });
  }

  /** Apply a reviewed standalone import as one SQLite transaction. */
  importCase(
    workspaceId: string,
    definition: CaseDefinition,
    expected: { uuid: string; revisionId: string | null } | null,
    copyTcid?: string,
  ): "added" | "replaced" | "copied" | "reused" {
    const errors = validateDefinition(definition);
    if (errors.length > 0) throw new Error(errors[0]?.reason ?? "Invalid case definition.");
    return this.#transaction(() => {
      const match = this.findByTcid(workspaceId, definition.id);
      if ((match?.uuid ?? null) !== (expected?.uuid ?? null) ||
          (match?.activeRevisionId ?? null) !== (expected?.revisionId ?? null)) {
        throw new StaleWriteError(expected?.revisionId ?? null, match?.activeRevisionId ?? null);
      }

      const previous = this.readRevision(definition.revisionId);
      if (previous !== null && !isDeepStrictEqual(previous, definition)) {
        throw new Error("The revision UUID already identifies a different definition.");
      }

      const copy = copyTcid !== undefined;
      if (copy && (copyTcid.trim() === "" || this.findByTcid(workspaceId, copyTcid) !== null)) {
        throw new DuplicateTcidError(copyTcid);
      }
      if (!copy && previous !== null && match?.uuid === definition.uuid) return "reused";
      if (!copy && match !== null && match.uuid !== definition.uuid) {
        throw new Error("This case ID belongs to another case. Import it as a copy.");
      }
      if (!copy && match === null && this.getCase(definition.uuid) !== null) {
        throw new Error("The case UUID is already in use. Import it as a copy.");
      }

      const stored: CaseDefinition = copy
        ? { ...definition, uuid: newUuid(), id: copyTcid, revisionId: newUuid() }
        : definition;
      if (match === null || copy) {
        this.#prepare(
          "INSERT INTO cases (uuid, workspace_id, tcid, name, created_at) VALUES (?, ?, ?, ?, datetime('now'))",
        ).run(stored.uuid, workspaceId, stored.id, stored.name);
      }
      const latest = this.#prepare(
        "SELECT COALESCE(MAX(number), 0) AS highest FROM revisions WHERE case_uuid = ?",
      ).get(stored.uuid) as SqlRow;
      this.#prepare(
        "INSERT INTO revisions (revision_id, case_uuid, number, definition, created_at) VALUES (?, ?, ?, ?, datetime('now'))",
      ).run(stored.revisionId, stored.uuid, Number(latest["highest"]) + 1, JSON.stringify(stored));
      this.#prepare("UPDATE cases SET active_revision_id = ?, name = ? WHERE uuid = ?")
        .run(stored.revisionId, stored.name, stored.uuid);
      this.#restoreUsedBlocks(stored);
      this.#prepare("INSERT INTO imported_revisions (revision_id) VALUES (?)").run(stored.revisionId);
      return copy ? "copied" : match === null ? "added" : "replaced";
    });
  }

  /**
   * IMP-05 / BLK-04: take one pinned block revision into this workspace without
   * moving anything that is already here. An identity that is already known gains
   * the revision but keeps its active pointer; a revision UUID that already means
   * something else is taken as a copy instead of overwriting it.
   */
  importBlockRevision(workspaceId: string, block: BlockDefinition): BlockImportOutcome {
    const errors = validateBlock(block);
    if (errors.length > 0) throw new Error(errors[0]?.reason ?? "Invalid block definition.");

    return this.#transaction(() => {
      const owner = this.getCase(block.uuid);
      const existing = this.readRevision(block.revisionId);

      if (owner !== null && owner.kind === "block" && existing !== null) {
        return isDeepStrictEqual(existing, block)
          ? { uuid: block.uuid, revisionId: block.revisionId, outcome: "reused" as const }
          : this.#copyBlock(workspaceId, block);
      }
      if (owner !== null && owner.kind === "block") {
        this.#insertRevision(block.uuid, block.revisionId, block);
        return { uuid: block.uuid, revisionId: block.revisionId, outcome: "added-revision" as const };
      }
      if (owner !== null || existing !== null) return this.#copyBlock(workspaceId, block);

      this.#prepare(
        "INSERT INTO cases (uuid, workspace_id, kind, tcid, name, created_at) VALUES (?, ?, 'block', ?, ?, datetime('now'))",
      ).run(block.uuid, workspaceId, this.#freeTcid(workspaceId, block.id), block.name);
      this.#insertRevision(block.uuid, block.revisionId, block);
      this.#prepare("UPDATE cases SET active_revision_id = ? WHERE uuid = ?").run(
        block.revisionId,
        block.uuid,
      );
      return { uuid: block.uuid, revisionId: block.revisionId, outcome: "created" as const };
    });
  }

  #copyBlock(workspaceId: string, block: BlockDefinition): BlockImportOutcome {
    const uuid = newUuid();
    const revisionId = newUuid();
    const tcid = this.#freeTcid(workspaceId, block.id);
    this.#prepare(
      "INSERT INTO cases (uuid, workspace_id, kind, tcid, name, created_at) VALUES (?, ?, 'block', ?, ?, datetime('now'))",
    ).run(uuid, workspaceId, tcid, block.name);
    this.#insertRevision(uuid, revisionId, { ...block, uuid, id: tcid, revisionId });
    this.#prepare("UPDATE cases SET active_revision_id = ? WHERE uuid = ?").run(revisionId, uuid);
    return { uuid, revisionId, outcome: "copied" };
  }

  #insertRevision(uuid: string, revisionId: string, definition: BlockDefinition): void {
    const latest = this.#prepare(
      "SELECT COALESCE(MAX(number), 0) AS highest FROM revisions WHERE case_uuid = ?",
    ).get(uuid) as SqlRow;
    this.#prepare(
      "INSERT INTO revisions (revision_id, case_uuid, number, definition, created_at) VALUES (?, ?, ?, ?, datetime('now'))",
    ).run(revisionId, uuid, Number(latest["highest"]) + 1, JSON.stringify(definition));
  }

  freeTcid(workspaceId: string, wanted: string): string {
    return this.#freeTcid(workspaceId, wanted);
  }

  importRevision(
    workspaceId: string,
    definition: VersionedDefinition,
    options: { readonly parents: readonly string[] | null; readonly activate: boolean; readonly authoredHere?: boolean },
  ): void {
    this.#transaction(() => {
      const owner = this.getCase(definition.uuid);
      if (owner !== null && (owner.kind !== definition.kind || this.workspaceOf(definition.uuid) !== workspaceId)) {
        throw new Error(`${definition.id} uses an identity that belongs to something else`);
      }
      if (owner === null) {
        this.#prepare(
          "INSERT INTO cases (uuid, workspace_id, kind, tcid, name, created_at) VALUES (?, ?, ?, ?, ?, datetime('now'))",
        ).run(definition.uuid, workspaceId, definition.kind, this.#freeTcid(workspaceId, definition.id), definition.name);
      }
      const existing = this.readRevision(definition.revisionId);
      if (existing === null) {
        this.#insertRevision(definition.uuid, definition.revisionId, definition as BlockDefinition);
        this.#prepare("UPDATE revisions SET parents = ? WHERE revision_id = ?").run(
          options.parents === null ? null : JSON.stringify(options.parents),
          definition.revisionId,
        );
        if (options.authoredHere !== true) {
          this.#prepare("INSERT OR IGNORE INTO imported_revisions (revision_id) VALUES (?)").run(definition.revisionId);
        }
      } else if (existing.uuid !== definition.uuid) {
        throw new Error(`revision ${definition.revisionId} already means something else here`);
      }
      if (options.activate || owner === null) {
        this.#prepare("UPDATE cases SET active_revision_id = ?, name = ? WHERE uuid = ?").run(
          definition.revisionId,
          definition.name,
          definition.uuid,
        );
        this.#restoreUsedBlocks(definition);
      }
    });
  }

  importBasis(workspaceId: string): readonly unknown[] {
    const environments = this.listEnvironments(workspaceId).map(({ id, name, baseUrl, sites, archived }) => ({ id, name, baseUrl, sites, archived }));
    return [...environments, ...this.#prepare(
      `SELECT c.uuid, c.tcid, c.name, c.active_revision_id, c.group_id, c.archived, d.base_revision_id, d.payload
         FROM cases c LEFT JOIN drafts d ON d.case_uuid = c.uuid
        WHERE c.workspace_id = ? ORDER BY c.uuid`,
    ).all(workspaceId)];
  }

  portableIds(workspaceId: string): readonly PortableId[] {
    return this.#prepare("SELECT portable_id, local_id, kind FROM portable_ids WHERE workspace_id = ?")
      .all(workspaceId)
      .map((raw) => {
        const row = raw as SqlRow;
        return {
          portableId: text(row, "portable_id"),
          localId: text(row, "local_id"),
          kind: text(row, "kind") as PortableId["kind"],
        };
      });
  }

  rememberPortableIds(workspaceId: string, ids: readonly PortableId[]): void {
    this.#transaction(() => {
      for (const { portableId, localId, kind } of ids) {
        this.#prepare(
          "INSERT OR REPLACE INTO portable_ids (workspace_id, portable_id, local_id, kind) VALUES (?, ?, ?, ?)",
        ).run(workspaceId, portableId, localId, kind);
      }
    });
  }

  activeDefinitions(workspaceId: string, kind: "case" | "block" | "dataset"): readonly VersionedDefinition[] {
    return this.#prepare(
      `SELECT r.definition FROM cases c JOIN revisions r ON r.revision_id = c.active_revision_id
        WHERE c.workspace_id = ? AND c.kind = ? AND c.archived = 0 ORDER BY c.tcid`,
    ).all(workspaceId, kind).map((row) => JSON.parse(text(row as SqlRow, "definition")) as VersionedDefinition);
  }

  importReceipt(operationId: string): string | null {
    const row = this.#prepare("SELECT receipt FROM import_receipts WHERE operation_id = ?").get(operationId) as
      | SqlRow
      | undefined;
    return row === undefined ? null : text(row, "receipt");
  }

  saveImportReceipt(operationId: string, receipt: string): void {
    this.#prepare("INSERT INTO import_receipts (operation_id, receipt) VALUES (?, ?)").run(operationId, receipt);
  }

  #freeTcid(workspaceId: string, wanted: string): string {
    let candidate = wanted;
    for (let suffix = 2; this.findByTcid(workspaceId, candidate) !== null; suffix += 1) {
      candidate = `${wanted}-${suffix}`;
    }
    return candidate;
  }

  isImportedRevision(revisionId: string): boolean {
    return this.#prepare("SELECT 1 FROM imported_revisions WHERE revision_id = ?").get(revisionId) !== undefined;
  }

  getCase(uuid: string): CaseRow | null {
    const row = this.#prepare(
      `SELECT c.uuid, c.kind, c.tcid, c.name, c.suite, c.tags, c.archived, c.active_revision_id,
              c.source_snapshot, r.number AS active_number
         FROM cases c
    LEFT JOIN revisions r ON r.revision_id = c.active_revision_id
        WHERE c.uuid = ?`,
    ).get(uuid) as SqlRow | undefined;
    return row === undefined ? null : this.#toCaseRow(row);
  }

  #toCaseRow(row: SqlRow): CaseRow {
    const tags = text(row, "tags");
    return {
      uuid: text(row, "uuid"),
      kind: (["block", "dataset", "suite"].includes(text(row, "kind"))
        ? text(row, "kind")
        : "case") as CaseRow["kind"],
      sourceSnapshot: optional(row, "source_snapshot"),
      tcid: text(row, "tcid"),
      name: text(row, "name"),
      suite: optional(row, "suite"),
      tags: tags === "" ? [] : tags.split(","),
      archived: Number(row["archived"]) === 1,
      activeRevisionId: optional(row, "active_revision_id"),
      activeNumber: row["active_number"] === null || row["active_number"] === undefined
        ? null
        : Number(row["active_number"]),
    };
  }

  /** LIB-01: search and filter on the listed fields. Archived cases are hidden by default. */
  listCases(
    workspaceId: string,
    options: {
      query?: string;
      tag?: string;
      suite?: string;
      includeArchived?: boolean;
      /** BLK-01: blocks and tables live in the same library, listed on their own. */
      kind?: "case" | "block" | "dataset" | "suite";
    } = {},
  ): readonly CaseRow[] {
    const clauses = ["c.workspace_id = ?", `c.kind = '${options.kind ?? "case"}'`];
    const values: unknown[] = [workspaceId];

    if (options.includeArchived !== true) clauses.push("c.archived = 0");
    if (options.query !== undefined && options.query !== "") {
      clauses.push("(LOWER(c.tcid) LIKE ? OR LOWER(c.name) LIKE ?)");
      const needle = `%${options.query.toLowerCase()}%`;
      values.push(needle, needle);
    }
    if (options.tag !== undefined && options.tag !== "") {
      clauses.push("(',' || c.tags || ',') LIKE ?");
      values.push(`%,${options.tag},%`);
    }
    if (options.suite !== undefined && options.suite !== "") {
      clauses.push("c.suite = ?");
      values.push(options.suite);
    }

    return this.#prepare(
      `SELECT c.uuid, c.kind, c.tcid, c.name, c.suite, c.tags, c.archived, c.active_revision_id,
              c.source_snapshot, r.number AS active_number
         FROM cases c
    LEFT JOIN revisions r ON r.revision_id = c.active_revision_id
        WHERE ${clauses.join(" AND ")}
     ORDER BY c.position IS NULL, c.position, c.tcid`,
    )
      .all(...(values as never[]))
      .map((row) => this.#toCaseRow(row as SqlRow));
  }

  setMetadata(uuid: string, changes: { name?: string; suite?: string; tags?: readonly string[] }): void {
    const current = this.getCase(uuid);
    if (current === null) throw new Error(`unknown case ${uuid}`);
    this.#prepare("UPDATE cases SET name = ?, suite = ?, tags = ? WHERE uuid = ?").run(
      changes.name ?? current.name,
      changes.suite ?? current.suite,
      (changes.tags ?? current.tags).join(","),
      uuid,
    );
  }

  renameCase(uuid: string, name: string): void {
    const definition = this.readActive(uuid);
    if (definition === null) {
      this.setMetadata(uuid, { name });
      return;
    }
    if (this.readDraft(uuid) !== null) {
      throw new Error("This case has unsaved edits. Open it, then rename it with those edits or discard them.");
    }
    this.saveSnapshot(
      uuid,
      { ...definition, name, revisionId: newUuid() },
      { expectedActiveRevisionId: definition.revisionId, note: `Renamed from ${definition.name}` },
    );
  }

  renameBlock(uuid: string, name: string): void {
    this.#transaction(() => {
      const { workspaceId, block } = this.#presentBlock(uuid);
      const wanted = name.trim();
      if (wanted === "") throw new Error("Give the block a name.");
      const taken = this.listCases(workspaceId, { kind: "block" }).some(
        (row) => row.uuid !== uuid && row.name.toLowerCase() === wanted.toLowerCase(),
      );
      if (taken) throw new Error("A block already has that name.");
      if (wanted === block.name) return;
      this.saveBlock(
        uuid,
        { ...block, name: wanted },
        { expectedActiveRevisionId: block.revisionId, note: `Renamed from ${block.name}` },
      );
    });
  }

  deleteBlock(uuid: string): void {
    this.#transaction(() => {
      const { workspaceId, block } = this.#presentBlock(uuid);
      const users = this.blockUsers(workspaceId).get(uuid) ?? [];
      if (users.length > 0) {
        const names = users.map((user) => `“${user.name}”`).join(", ");
        throw new Error(`“${block.name}” is still used by ${names}. Remove it there first.`);
      }
      this.setArchived(uuid, true);
    });
  }

  #presentBlock(uuid: string): { readonly workspaceId: string; readonly block: BlockDefinition } {
    const row = this.getCase(uuid);
    const workspaceId = this.workspaceOf(uuid);
    const block = this.readActiveBlock(uuid);
    if (row === null || row.archived || workspaceId === null || block === null) {
      throw new Error("That block is no longer here.");
    }
    return { workspaceId, block };
  }

  #restoreUsedBlocks(definition: VersionedDefinition | SuiteDefinition): void {
    if (definition.kind === "suite") return;
    for (const uuid of reachedBlocks(stepsIn(definition), this.blockResolver())) {
      this.#prepare("UPDATE cases SET archived = 0 WHERE uuid = ? AND kind = 'block'").run(uuid);
    }
  }

  setSourceSnapshot(uuid: string, snapshot: string | null): void {
    this.#prepare("UPDATE cases SET source_snapshot = ? WHERE uuid = ?").run(snapshot, uuid);
  }

  findByTcid(workspaceId: string, tcid: string): CaseRow | null {
    const row = this.#prepare(
      `SELECT c.uuid, c.tcid, c.name, c.suite, c.tags, c.archived, c.active_revision_id,
              c.source_snapshot, r.number AS active_number
         FROM cases c
    LEFT JOIN revisions r ON r.revision_id = c.active_revision_id
        WHERE c.workspace_id = ? AND c.tcid = ?`,
    ).get(workspaceId, tcid) as SqlRow | undefined;
    return row === undefined ? null : this.#toCaseRow(row);
  }

  setArchived(uuid: string, archived: boolean): void {
    this.#prepare("UPDATE cases SET archived = ? WHERE uuid = ?").run(archived ? 1 : 0, uuid);
  }

  /**
   * Removes a case with its revisions, draft, runs and place in suites and batches.
   * A suite left with no cases goes too. Returns the evidence files its runs owned.
   */
  deleteCase(uuid: string): readonly string[] {
    return this.#transaction(() => {
      const workspaceId = this.workspaceOf(uuid);
      if (workspaceId === null || this.getCase(uuid)?.kind !== "case") throw new Error("That case is no longer here.");

      for (const { uuid: suiteUuid } of this.listCases(workspaceId, { kind: "suite", includeArchived: true })) {
        const suite = this.readActiveSuite(suiteUuid);
        if (suite === null) continue;
        const entries = suite.entries.filter((entry) => entry.caseUuid !== uuid);
        if (entries.length === suite.entries.length) continue;
        if (entries.length === 0) this.#deleteEntity(suiteUuid);
        else this.saveSuite(suiteUuid, { ...suite, entries }, { expectedActiveRevisionId: suite.revisionId });
      }

      const evidence = this.listRuns(uuid).flatMap((run) => this.deleteRun(run.runId));
      this.#prepare("DELETE FROM batch_rows WHERE json_extract(planned, '$.caseUuid') = ?").run(uuid);
      this.#prepare(
        "DELETE FROM batches WHERE workspace_id = ? AND batch_id NOT IN (SELECT batch_id FROM batch_rows)",
      ).run(workspaceId);
      this.#prepare("DELETE FROM recordings WHERE case_uuid = ?").run(uuid);
      this.#deleteEntity(uuid);
      return evidence;
    });
  }

  #deleteEntity(uuid: string): void {
    this.discardDraft(uuid);
    this.#prepare(
      "DELETE FROM imported_revisions WHERE revision_id IN (SELECT revision_id FROM revisions WHERE case_uuid = ?)",
    ).run(uuid);
    this.#prepare("DELETE FROM revisions WHERE case_uuid = ?").run(uuid);
    this.#prepare("DELETE FROM cases WHERE uuid = ?").run(uuid);
  }

  // -------------------------------------------------------------- snapshots

  /**
   * EDIT-05/EDIT-06: publish a validated snapshot as the next active revision.
   * `expectedActiveRevisionId` is compared inside the transaction; a mismatch blocks
   * the write and leaves the draft untouched for review (ST-4.7).
   */
  saveSnapshot(
    caseUuid: string,
    definition: CaseDefinition,
    options: PublishOptions = {},
  ): RevisionRow {
    const errors = [
      ...validateDefinition(definition),
      // DATA-03: a case cannot be saved asking for data it does not have.
      ...validateDatasetUse(definition, this.datasetFor(definition)),
    ];
    if (errors.length > 0) {
      throw new Error(`the definition is not valid: ${errors[0]?.reason ?? "unknown"}`);
    }
    return this.#publish(caseUuid, definition, options);
  }

  /** BLK-04: editing a shared block publishes a new revision; no case moves with it. */
  saveBlock(
    blockUuid: string,
    block: BlockDefinition,
    options: PublishOptions = {},
  ): RevisionRow {
    const published = this.#withCredentialSites(blockUuid, block);
    const errors = validateBlock(published);
    if (errors.length > 0) {
      throw new Error(`the block is not valid: ${errors[0]?.reason ?? "unknown"}`);
    }
    return this.#publish(blockUuid, published, options);
  }

  #withCredentialSites(blockUuid: string, block: BlockDefinition): BlockDefinition {
    const { credentials: declared = [], ...rest } = block;
    const credentials = credentialsFilledBy(block.steps).flatMap(
      (id) => declared.find((reference) => reference.id === id) ?? this.#savedReference(blockUuid, id) ?? [],
    );
    return credentials.length === 0 ? rest : { ...rest, credentials };
  }

  #savedReference(blockUuid: string, id: string): CredentialReference | null {
    const row = this.#prepare(
      `SELECT b.site, b.role, b.field FROM credential_bindings b
         JOIN environments e ON e.id = b.environment_id
        WHERE b.reference_id = ? AND e.workspace_id = (SELECT workspace_id FROM cases WHERE uuid = ?)
     ORDER BY b.rowid LIMIT 1`,
    ).get(id, blockUuid) as SqlRow | undefined;
    return row === undefined
      ? null
      : { id, role: text(row, "role") as CredentialRole, site: text(row, "site"), field: text(row, "field") };
  }

  publishNewBlocks(
    workspaceId: string,
    definition: CaseDefinition,
    blocks: readonly BlockDefinition[],
  ): void {
    this.#transaction(() => {
      const steps = definition.sections.flatMap((section) => section.steps);
      const credentials = [...(definition.credentials ?? []), ...(this.readActive(definition.uuid)?.credentials ?? [])];
      for (const block of usedNewBlocks(steps, blocks)) {
        if (this.getCase(block.uuid) !== null) continue;
        const id = this.#freeTcid(workspaceId, block.id);
        this.#create(workspaceId, id, block.name, "block", block.uuid);
        this.saveBlock(block.uuid, { credentials, ...block, id }, { revisionId: block.revisionId });
      }
    });
  }

  /** BLK-04: editing a table publishes a new revision; no frozen run moves with it. */
  saveDataset(
    datasetUuid: string,
    dataset: DatasetDefinition,
    options: PublishOptions = {},
  ): RevisionRow {
    const errors = validateDataset(dataset);
    if (errors.length > 0) {
      throw new Error(`the dataset is not valid: ${errors[0]?.reason ?? "unknown"}`);
    }
    return this.#publish(datasetUuid, dataset, options);
  }

  saveSuite(
    suiteUuid: string,
    suite: SuiteDefinition,
    options: PublishOptions = {},
  ): RevisionRow {
    const errors = validateSuite(suite);
    if (errors.length > 0) {
      throw new Error(`the suite is not valid: ${errors[0]?.reason ?? "unknown"}`);
    }
    return this.#publish(suiteUuid, suite, options);
  }

  readSuiteRevision(revisionId: string): SuiteDefinition | null {
    const row = this.#prepare("SELECT definition FROM revisions WHERE revision_id = ?").get(
      revisionId,
    ) as SqlRow | undefined;
    if (row === undefined) return null;
    const parsed = JSON.parse(text(row, "definition")) as SuiteDefinition;
    return parsed.kind === "suite" ? parsed : null;
  }

  readActiveSuite(suiteUuid: string): SuiteDefinition | null {
    const active = this.getCase(suiteUuid)?.activeRevisionId;
    return active === null || active === undefined ? null : this.readSuiteRevision(active);
  }

  /** PROJ-06: membership follows identities unless an existing entry explicitly pins a revision. */
  saveSelectionSuite(workspaceId: string, input: {
    readonly suiteUuid?: string;
    readonly name: string;
    readonly caseUuids: readonly string[];
    readonly expectedRevisionId?: string | null;
  }): SuiteDefinition {
    return this.#transaction(() => {
      const name = input.name.trim();
      if (name === "") throw new Error("A suite needs a name.");
      const ids = [...new Set(input.caseUuids)];
      if (ids.length === 0) throw new Error("A suite needs at least one case.");
      const available = new Map(this.listCases(workspaceId).map((item) => [item.uuid, item]));
      for (const id of ids) {
        const row = available.get(id);
        if (row === undefined || row.activeRevisionId === null) {
          throw new Error(`Save or remove ${id} before adding it to a suite.`);
        }
      }
      let suiteUuid = input.suiteUuid;
      let prior: SuiteDefinition | null = null;
      if (suiteUuid !== undefined) {
        const row = this.listCases(workspaceId, { kind: "suite" }).find((item) => item.uuid === suiteUuid);
        if (row === undefined) throw new Error("That suite is not in this project.");
        if (input.expectedRevisionId === undefined || row.activeRevisionId !== input.expectedRevisionId) {
          throw new StaleWriteError(input.expectedRevisionId ?? null, row.activeRevisionId);
        }
        prior = this.readActiveSuite(suiteUuid);
        if (prior === null) throw new Error("The saved suite is unavailable.");
      } else {
        suiteUuid = this.createSuite(workspaceId, `SUITE-${newUuid()}`, name);
      }
      const entries = ids.flatMap((id) => {
        const existing = prior?.entries.filter((entry) => entry.caseUuid === id) ?? [];
        if (existing.length > 0) return existing;
        const row = available.get(id)!;
        return [{ caseUuid: id, revisionId: row.activeRevisionId!, id: row.tcid, follow: true }];
      });
      const suite: SuiteDefinition = {
        schemaVersion: 2, kind: "suite", uuid: suiteUuid,
        id: prior?.id ?? this.getCase(suiteUuid)!.tcid, name,
        revisionId: prior?.revisionId ?? newUuid(), entries,
        ...(prior?.description === undefined ? {} : { description: prior.description }),
        ...(prior?.parallel === undefined ? {} : { parallel: prior.parallel }),
      };
      const revision = this.saveSuite(suiteUuid, suite, { expectedActiveRevisionId: prior?.revisionId ?? null });
      return this.readSuiteRevision(revision.revisionId)!;
    });
  }

  /** STORE-03: run a caller's work as one transaction, rolled back on any failure. */
  transaction<T>(work: () => T): T {
    return this.#transaction(work);
  }

  /**
   * IMP-03: take one revision of any kind into this workspace. An identity already
   * here keeps its active revision unless this is its first; a copy lands under a
   * free identifier so nothing already here is overwritten.
   */
  importEntityRevision(
    workspaceId: string,
    kind: "case" | "dataset" | "suite",
    definition: CaseDefinition | DatasetDefinition | SuiteDefinition,
    asCopy: boolean,
  ): { uuid: string; id: string; revisionId: string; outcome: string } {
    const existing = this.readRevision(definition.revisionId);
    const owner = this.getCase(definition.uuid);

    if (!asCopy && owner !== null && this.workspaceOf(owner.uuid) !== workspaceId) {
      throw new ForeignToProjectError(workspaceId, owner.uuid);
    }

    if (!asCopy && existing !== null && owner?.kind === kind) {
      if (isDeepStrictEqual(existing, definition)) {
        return { uuid: definition.uuid, id: definition.id, revisionId: definition.revisionId, outcome: "reused" };
      }
      throw new Error(`revision ${definition.revisionId} already means something else here`);
    }

    const copy = asCopy || existing !== null || (owner !== null && owner.kind !== kind);
    const uuid = copy ? newUuid() : definition.uuid;
    const revisionId = copy ? newUuid() : definition.revisionId;
    const tcid = copy || owner === null ? this.#freeTcid(workspaceId, definition.id) : owner.tcid;
    const stored = { ...definition, uuid, id: tcid, revisionId } as typeof definition;

    if (copy || owner === null) {
      this.#prepare(
        "INSERT INTO cases (uuid, workspace_id, kind, tcid, name, created_at) VALUES (?, ?, ?, ?, ?, datetime('now'))",
      ).run(uuid, workspaceId, kind, tcid, definition.name);
    }
    this.#insertRevision(uuid, revisionId, stored as never);
    this.#prepare("UPDATE cases SET active_revision_id = ?, name = ? WHERE uuid = ?").run(
      revisionId,
      definition.name,
      uuid,
    );
    this.#restoreUsedBlocks(stored);
    this.#prepare("INSERT OR IGNORE INTO imported_revisions (revision_id) VALUES (?)").run(revisionId);

    return { uuid, id: tcid, revisionId, outcome: copy ? "copied" : owner === null ? "added" : "replaced" };
  }

  /** PKG-02: the snapshot a package export walks its dependency graph through. */
  graphSources(): GraphSources {
    return {
      readCase: (revisionId) => {
        const parsed = this.readRevision(revisionId);
        return parsed !== null && parsed.kind === "case" ? parsed : null;
      },
      readBlock: (revisionId) => this.readBlockRevision(revisionId),
      readDataset: (revisionId) => this.readDatasetRevision(revisionId),
      readSuite: (revisionId) => this.readSuiteRevision(revisionId),
      resolveBlock: this.blockResolver(),
    };
  }

  /** PKG-01: the active revisions of everything unarchived, as export roots. */
  libraryRoots(workspaceId: string): readonly GraphRoot[] {
    return (["case", "block"] as const).flatMap((kind) =>
      this.listCases(workspaceId, { kind })
        .filter((row) => row.activeRevisionId !== null)
        .sort((left, right) => left.tcid.localeCompare(right.tcid))
        .map((row) => ({ kind, revisionId: row.activeRevisionId! })),
    );
  }

  /** RUN-02: the one snapshot every member of a suite run is read from. */
  suiteSources(workspaceId?: string): SuiteSources {
    const projectCases = workspaceId === undefined
      ? null
      : new Set(this.listCases(workspaceId).map((row) => row.uuid));
    return {
      readRevision: (revisionId) => {
        const definition = this.readRevision(revisionId);
        if (definition === null) return null;
        const row = this.getCase(definition.uuid);
        return row === null || row.archived || row.kind !== "case" ||
          (projectCases !== null && !projectCases.has(definition.uuid)) ? null : definition;
      },
      readActive: (caseUuid) => {
        const row = this.getCase(caseUuid);
        return row === null || row.archived || row.kind !== "case" ||
          (projectCases !== null && !projectCases.has(caseUuid)) ? null : this.readActive(caseUuid);
      },
      resolveBlock: this.blockResolver(),
      readDataset: (definition) => this.datasetFor(definition),
    };
  }

  readDatasetRevision(revisionId: string): DatasetDefinition | null {
    const row = this.#prepare("SELECT definition FROM revisions WHERE revision_id = ?").get(
      revisionId,
    ) as SqlRow | undefined;
    if (row === undefined) return null;
    const parsed = JSON.parse(text(row, "definition")) as DatasetDefinition;
    return parsed.kind === "dataset" ? parsed : null;
  }

  readActiveDataset(datasetUuid: string): DatasetDefinition | null {
    const active = this.getCase(datasetUuid)?.activeRevisionId;
    return active === null || active === undefined ? null : this.readDatasetRevision(active);
  }

  /** RUN-01: a case runs the table revision it pinned, not whatever is active now. */
  datasetFor(definition: CaseDefinition): DatasetDefinition | null {
    const binding = definition.dataset;
    if (binding === undefined) return null;
    const pinned = this.readDatasetRevision(binding.revisionId);
    return pinned !== null && pinned.uuid === binding.uuid ? pinned : null;
  }

  #publish(
    caseUuid: string,
    definition: CaseDefinition | BlockDefinition | DatasetDefinition | SuiteDefinition,
    options: PublishOptions,
  ): RevisionRow {
    return this.#transaction(() => {
      const current = this.#prepare("SELECT active_revision_id FROM cases WHERE uuid = ?").get(
        caseUuid,
      ) as SqlRow | undefined;
      if (current === undefined) throw new Error(`unknown case ${caseUuid}`);

      // PROJ-04: retrying a save the caller already acknowledged returns that same
      // revision. It is checked before the base, because the first attempt moved it.
      if (options.requestId !== undefined) {
        const already = this.#revisionByRequest(caseUuid, options.requestId);
        if (already !== null) return already;
      }

      const actual = optional(current, "active_revision_id");
      if (options.expectedActiveRevisionId !== undefined && options.expectedActiveRevisionId !== actual) {
        throw new StaleWriteError(options.expectedActiveRevisionId, actual);
      }

      const highest = this.#prepare(
        "SELECT COALESCE(MAX(number), 0) AS highest FROM revisions WHERE case_uuid = ?",
      ).get(caseUuid) as SqlRow;
      const number = Number(highest["highest"]) + 1;

      // Each saved snapshot gets a fresh revision UUID (DATA-02).
      const revisionId = options.revisionId ?? newUuid();
      const stored = { ...definition, revisionId };

      // PROJ-04: a first save has no parents at all; every later one names the
      // revision it was published from. Local numbering never stands in for this.
      const parents = options.parents ?? (actual === null ? [] : [actual]);

      this.#prepare(
        `INSERT INTO revisions
           (revision_id, case_uuid, number, definition, note, created_at,
            parents, base_revision_id, restored_from, request_id)
         VALUES (?, ?, ?, ?, ?, datetime('now'), ?, ?, ?, ?)`,
      ).run(
        revisionId,
        caseUuid,
        number,
        JSON.stringify(stored),
        options.note ?? null,
        JSON.stringify(parents),
        actual,
        options.restoredFrom ?? null,
        options.requestId ?? null,
      );

      this.#prepare("UPDATE cases SET active_revision_id = ?, name = ? WHERE uuid = ?").run(
        revisionId,
        definition.name,
        caseUuid,
      );

      this.#restoreUsedBlocks(stored);

      // Publishing clears the draft that produced it.
      this.#prepare("DELETE FROM drafts WHERE case_uuid = ?").run(caseUuid);

      return {
        revisionId,
        number,
        note: options.note ?? null,
        createdAt: new Date().toISOString(),
        active: true,
        parents,
        baseRevisionId: actual,
        restoredFrom: options.restoredFrom ?? null,
      };
    });
  }

  #revisionByRequest(caseUuid: string, requestId: string): RevisionRow | null {
    const row = this.#prepare(
      `SELECT r.revision_id, r.number, r.note, r.created_at, r.parents,
              r.base_revision_id, r.restored_from, c.active_revision_id
         FROM revisions r
         JOIN cases c ON c.uuid = r.case_uuid
        WHERE r.case_uuid = ? AND r.request_id = ?`,
    ).get(caseUuid, requestId) as SqlRow | undefined;
    return row === undefined ? null : this.#toRevisionRow(row, optional(row, "active_revision_id"));
  }

  #toRevisionRow(row: SqlRow, activeRevisionId: string | null): RevisionRow {
    const parents = optional(row, "parents");
    return {
      revisionId: text(row, "revision_id"),
      number: Number(row["number"]),
      note: optional(row, "note"),
      createdAt: text(row, "created_at"),
      active: text(row, "revision_id") === activeRevisionId,
      parents: parents === null ? null : (JSON.parse(parents) as readonly string[]),
      baseRevisionId: optional(row, "base_revision_id"),
      restoredFrom: optional(row, "restored_from"),
    };
  }

  history(caseUuid: string): readonly RevisionRow[] {
    const active = this.getCase(caseUuid)?.activeRevisionId ?? null;
    return this.#prepare(
      `SELECT revision_id, number, note, created_at, parents, base_revision_id, restored_from
         FROM revisions WHERE case_uuid = ? ORDER BY number`,
    )
      .all(caseUuid)
      .map((raw) => this.#toRevisionRow(raw as SqlRow, active));
  }

  /** PROJ-04: one snapshot's recorded ancestry, without reading its whole history. */
  revisionRow(caseUuid: string, revisionId: string): RevisionRow | null {
    return this.history(caseUuid).find((row) => row.revisionId === revisionId) ?? null;
  }

  localRevisions(): LocalRevisions {
    return {
      lineage: (revisionId) => this.lineage(revisionId),
      content: (revisionId) => this.readRevision(revisionId) as VersionedDefinition | null,
    };
  }

  lineage(revisionId: string): HistoryRecord | null {
    const stored = this.#prepare("SELECT case_uuid, parents FROM revisions WHERE revision_id = ?").get(
      revisionId,
    ) as SqlRow | undefined;
    const recorded = this.#prepare("SELECT entity_id, parents FROM ancestry WHERE revision_id = ?").get(
      revisionId,
    ) as SqlRow | undefined;
    if (stored === undefined && recorded === undefined) return null;
    const parents =
      (stored === undefined ? null : optional(stored, "parents")) ??
      (recorded === undefined ? null : optional(recorded, "parents"));
    return {
      entityId: stored === undefined ? text(recorded!, "entity_id") : text(stored, "case_uuid"),
      revisionId,
      parentRevisionIds: parents === null ? null : (JSON.parse(parents) as readonly string[]),
    };
  }

  recordHistory(bundle: RevisionBundle): readonly HistoryRecord[] {
    return this.#transaction(() => {
      const { problems, records } = validateRevisionBundle(bundle, this.localRevisions());
      if (problems.length > 0) throw new Error(`the revision history is not valid: ${problems.join("; ")}`);
      this.recordAncestry(records);
      return records;
    });
  }

  recordAncestry(records: readonly HistoryRecord[]): void {
    this.#transaction(() => {
      for (const record of records) {
        this.#prepare(
          `INSERT INTO ancestry (revision_id, entity_id, parents) VALUES (?, ?, ?)
           ON CONFLICT (revision_id) DO UPDATE SET parents = COALESCE(ancestry.parents, excluded.parents)`,
        ).run(
          record.revisionId,
          record.entityId,
          record.parentRevisionIds === null ? null : JSON.stringify(record.parentRevisionIds),
        );
      }
    });
  }

  exportHistory(revisionIds: readonly string[]): readonly HistoryRecord[] {
    const found = new Map<string, HistoryRecord>();
    const pending = [...revisionIds];
    while (pending.length > 0) {
      const revisionId = pending.pop()!;
      if (found.has(revisionId)) continue;
      const record = this.lineage(revisionId);
      if (record === null) continue;
      const complete = (record.parentRevisionIds ?? []).every((parent) => this.lineage(parent) !== null);
      found.set(revisionId, complete ? record : { ...record, parentRevisionIds: null });
      if (complete) pending.push(...(record.parentRevisionIds ?? []));
    }
    return [...found.values()];
  }

  readRevision(revisionId: string): CaseDefinition | null {
    const row = this.#prepare("SELECT definition FROM revisions WHERE revision_id = ?").get(
      revisionId,
    ) as SqlRow | undefined;
    return row === undefined ? null : (JSON.parse(text(row, "definition")) as CaseDefinition);
  }

  readActive(caseUuid: string): CaseDefinition | null {
    const active = this.getCase(caseUuid)?.activeRevisionId;
    return active === null || active === undefined ? null : this.readRevision(active);
  }

  readBlockRevision(revisionId: string): BlockDefinition | null {
    const row = this.#prepare("SELECT definition FROM revisions WHERE revision_id = ?").get(
      revisionId,
    ) as SqlRow | undefined;
    if (row === undefined) return null;
    const parsed = JSON.parse(text(row, "definition")) as BlockDefinition;
    return parsed.kind === "block" ? parsed : null;
  }

  readActiveBlock(blockUuid: string): BlockDefinition | null {
    const active = this.getCase(blockUuid)?.activeRevisionId;
    return active === null || active === undefined ? null : this.readBlockRevision(active);
  }

  /**
   * BLK-02: a case expands the exact revision it pinned. The binding carries that
   * revision, so a later edit to the block cannot reach a case that did not ask for it.
   */
  blockResolver(): (binding: BlockBinding) => BlockDefinition | null {
    return (binding) => {
      // PROJ-05: a reference that follows latest resolves the project's active
      // revision at preparation; a pinned one keeps the revision it chose.
      if (followsLatest(binding)) {
        const active = this.readActiveBlock(binding.uuid);
        if (active !== null) return this.#withCredentialSites(binding.uuid, active);
      }
      const pinned = this.readBlockRevision(binding.revisionId);
      if (pinned === null) return null;
      return pinned.uuid === binding.uuid ? this.#withCredentialSites(binding.uuid, pinned) : null;
    };
  }

  /** EDIT-06: restoring copies a snapshot's contents into a new active revision. */
  restoreRevision(caseUuid: string, revisionId: string): RevisionRow {
    const source = this.readRevision(revisionId);
    if (source === null) throw new Error(`unknown revision ${revisionId}`);
    const current = this.getCase(caseUuid);
    return this.saveSnapshot(caseUuid, source, {
      expectedActiveRevisionId: current?.activeRevisionId ?? null,
      restoredFrom: revisionId,
      note: `Restored from revision ${revisionId}`,
    });
  }

  /** EDIT-06: a duplicate starts at v1 under a new TCID and a new case UUID. */
  duplicateCase(caseUuid: string, newTcid: string, newName?: string): string {
    const source = this.getCase(caseUuid);
    if (source === null) throw new Error(`unknown case ${caseUuid}`);
    const definition = this.readActive(caseUuid);
    if (definition === null) throw new Error("the case has no active revision to duplicate");

    const workspace = this.#prepare("SELECT workspace_id FROM cases WHERE uuid = ?").get(
      caseUuid,
    ) as SqlRow;
    const workspaceId = text(workspace, "workspace_id");

    const uuid = this.createCase(workspaceId, newTcid, newName ?? source.name);
    this.moveCase(workspaceId, uuid, this.groupOf(caseUuid));
    this.saveSnapshot(
      uuid,
      { ...definition, uuid, id: newTcid, name: newName ?? source.name },
      { expectedActiveRevisionId: null, note: `Duplicated from ${source.tcid}` },
    );
    return uuid;
  }

  /**
   * BLK-01 / BLK-04: every case whose active revision reaches this block, directly
   * or through another block, and the revision each occurrence pinned. Usage is read
   * from what would actually execute, so a nested reference counts.
   */
  blockUsage(
    workspaceId: string,
    blockUuid: string,
    candidate?: BlockDefinition,
  ): readonly BlockUsageRow[] {
    const rows = this.#prepare(
      `SELECT c.uuid, c.tcid, c.name, r.revision_id, r.number, r.definition
         FROM cases c
         JOIN revisions r ON r.revision_id = c.active_revision_id
        WHERE c.workspace_id = ? AND c.kind = 'case'
     ORDER BY c.tcid`,
    ).all(workspaceId);

    const active = this.blockResolver();
    const resolve: typeof active = (binding) =>
      candidate !== undefined && binding.uuid === candidate.uuid && followsLatest(binding)
        ? candidate
        : active(binding);
    const usage: BlockUsageRow[] = [];

    for (const raw of rows) {
      const row = raw as SqlRow;
      const definition = JSON.parse(text(row, "definition")) as CaseDefinition;
      const occurrences = blockUses(definition, blockUuid, resolve);
      if (occurrences.length === 0) continue;
      usage.push({
        caseUuid: text(row, "uuid"),
        tcid: text(row, "tcid"),
        name: text(row, "name"),
        caseRevisionId: text(row, "revision_id"),
        caseRevisionNumber: Number(row["number"]),
        occurrences,
        problem: expansionProblem(definition, resolve),
      });
    }
    return usage;
  }

  blockUsers(workspaceId: string): ReadonlyMap<string, readonly BlockUser[]> {
    const users = new Map<string, BlockUser[]>();
    const resolve = this.blockResolver();
    const drafts = new Map(this.listDrafts(workspaceId).map((draft) => [draft.caseUuid, draft.payload]));

    for (const kind of ["case", "block"] as const) {
      for (const { uuid, tcid, name, archived, activeRevisionId } of this.listCases(workspaceId, { kind, includeArchived: kind === "case" })) {
        const saved = activeRevisionId === null ? null : (this.readRevision(activeRevisionId) as VersionedDefinition | null);
        const inSaved = saved === null ? new Set<string>() : reachedBlocks(stepsIn(saved), resolve);
        const inDraft = blocksInDraft(drafts.get(uuid), resolve);
        for (const blockUuid of new Set([...inSaved, ...inDraft])) {
          const user = { uuid, id: tcid, kind, name, archived, unsaved: !inSaved.has(blockUuid) };
          users.set(blockUuid, [...(users.get(blockUuid) ?? []), user]);
        }
      }
    }
    return users;
  }

  reviewBlock(workspaceId: string, candidate: BlockDefinition): BlockReview {
    const errors = validateBlock(candidate);
    if (errors.length > 0) throw new Error(`the block is not valid: ${errors[0]?.reason ?? "unknown"}`);
    if (this.workspaceOf(candidate.uuid) !== workspaceId) throw new ForeignToProjectError(workspaceId, candidate.uuid);
    this.#presentBlock(candidate.uuid);

    const rows = this.blockUsage(workspaceId, candidate.uuid, candidate);
    const follows = (row: BlockUsageRow): boolean => row.occurrences.some((entry) => entry.follows);
    const summary = ({ caseUuid, tcid, name, problem }: BlockUsageRow): BlockReviewCase =>
      ({ caseUuid, tcid, name, problem });

    return {
      token: JSON.stringify([
        this.getCase(candidate.uuid)?.activeRevisionId,
        rows.map((row) => [row.caseUuid, row.caseRevisionId, row.occurrences]),
      ]),
      following: rows.filter(follows).map(summary),
      pinned: rows.filter((row) => !follows(row)).map(summary),
    };
  }

  publishBlock(workspaceId: string, candidate: BlockDefinition, token: string): RevisionRow {
    return this.#transaction(() => {
      if (this.reviewBlock(workspaceId, candidate).token !== token) {
        throw new Error("The affected cases changed. Review the block again before saving.");
      }
      return this.saveBlock(
        candidate.uuid,
        { ...candidate, revisionId: newUuid() },
        { expectedActiveRevisionId: candidate.revisionId },
      );
    });
  }

  createBatch(batch: {
    batchId: string;
    workspaceId: string;
    environmentId: string;
    startedAt: string;
    ownerPid: number;
    frozen: string;
    rows: readonly { groupName: string; planned: Omit<StoredRun, "stale"> }[];
  }): void {
    this.#transaction(() => {
      this.#prepare(
        `INSERT INTO batches (batch_id, workspace_id, environment_id, started_at, status, owner_pid, frozen, group_order)
         VALUES (?, ?, ?, ?, 'running', ?, ?, ?)`,
      ).run(
        batch.batchId,
        batch.workspaceId,
        batch.environmentId,
        batch.startedAt,
        batch.ownerPid,
        batch.frozen,
        JSON.stringify(this.listGroups(batch.workspaceId).map((group) => group.name)),
      );
      for (const [position, row] of batch.rows.entries()) {
        this.#prepare(
          `INSERT INTO batch_rows (batch_id, position, state, run_id, group_name, planned)
           VALUES (?, ?, 'queued', ?, ?, ?)`,
        ).run(batch.batchId, position, row.planned.runId, row.groupName, JSON.stringify(row.planned));
      }
    });
  }

  activateBatchRow(batchId: string, position: number): void {
    this.#prepare("UPDATE batch_rows SET state = 'active' WHERE batch_id = ? AND position = ?").run(
      batchId,
      position,
    );
  }

  completeBatchRow(batchId: string, position: number, record: Omit<StoredRun, "stale">): void {
    this.#transaction(() => {
      this.recordRun(record);
      this.#prepare(
        "UPDATE batch_rows SET state = 'completed' WHERE batch_id = ? AND position = ?",
      ).run(batchId, position);
    });
  }

  finishBatch(batchId: string, status: "finished" | "cancelled" | "interrupted", at: string): void {
    this.#prepare(
      "UPDATE batches SET status = ?, finished_at = ?, cancelled = ? WHERE batch_id = ?",
    ).run(status, at, status === "cancelled" ? 1 : 0, batchId);
  }

  recoverInterruptedBatches(isAlive: (batchId: string, ownerPid: number) => boolean): number {
    const running = this.#prepare(
      "SELECT batch_id, owner_pid FROM batches WHERE status = 'running'",
    ).all() as SqlRow[];
    let recovered = 0;
    for (const batch of running) {
      const batchId = text(batch, "batch_id");
      if (isAlive(batchId, Number(batch["owner_pid"]))) continue;
      const unfinished = this.#prepare(
        "SELECT position, state, planned FROM batch_rows WHERE batch_id = ? AND state != 'completed'",
      ).all(batchId) as SqlRow[];
      this.#transaction(() => {
        for (const row of unfinished) {
          const planned = JSON.parse(text(row, "planned")) as Omit<StoredRun, "stale">;
          const active = text(row, "state") === "active";
          const reason = active
            ? "The service was interrupted while this row was running. Start a new run."
            : "The service was interrupted before this row started. Start a new run.";
          this.completeBatchRow(batchId, Number(row["position"]), {
            ...planned,
            outcome: active ? "blocked" : "not-executed",
            reason,
            steps: planned.steps.map((step) => ({ ...step, reason })),
          });
        }
        this.finishBatch(batchId, "interrupted", new Date().toISOString());
      });
      recovered += 1;
    }
    return recovered;
  }

  listBatches(workspaceId: string, environmentId: string, limit = 20): readonly StoredBatch[] {
    const batches = this.#prepare(
      `SELECT batch_id, environment_id, started_at, finished_at, status, cancelled, group_order FROM batches
        WHERE workspace_id = ? AND environment_id = ? ORDER BY started_at DESC, rowid DESC LIMIT ?`,
    ).all(workspaceId, environmentId, limit) as SqlRow[];
    return batches.map((batch) => this.#toBatch(batch));
  }

  readBatch(workspaceId: string, batchId: string): StoredBatch | null {
    const batch = this.#prepare(
      `SELECT batch_id, environment_id, started_at, finished_at, status, cancelled, group_order FROM batches
        WHERE workspace_id = ? AND batch_id = ?`,
    ).get(workspaceId, batchId) as SqlRow | undefined;
    return batch === undefined ? null : this.#toBatch(batch);
  }

  #toBatch(batch: SqlRow): StoredBatch {
    const batchId = text(batch, "batch_id");
    const rows = (this.#prepare(
      "SELECT state, run_id, group_name, planned FROM batch_rows WHERE batch_id = ? ORDER BY position",
    ).all(batchId) as SqlRow[]).map((row) => ({
      state: text(row, "state") as StoredBatchRow["state"],
      groupName: text(row, "group_name"),
      planned: JSON.parse(text(row, "planned")) as Omit<StoredRun, "stale">,
      run: this.readRun(text(row, "run_id")),
    }));
    return {
      batchId,
      environmentId: text(batch, "environment_id"),
      startedAt: text(batch, "started_at"),
      finishedAt: optional(batch, "finished_at"),
      status: text(batch, "status") as StoredBatch["status"],
      cancelledDispatch: Number(batch["cancelled"]) === 1,
      groupOrder: JSON.parse(text(batch, "group_order")) as string[],
      rows,
    };
  }

  recordRun(record: Omit<StoredRun, "stale">): void {
    this.#prepare(
      `INSERT INTO runs (run_id, case_uuid, revision_id, tcid, case_name, environment_id, environment, base_url,
                         started_at, duration_ms, outcome, reason, steps, dataset_row, profile,
                         browser, block_pins, group_name)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      record.runId,
      record.caseUuid,
      record.revisionId,
      record.tcid,
      record.caseName,
      record.environmentId,
      record.environmentLabel,
      record.baseUrl,
      record.startedAt,
      record.durationMs,
      record.outcome,
      record.reason,
      JSON.stringify(record.steps),
      record.datasetRowId ?? null,
      record.profile ?? null,
      record.browser ?? null,
      JSON.stringify(record.blockPins ?? []),
      record.groupName ?? null,
    );
  }

  #currentBlockRevisions(caseUuid: string): ReadonlySet<string> | null {
    const definition = this.readActive(caseUuid);
    if (definition === null) return null;
    try {
      return new Set(
        expandCase(definition, this.blockResolver()).flatMap((entry) => entry.blockRevisionIds),
      );
    } catch (cause) {
      if (!(cause instanceof ExpansionError)) throw cause;
      return null;
    }
  }

  #ranOtherBlocks(row: SqlRow, revisions: Map<string, ReadonlySet<string> | null>): boolean {
    const ran = (JSON.parse(text(row, "steps")) as readonly StoredRunStep[]).flatMap(
      (step) => step.blockRevisionIds ?? [],
    );
    if (ran.length === 0) return false;
    const caseUuid = text(row, "case_uuid");
    if (!revisions.has(caseUuid)) revisions.set(caseUuid, this.#currentBlockRevisions(caseUuid));
    const current = revisions.get(caseUuid);
    return current === null || current === undefined || ran.some((revision) => !current.has(revision));
  }

  #toRun(
    row: SqlRow,
    activeRevisionId: string | null,
    revisions: Map<string, ReadonlySet<string> | null> = new Map(),
  ): StoredRun {
    const revisionId = text(row, "revision_id");
    return {
      runId: text(row, "run_id"),
      caseUuid: text(row, "case_uuid"),
      revisionId,
      tcid: text(row, "tcid"),
      caseName: text(row, "case_name"),
      environmentId: text(row, "environment_id"),
      environmentLabel: text(row, "environment"),
      baseUrl: text(row, "base_url"),
      startedAt: text(row, "started_at"),
      durationMs: Number(row["duration_ms"]),
      outcome: text(row, "outcome"),
      reason: optional(row, "reason"),
      // LIB-01: a result for an older revision is marked stale.
      stale:
        (activeRevisionId !== null && revisionId !== activeRevisionId) ||
        this.#ranOtherBlocks(row, revisions),
      datasetRowId: optional(row, "dataset_row"),
      browser: optional(row, "browser"),
      profile: optional(row, "profile"),
      blockPins: JSON.parse(optional(row, "block_pins") ?? "[]") as readonly string[],
      steps: JSON.parse(text(row, "steps")) as readonly StoredRunStep[],
    };
  }

  /**
   * REPORT-02: local history, filtered. Any combination of case, revision, date
   * range and outcome, newest first, across the whole workspace.
   */
  findRuns(
    workspaceId: string,
    filter: {
      environmentId?: string;
      caseUuid?: string;
      revisionId?: string;
      outcome?: string;
      from?: string;
      to?: string;
      datasetRowId?: string;
    } = {},
  ): readonly StoredRun[] {
    const clauses = ["c.workspace_id = ?"];
    const values: unknown[] = [workspaceId];

    if (filter.environmentId !== undefined) {
      clauses.push("r.environment_id = ?");
      values.push(filter.environmentId);
    }
    if (filter.caseUuid !== undefined) {
      clauses.push("r.case_uuid = ?");
      values.push(filter.caseUuid);
    }
    if (filter.revisionId !== undefined) {
      clauses.push("r.revision_id = ?");
      values.push(filter.revisionId);
    }
    if (filter.outcome !== undefined) {
      clauses.push("r.outcome = ?");
      values.push(filter.outcome);
    }
    if (filter.datasetRowId !== undefined) {
      clauses.push("r.dataset_row = ?");
      values.push(filter.datasetRowId);
    }
    // Inclusive of the whole day a bare date names.
    if (filter.from !== undefined) {
      clauses.push("r.started_at >= ?");
      values.push(filter.from);
    }
    if (filter.to !== undefined) {
      clauses.push("r.started_at <= ?");
      values.push(filter.to.length === 10 ? `${filter.to}T23:59:59.999Z` : filter.to);
    }

    const revisions = new Map<string, ReadonlySet<string> | null>();
    return this.#prepare(
      `SELECT r.run_id, r.case_uuid, r.revision_id, r.tcid, r.case_name, r.environment_id, r.environment,
              r.base_url, r.started_at, r.duration_ms, r.outcome, r.reason,
              r.dataset_row, r.profile, r.browser, r.block_pins, r.steps, c.active_revision_id AS active
         FROM runs r
         JOIN cases c ON c.uuid = r.case_uuid
        WHERE ${clauses.join(" AND ")}
     ORDER BY r.started_at DESC, r.rowid DESC`,
    )
      .all(...(values as never[]))
      .map((raw) => this.#toRun(raw as SqlRow, optional(raw as SqlRow, "active"), revisions));
  }

  listRuns(caseUuid: string, environmentId?: string): readonly StoredRun[] {
    const active = this.getCase(caseUuid)?.activeRevisionId ?? null;
    const revisions = new Map<string, ReadonlySet<string> | null>();
    return this.#prepare(
      `SELECT run_id, case_uuid, revision_id, tcid, case_name, environment_id, environment, base_url,
              started_at, duration_ms, outcome, reason, dataset_row, profile, browser, block_pins, steps
         FROM runs WHERE case_uuid = ? AND (? IS NULL OR environment_id = ?) ORDER BY started_at DESC, rowid DESC`,
    )
      .all(caseUuid, environmentId ?? null, environmentId ?? null)
      .map((raw) => this.#toRun(raw as SqlRow, active, revisions));
  }

  latestRun(caseUuid: string, environmentId: string): StoredRun | null {
    return this.listRuns(caseUuid, environmentId)[0] ?? null;
  }

  latestRunRows(caseUuid: string, environmentId: string): readonly StoredRun[] {
    const latest = this.latestRun(caseUuid, environmentId);
    return latest === null ? [] : this.runRows(latest.runId);
  }

  runRows(runId: string): readonly StoredRun[] {
    const together = this.#prepare(
      `SELECT rows.run_id
         FROM batch_rows AS chosen
         JOIN runs AS ran ON ran.run_id = chosen.run_id
         JOIN batch_rows AS rows ON rows.batch_id = chosen.batch_id
         JOIN runs AS sibling ON sibling.run_id = rows.run_id
        WHERE chosen.run_id = ? AND sibling.case_uuid = ran.case_uuid AND sibling.revision_id = ran.revision_id
     ORDER BY rows.position`,
    ).all(runId) as SqlRow[];
    const chosen = this.readRun(runId);
    if (chosen === null) return [];
    return together.length === 0
      ? [chosen]
      : together
          .flatMap((row) => this.readRun(text(row, "run_id")) ?? [])
          .filter((run) => run.runId === runId || run.datasetRowId !== chosen.datasetRowId);
  }

  /**
   * REPORT-02: delete one run and say which evidence files it owned. Nothing else
   * is touched — a definition, a revision and an approved baseline all outlive it.
   */
  deleteRun(runId: string): readonly string[] {
    const run = this.readRun(runId);
    if (run === null) return [];
    this.#prepare("DELETE FROM runs WHERE run_id = ?").run(runId);
    return evidenceIn(run.steps);
  }

  /**
   * REPORT-02: configurable retention. Runs older than the cutoff are removed and
   * their evidence named, keeping at least `keepPerCase` most recent runs per case
   * so a case is never left with no history at all.
   */
  expireRuns(
    workspaceId: string,
    options: { before: string; keepPerCase?: number },
  ): { readonly removed: readonly string[]; readonly evidence: readonly string[] } {
    const keep = options.keepPerCase ?? 1;
    const removed: string[] = [];
    const evidence: string[] = [];

    for (const row of this.listCases(workspaceId, { kind: "case", includeArchived: true })) {
      const candidates = this.listEnvironments(workspaceId).flatMap(({ id }) => this.listRuns(row.uuid, id).slice(keep));
      for (const run of candidates) {
        if (run.startedAt >= options.before) continue;
        evidence.push(...this.deleteRun(run.runId));
        removed.push(run.runId);
      }
    }

    return { removed, evidence };
  }

  readRun(runId: string): StoredRun | null {
    const row = this.#prepare(
      `SELECT run_id, case_uuid, revision_id, tcid, case_name, environment_id, environment, base_url,
              started_at, duration_ms, outcome, reason, steps, dataset_row, profile, browser, block_pins, group_name
         FROM runs WHERE run_id = ?`,
    ).get(runId) as SqlRow | undefined;
    if (row === undefined) return null;
    const active = this.getCase(text(row, "case_uuid"))?.activeRevisionId ?? null;
    return {
      ...this.#toRun(row, active),
      groupName: optional(row, "group_name"),
    };
  }

  /**
   * REC-03: publish a finished recording as one act — the group it joins, every
   * staged block, the case and the references between them. A failure anywhere
   * leaves the project exactly as it was, so there is no partial case to clean up.
   */
  publishRecording(
    workspaceId: string,
    recording: {
      tcid: string;
      name: string;
      groupId?: string | null;
      newGroupName?: string;
      blocks: readonly BlockDefinition[];
      definition: CaseDefinition;
      sessionId?: string;
    },
  ): { caseUuid: string; revisionId: string; blockUuids: readonly string[] } {
    return this.#transaction(() => {
      const groupId =
        recording.newGroupName === undefined || recording.newGroupName.trim() === ""
          ? (recording.groupId ?? null)
          : this.createGroup(workspaceId, recording.newGroupName);

      let definition = recording.definition;
      const blockUuids: string[] = [];

      for (const staged of recording.blocks) {
        const blockUuid = this.createBlock(workspaceId, staged.id, staged.name);
        blockUuids.push(blockUuid);
        const saved = this.saveBlock(blockUuid, { ...staged, uuid: blockUuid });
        // PROJ-05: the references the case carries now name what was published.
        definition = remapPins(
          definition,
          { uuid: staged.uuid, revisionId: staged.revisionId },
          {
            uuid: blockUuid,
            revisionId: saved.revisionId,
            id: staged.id,
            name: staged.name,
            follow: "latest",
          },
        );
      }

      const caseUuid = this.createCase(workspaceId, recording.tcid, recording.name);
      if (groupId !== null) this.moveCase(workspaceId, caseUuid, groupId);
      const saved = this.saveSnapshot(
        caseUuid,
        { ...definition, uuid: caseUuid },
        { expectedActiveRevisionId: null },
      );
      if (recording.sessionId !== undefined) this.discardRecording(recording.sessionId);

      return { caseUuid, revisionId: saved.revisionId, blockUuids };
    });
  }

  /**
   * REC-03: publish a standalone block recording. Its steps are published together,
   * and no case is created.
   */
  publishBlockRecording(
    workspaceId: string,
    recording: { block: BlockDefinition; sessionId?: string },
  ): { blockUuid: string; revisionId: string } {
    return this.#transaction(() => {
      const blockUuid = this.createBlock(workspaceId, recording.block.id, recording.block.name);
      const saved = this.saveBlock(blockUuid, { ...recording.block, uuid: blockUuid });
      if (recording.sessionId !== undefined) this.discardRecording(recording.sessionId);
      return { blockUuid, revisionId: saved.revisionId };
    });
  }

  // ------------------------------------------------------------- recordings

  /**
   * REC-05: checkpoint what the analyst has already confirmed. Only confirmed
   * content reaches storage, so an unreviewed value is never written.
   */
  checkpointRecording(
    workspaceId: string,
    environmentId: string,
    sessionId: string,
    payload: string,
    caseUuid: string | null,
  ): void {
    this.#prepare(
      `INSERT INTO recordings (session_id, workspace_id, environment_id, case_uuid, payload, updated_at)
       VALUES (?, ?, ?, ?, ?, datetime('now'))
       ON CONFLICT(session_id) DO UPDATE SET payload = excluded.payload,
                                             case_uuid = excluded.case_uuid,
                                             updated_at = excluded.updated_at`,
    ).run(sessionId, workspaceId, environmentId, caseUuid, payload);
  }

  listRecordings(workspaceId: string): readonly RecordingRow[] {
    return this.#prepare(
      `SELECT session_id, environment_id, case_uuid, payload, updated_at
         FROM recordings WHERE workspace_id = ? ORDER BY updated_at DESC`,
    )
      .all(workspaceId)
      .map((raw) => {
        const row = raw as SqlRow;
        return {
          sessionId: text(row, "session_id"),
          environmentId: text(row, "environment_id"),
          caseUuid: optional(row, "case_uuid"),
          payload: text(row, "payload"),
          updatedAt: text(row, "updated_at"),
        };
      });
  }

  readRecording(sessionId: string): RecordingRow | null {
    const row = this.#prepare(
      `SELECT session_id, environment_id, case_uuid, payload, updated_at
         FROM recordings WHERE session_id = ?`,
    ).get(sessionId) as SqlRow | undefined;
    if (row === undefined) return null;
    return {
      sessionId: text(row, "session_id"),
      environmentId: text(row, "environment_id"),
      caseUuid: optional(row, "case_uuid"),
      payload: text(row, "payload"),
      updatedAt: text(row, "updated_at"),
    };
  }

  /** REC-05: temporary state is cleared on publication or discard. */
  discardRecording(sessionId: string): void {
    this.#prepare("DELETE FROM recordings WHERE session_id = ?").run(sessionId);
  }

  // ----------------------------------------------------------------- drafts

  /** EDIT-05: autosave never publishes; it writes a separate recoverable draft. */
  saveDraft(caseUuid: string, payload: string, baseRevisionId: string | null): void {
    this.#prepare(
      `INSERT INTO drafts (case_uuid, payload, base_revision_id, updated_at)
       VALUES (?, ?, ?, datetime('now'))
       ON CONFLICT(case_uuid) DO UPDATE SET payload = excluded.payload,
                                            base_revision_id = excluded.base_revision_id,
                                            updated_at = excluded.updated_at`,
    ).run(caseUuid, payload, baseRevisionId);
  }

  readDraft(caseUuid: string): DraftRow | null {
    const row = this.#prepare(
      "SELECT case_uuid, payload, base_revision_id, updated_at FROM drafts WHERE case_uuid = ?",
    ).get(caseUuid) as SqlRow | undefined;
    if (row === undefined) return null;
    return {
      caseUuid: text(row, "case_uuid"),
      payload: text(row, "payload"),
      baseRevisionId: optional(row, "base_revision_id"),
      updatedAt: text(row, "updated_at"),
    };
  }

  discardDraft(caseUuid: string): void {
    this.#prepare("DELETE FROM drafts WHERE case_uuid = ?").run(caseUuid);
  }

  listDrafts(workspaceId: string): readonly DraftRow[] {
    return this.#prepare(
      `SELECT d.case_uuid, d.payload, d.base_revision_id, d.updated_at
         FROM drafts d JOIN cases c ON c.uuid = d.case_uuid
        WHERE c.workspace_id = ?`,
    )
      .all(workspaceId)
      .map((raw) => {
        const row = raw as SqlRow;
        return {
          caseUuid: text(row, "case_uuid"),
          payload: text(row, "payload"),
          baseRevisionId: optional(row, "base_revision_id"),
          updatedAt: text(row, "updated_at"),
        };
      });
  }
}

/**
 * PROJ-01 / §8.2: one project's view of the library. Reads of a foreign identity
 * answer null rather than another project's content, and every mutation refuses it
 * outright, so a stale selection cannot reach across the boundary.
 */
export class ProjectView {
  constructor(
    readonly store: WorkspaceStore,
    readonly workspaceId: string,
    readonly environmentId: string | null,
  ) {}

  owns(uuid: string): boolean {
    return this.store.workspaceOf(uuid) === this.workspaceId;
  }

  #require(uuid: string): string {
    if (!this.owns(uuid)) throw new ForeignToProjectError(this.workspaceId, uuid);
    return uuid;
  }

  listGroups(): readonly GroupRow[] {
    return this.store.listGroups(this.workspaceId);
  }

  listCredentials(): readonly CredentialBinding[] {
    return this.environmentId === null ? [] : this.store.listCredentials(this.environmentId);
  }

  credentialFor(referenceId: string, site: string): CredentialBinding | null {
    return this.environmentId === null ? null : this.store.credentialFor(this.environmentId, referenceId, site);
  }

  bindCredential(reference: CredentialReference, handle: string): void {
    if (this.environmentId === null) throw new Error("Choose an environment before connecting saved values.");
    this.store.bindCredential(this.environmentId, reference, handle);
  }

  sharedReference(handle: string, site: string): string | null {
    return this.environmentId === null ? null : this.store.sharedReference(this.environmentId, handle, site);
  }

  environmentsUsing(handle: string): readonly EnvironmentRow[] {
    const ids = this.store.environmentsUsing(handle);
    return this.store.listEnvironments(this.workspaceId).filter(({ id }) => ids.includes(id));
  }

  listValues(): readonly SavedValueRow[] {
    return this.store.listValues(this.workspaceId);
  }

  saveValue(value: SavedValueRow): void {
    this.store.saveValue(this.workspaceId, value);
  }

  renameValue(handle: string, localName: string): void {
    this.store.renameValue(this.workspaceId, handle, localName);
  }

  unlinkValue(handle: string): void {
    if (this.environmentId !== null) this.store.unlinkValue(this.environmentId, handle);
  }

  deleteValue(handle: string): void {
    this.store.deleteValue(this.workspaceId, handle);
  }

  ungroupedCount(): number {
    return this.store.ungroupedCount(this.workspaceId);
  }

  createGroup(name: string): string {
    return this.store.createGroup(this.workspaceId, name);
  }

  renameGroup(groupId: string, name: string): void {
    this.store.renameGroup(this.workspaceId, groupId, name);
  }

  reorderGroups(orderedIds: readonly string[]): void {
    this.store.reorderGroups(this.workspaceId, orderedIds);
  }

  moveCase(uuid: string, groupId: string | null): void {
    this.store.moveCase(this.workspaceId, this.#require(uuid), groupId);
  }

  reorderCases(orderedUuids: readonly string[]): void {
    this.store.reorderCases(this.workspaceId, orderedUuids);
  }

  moveCaseToNewGroup(uuid: string, name: string): void {
    this.store.moveCaseToNewGroup(this.workspaceId, this.#require(uuid), name);
  }

  groupRemovalPreview(groupId: string): { moving: number } {
    return this.store.groupRemovalPreview(this.workspaceId, groupId);
  }

  removeGroup(groupId: string, destination: string | null = null): void {
    this.store.removeGroup(this.workspaceId, groupId, destination);
  }

  groupOf(uuid: string): string | null {
    return this.owns(uuid) ? this.store.groupOf(uuid) : null;
  }

  listCases(options: Parameters<WorkspaceStore["listCases"]>[1] = {}): readonly CaseRow[] {
    return this.store.listCases(this.workspaceId, options);
  }

  findByTcid(tcid: string): CaseRow | null {
    return this.store.findByTcid(this.workspaceId, tcid);
  }

  createCase(tcid: string, name: string): string {
    return this.store.createCase(this.workspaceId, tcid, name);
  }

  getCase(uuid: string): CaseRow | null {
    return this.owns(uuid) ? this.store.getCase(uuid) : null;
  }

  readActive(uuid: string): CaseDefinition | null {
    return this.owns(uuid) ? this.store.readActive(uuid) : null;
  }

  readActiveBlock(uuid: string): BlockDefinition | null {
    return this.owns(uuid) ? this.store.readActiveBlock(uuid) : null;
  }

  readActiveDataset(uuid: string): DatasetDefinition | null {
    return this.owns(uuid) ? this.store.readActiveDataset(uuid) : null;
  }

  readActiveSuite(uuid: string): SuiteDefinition | null {
    return this.owns(uuid) ? this.store.readActiveSuite(uuid) : null;
  }

  history(uuid: string): readonly RevisionRow[] {
    return this.owns(uuid) ? this.store.history(uuid) : [];
  }

  revisionRow(uuid: string, revisionId: string): RevisionRow | null {
    return this.owns(uuid) ? this.store.revisionRow(uuid, revisionId) : null;
  }

  listRuns(uuid: string): readonly StoredRun[] {
    return this.owns(uuid) && this.environmentId !== null ? this.store.listRuns(uuid, this.environmentId) : [];
  }

  readDraft(uuid: string): DraftRow | null {
    return this.owns(uuid) ? this.store.readDraft(uuid) : null;
  }

  saveSnapshot(
    uuid: string,
    definition: CaseDefinition,
    options: PublishOptions = {},
  ): RevisionRow {
    return this.store.saveSnapshot(this.#require(uuid), definition, options);
  }

  saveBlock(uuid: string, block: BlockDefinition, options: PublishOptions = {}): RevisionRow {
    return this.store.saveBlock(this.#require(uuid), block, options);
  }

  saveDataset(
    uuid: string,
    dataset: DatasetDefinition,
    options: PublishOptions = {},
  ): RevisionRow {
    return this.store.saveDataset(this.#require(uuid), dataset, options);
  }

  restoreRevision(uuid: string, revisionId: string): RevisionRow {
    return this.store.restoreRevision(this.#require(uuid), revisionId);
  }

  duplicateCase(uuid: string, newTcid: string, newName?: string): string {
    return this.store.duplicateCase(this.#require(uuid), newTcid, newName);
  }

  renameBlock(uuid: string, name: string): void {
    this.store.renameBlock(this.#require(uuid), name);
  }

  deleteBlock(uuid: string): void {
    this.store.deleteBlock(this.#require(uuid));
  }

  setArchived(uuid: string, archived: boolean): void {
    this.store.setArchived(this.#require(uuid), archived);
  }

  deleteCase(uuid: string): readonly string[] {
    return this.store.deleteCase(this.#require(uuid));
  }

  setMetadata(uuid: string, changes: Parameters<WorkspaceStore["setMetadata"]>[1]): void {
    this.store.setMetadata(this.#require(uuid), changes);
  }

  saveDraft(uuid: string, payload: string, baseRevisionId: string | null): void {
    this.store.saveDraft(this.#require(uuid), payload, baseRevisionId);
  }

  discardDraft(uuid: string): void {
    this.store.discardDraft(this.#require(uuid));
  }
}
