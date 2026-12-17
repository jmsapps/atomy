import { isDeepStrictEqual } from "node:util";
import { newUuid, validateDefinition, type CaseDefinition } from "@atomy/core";
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname } from "node:path";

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

export interface WorkspaceRow {
  readonly id: string;
  readonly name: string;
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
}

export interface RevisionRow {
  readonly revisionId: string;
  readonly number: number;
  readonly note: string | null;
  readonly createdAt: string;
  readonly active: boolean;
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
  readonly evidencePath?: string;
  readonly durationMs: number;
}

export interface StoredRunSummary {
  readonly runId: string;
  readonly caseUuid: string;
  readonly revisionId: string;
  readonly tcid: string;
  readonly caseName: string;
  readonly environmentLabel: string;
  readonly baseUrl: string;
  readonly startedAt: string;
  readonly durationMs: number;
  readonly outcome: string;
  readonly reason: string | null;
  readonly stale: boolean;
}

export interface StoredRun extends StoredRunSummary {
  readonly steps: readonly StoredRunStep[];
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

export class DuplicateTcidError extends Error {
  constructor(tcid: string) {
    super(`${tcid} already exists in this workspace, including archived cases.`);
    this.name = "DuplicateTcidError";
  }
}

const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS workspaces (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS cases (
  uuid         TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  tcid         TEXT NOT NULL,
  name         TEXT NOT NULL,
  suite        TEXT,
  tags         TEXT NOT NULL DEFAULT '',
  archived     INTEGER NOT NULL DEFAULT 0,
  source_snapshot TEXT,
  active_revision_id TEXT,
  created_at   TEXT NOT NULL,
  UNIQUE (workspace_id, tcid)
);

CREATE TABLE IF NOT EXISTS revisions (
  revision_id TEXT PRIMARY KEY,
  case_uuid   TEXT NOT NULL REFERENCES cases(uuid),
  number      INTEGER NOT NULL,
  definition  TEXT NOT NULL,
  note        TEXT,
  created_at  TEXT NOT NULL,
  UNIQUE (case_uuid, number)
);

CREATE TABLE IF NOT EXISTS runs (
  run_id      TEXT PRIMARY KEY,
  case_uuid   TEXT NOT NULL REFERENCES cases(uuid),
  revision_id TEXT NOT NULL,
  tcid        TEXT NOT NULL,
  case_name   TEXT NOT NULL,
  environment TEXT NOT NULL,
  base_url    TEXT NOT NULL,
  started_at  TEXT NOT NULL,
  duration_ms INTEGER NOT NULL,
  outcome     TEXT NOT NULL,
  reason      TEXT,
  steps       TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS runs_by_case ON runs (case_uuid, started_at);

CREATE TABLE IF NOT EXISTS imported_revisions (
  revision_id TEXT PRIMARY KEY REFERENCES revisions(revision_id)
);

CREATE TABLE IF NOT EXISTS drafts (
  case_uuid        TEXT PRIMARY KEY REFERENCES cases(uuid),
  payload          TEXT NOT NULL,
  base_revision_id TEXT,
  updated_at       TEXT NOT NULL
);
`;

interface SqlRow {
  readonly [column: string]: unknown;
}

function text(row: SqlRow, column: string): string {
  return String(row[column] ?? "");
}

function optional(row: SqlRow, column: string): string | null {
  const value = row[column];
  return value === null || value === undefined ? null : String(value);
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
    this.#db = new DatabaseSync(file);
    this.#db.exec(SCHEMA);
  }

  #prepare(sql: string): StatementSync {
    const existing = this.#statements.get(sql);
    if (existing !== undefined) return existing;
    const statement = this.#db.prepare(sql);
    this.#statements.set(sql, statement);
    return statement;
  }

  #transaction<T>(work: () => T): T {
    this.#db.exec("BEGIN IMMEDIATE");
    try {
      const result = work();
      this.#db.exec("COMMIT");
      return result;
    } catch (cause) {
      this.#db.exec("ROLLBACK");
      throw cause;
    }
  }

  close(): void {
    this.#db.close();
  }

  // ------------------------------------------------------------- workspaces

  createWorkspace(name: string): WorkspaceRow {
    const id = newUuid();
    this.#prepare("INSERT INTO workspaces (id, name, created_at) VALUES (?, ?, datetime('now'))").run(
      id,
      name,
    );
    return { id, name };
  }

  listWorkspaces(): readonly WorkspaceRow[] {
    return this.#prepare("SELECT id, name FROM workspaces ORDER BY created_at")
      .all()
      .map((row) => ({ id: text(row as SqlRow, "id"), name: text(row as SqlRow, "name") }));
  }

  renameWorkspace(id: string, name: string): void {
    this.#prepare("UPDATE workspaces SET name = ? WHERE id = ?").run(name, id);
  }

  // ------------------------------------------------------------------ cases

  /** EDIT-06: a TCID is unique per workspace, and an archived one stays reserved. */
  createCase(workspaceId: string, tcid: string, name: string): string {
    return this.#transaction(() => {
      const existing = this.#prepare(
        "SELECT uuid FROM cases WHERE workspace_id = ? AND tcid = ?",
      ).get(workspaceId, tcid);
      if (existing !== undefined) throw new DuplicateTcidError(tcid);

      const uuid = newUuid();
      this.#prepare(
        "INSERT INTO cases (uuid, workspace_id, tcid, name, created_at) VALUES (?, ?, ?, ?, datetime('now'))",
      ).run(uuid, workspaceId, tcid, name);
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
      this.#prepare("INSERT INTO imported_revisions (revision_id) VALUES (?)").run(stored.revisionId);
      return copy ? "copied" : match === null ? "added" : "replaced";
    });
  }

  isImportedRevision(revisionId: string): boolean {
    return this.#prepare("SELECT 1 FROM imported_revisions WHERE revision_id = ?").get(revisionId) !== undefined;
  }

  getCase(uuid: string): CaseRow | null {
    const row = this.#prepare(
      `SELECT c.uuid, c.tcid, c.name, c.suite, c.tags, c.archived, c.active_revision_id,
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
    options: { query?: string; tag?: string; suite?: string; includeArchived?: boolean } = {},
  ): readonly CaseRow[] {
    const clauses = ["c.workspace_id = ?"];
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
      `SELECT c.uuid, c.tcid, c.name, c.suite, c.tags, c.archived, c.active_revision_id,
              c.source_snapshot, r.number AS active_number
         FROM cases c
    LEFT JOIN revisions r ON r.revision_id = c.active_revision_id
        WHERE ${clauses.join(" AND ")}
     ORDER BY c.tcid`,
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

  // -------------------------------------------------------------- snapshots

  /**
   * EDIT-05/EDIT-06: publish a validated snapshot as the next active revision.
   * `expectedActiveRevisionId` is compared inside the transaction; a mismatch blocks
   * the write and leaves the draft untouched for review (ST-4.7).
   */
  saveSnapshot(
    caseUuid: string,
    definition: CaseDefinition,
    options: { expectedActiveRevisionId?: string | null; note?: string } = {},
  ): RevisionRow {
    const errors = validateDefinition(definition);
    if (errors.length > 0) {
      throw new Error(`the definition is not valid: ${errors[0]?.reason ?? "unknown"}`);
    }

    return this.#transaction(() => {
      const current = this.#prepare("SELECT active_revision_id FROM cases WHERE uuid = ?").get(
        caseUuid,
      ) as SqlRow | undefined;
      if (current === undefined) throw new Error(`unknown case ${caseUuid}`);

      const actual = optional(current, "active_revision_id");
      if (options.expectedActiveRevisionId !== undefined && options.expectedActiveRevisionId !== actual) {
        throw new StaleWriteError(options.expectedActiveRevisionId, actual);
      }

      const highest = this.#prepare(
        "SELECT COALESCE(MAX(number), 0) AS highest FROM revisions WHERE case_uuid = ?",
      ).get(caseUuid) as SqlRow;
      const number = Number(highest["highest"]) + 1;

      // Each saved snapshot gets a fresh revision UUID (DATA-02).
      const revisionId = newUuid();
      const stored: CaseDefinition = { ...definition, revisionId };

      this.#prepare(
        "INSERT INTO revisions (revision_id, case_uuid, number, definition, note, created_at) VALUES (?, ?, ?, ?, ?, datetime('now'))",
      ).run(revisionId, caseUuid, number, JSON.stringify(stored), options.note ?? null);

