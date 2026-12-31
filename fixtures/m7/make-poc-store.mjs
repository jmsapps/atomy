import { randomUUID } from "node:crypto";
import { existsSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite");

const POC_SCHEMA = `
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
  kind         TEXT NOT NULL DEFAULT 'case',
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
  steps       TEXT NOT NULL,
  dataset_row TEXT,
  profile     TEXT,
  block_pins  TEXT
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

export function writePocStore(file, origin = "http://127.0.0.1:5174") {
  const db = new DatabaseSync(file);
  db.exec(POC_SCHEMA);
  const insert = (table, row) => {
    const columns = Object.keys(row);
    db.prepare(`INSERT INTO ${table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`).run(...Object.values(row));
  };
  const created = "2026-12-17 10:00:00";
  const addProject = (name) => {
    const id = randomUUID();
    insert("workspaces", { id, name, created_at: created });
    return id;
  };
  const addEntity = (projectId, definition, sheet) => {
    insert("cases", {
      uuid: definition.uuid, workspace_id: projectId, kind: definition.kind, tcid: definition.id, name: definition.name,
      active_revision_id: definition.revisionId, created_at: created,
      source_snapshot: sheet === undefined ? null : JSON.stringify({ sheet, sheetIndex: 0, row: 2, values: [] }),
    });
    insert("revisions", { revision_id: definition.revisionId, case_uuid: definition.uuid, number: 1, definition: JSON.stringify(definition), created_at: created });
  };

  const first = addProject("First");
  const second = addProject("Second");

  const addLogin = (projectId) => {
    const pin = { uuid: randomUUID(), revisionId: randomUUID(), id: "BLK-LOGIN" };
    addEntity(projectId, {
      schemaVersion: 1, kind: "block", ...pin, name: "Sign in", inputs: [{ name: "username", type: "credential", required: true }],
      steps: [{ id: "user", kind: "action", enabled: true, action: "fill", target: { label: "Email" }, value: "{input: username}" }],
    });
    const uuid = randomUUID();
    const revisionId = randomUUID();
    addEntity(projectId, {
      schemaVersion: 1, kind: "case", uuid, revisionId, id: "LOGIN-001", name: "Successful login",
      sections: [{ id: "main", name: "Main", steps: [
        { id: "open", kind: "action", enabled: true, action: "goto", value: "/login" },
        { id: "login", kind: "block", enabled: true, occurrenceId: "login", blockRef: pin, bindings: { username: "{credential: qa.username}" } },
        { id: "shown", kind: "assert", enabled: true, property: "visibility", operator: "visible", target: { label: "Email" } },
      ] }],
    }, "Login");
    insert("runs", {
      run_id: randomUUID(), case_uuid: uuid, revision_id: revisionId, tcid: "LOGIN-001", case_name: "Successful login",
      environment: "Local", base_url: origin, started_at: created, duration_ms: 5, outcome: "passed",
      steps: "[]", block_pins: "[]",
    });
    return { uuid, pin };
  };
  const login = addLogin(first);
  const other = addLogin(second);

  const manual = randomUUID();
  addEntity(first, {
    schemaVersion: 1, kind: "case", uuid: manual, revisionId: randomUUID(), id: "0007", name: "Open the start page",
    sections: [{ id: "main", name: "Main", steps: [{ id: "open", kind: "action", enabled: true, action: "goto", value: "/login" }] }],
  });

  const draft = JSON.stringify({ unsaved: "text" });
  insert("drafts", { case_uuid: manual, payload: draft, base_revision_id: null, updated_at: created });
  db.close();
  return { first, second, loginUuid: login.uuid, otherUuid: other.uuid, manualUuid: manual, draft, pin: login.pin };
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const [file, origin] = process.argv.slice(2);
  if (file === undefined) {
    console.error("usage: node make-poc-store.mjs <new-file.sqlite> [practice-origin]");
    process.exit(2);
  }
  if (existsSync(file)) {
    console.error(`${file} already exists. Delete it, or name another file.`);
    process.exit(2);
  }
  writePocStore(file, origin);
  console.log(`Wrote a POC-format practice store to ${file}`);
}