      this.#prepare("UPDATE cases SET active_revision_id = ?, name = ? WHERE uuid = ?").run(
        revisionId,
        definition.name,
        caseUuid,
      );

      // Publishing clears the draft that produced it.
      this.#prepare("DELETE FROM drafts WHERE case_uuid = ?").run(caseUuid);

      return {
        revisionId,
        number,
        note: options.note ?? null,
        createdAt: new Date().toISOString(),
        active: true,
      };
    });
  }

  history(caseUuid: string): readonly RevisionRow[] {
    const active = this.getCase(caseUuid)?.activeRevisionId ?? null;
    return this.#prepare(
      "SELECT revision_id, number, note, created_at FROM revisions WHERE case_uuid = ? ORDER BY number",
    )
      .all(caseUuid)
      .map((raw) => {
        const row = raw as SqlRow;
        return {
          revisionId: text(row, "revision_id"),
          number: Number(row["number"]),
          note: optional(row, "note"),
          createdAt: text(row, "created_at"),
          active: text(row, "revision_id") === active,
        };
      });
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

  /** EDIT-06: restoring copies a snapshot's contents into a new active revision. */
  restoreRevision(caseUuid: string, revisionId: string): RevisionRow {
    const source = this.readRevision(revisionId);
    if (source === null) throw new Error(`unknown revision ${revisionId}`);
    const current = this.getCase(caseUuid);
    return this.saveSnapshot(caseUuid, source, {
      expectedActiveRevisionId: current?.activeRevisionId ?? null,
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
    this.saveSnapshot(
      uuid,
      { ...definition, uuid, id: newTcid, name: newName ?? source.name },
      { expectedActiveRevisionId: null, note: `Duplicated from ${source.tcid}` },
    );
    return uuid;
  }

  // ------------------------------------------------------------------- runs

  /**
   * REPORT-01: a run record is written at execution time and never rewritten. It
   * keeps its own revision, so a later save cannot change what a past run reports.
   */
  recordRun(record: Omit<StoredRun, "stale">): void {
    this.#prepare(
      `INSERT INTO runs (run_id, case_uuid, revision_id, tcid, case_name, environment, base_url,
                         started_at, duration_ms, outcome, reason, steps)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      record.runId,
      record.caseUuid,
      record.revisionId,
      record.tcid,
      record.caseName,
      record.environmentLabel,
      record.baseUrl,
      record.startedAt,
      record.durationMs,
      record.outcome,
      record.reason,
      JSON.stringify(record.steps),
    );
  }

  #toRun(row: SqlRow, activeRevisionId: string | null): StoredRunSummary {
    const revisionId = text(row, "revision_id");
    return {
      runId: text(row, "run_id"),
      caseUuid: text(row, "case_uuid"),
      revisionId,
      tcid: text(row, "tcid"),
      caseName: text(row, "case_name"),
      environmentLabel: text(row, "environment"),
      baseUrl: text(row, "base_url"),
      startedAt: text(row, "started_at"),
      durationMs: Number(row["duration_ms"]),
      outcome: text(row, "outcome"),
      reason: optional(row, "reason"),
      // LIB-01: a result for an older revision is marked stale.
      stale: activeRevisionId !== null && revisionId !== activeRevisionId,
    };
  }

  listRuns(caseUuid: string): readonly StoredRunSummary[] {
    const active = this.getCase(caseUuid)?.activeRevisionId ?? null;
    return this.#prepare(
      `SELECT run_id, case_uuid, revision_id, tcid, case_name, environment, base_url,
              started_at, duration_ms, outcome, reason
         FROM runs WHERE case_uuid = ? ORDER BY started_at DESC, rowid DESC`,
    )
      .all(caseUuid)
      .map((raw) => this.#toRun(raw as SqlRow, active));
  }

  latestRun(caseUuid: string): StoredRunSummary | null {
    return this.listRuns(caseUuid)[0] ?? null;
  }

  readRun(runId: string): StoredRun | null {
    const row = this.#prepare(
      `SELECT run_id, case_uuid, revision_id, tcid, case_name, environment, base_url,
              started_at, duration_ms, outcome, reason, steps
         FROM runs WHERE run_id = ?`,
    ).get(runId) as SqlRow | undefined;
    if (row === undefined) return null;
    const active = this.getCase(text(row, "case_uuid"))?.activeRevisionId ?? null;
    return {
      ...this.#toRun(row, active),
      steps: JSON.parse(text(row, "steps")) as readonly StoredRunStep[],
    };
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
