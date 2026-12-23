import { createHash, randomUUID } from "node:crypto";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCli, WorkspaceStore, type CliDeps } from "@atomy/backend";
import type { BlockDefinition, CaseDefinition } from "@atomy/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { writePocStore, type PocStore } from "../support/poc-store.js";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as {
  DatabaseSync: new (path: string) => { exec(sql: string): void; prepare(sql: string): { all(): Record<string, unknown>[] }; close(): void };
};

let root: string;
let file: string;
let poc: PocStore;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "atomy-upgrade-"));
  file = join(root, "copy.sqlite");
  poc = writePocStore(join(root, "poc.sqlite"));
  copyFileSync(join(root, "poc.sqlite"), file);
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

const digest = (path: string): string => createHash("sha256").update(readFileSync(path)).digest("hex");

function query(path: string, sql: string): Record<string, unknown>[] {
  const db = new DatabaseSync(path);
  try {
    return db.prepare(sql).all();
  } finally {
    db.close();
  }
}

function run(sql: string): void {
  const db = new DatabaseSync(file);
  db.exec(sql);
  db.close();
}

const history = "SELECT revision_id, definition FROM revisions ORDER BY revision_id";
const reports = "SELECT run_id, revision_id, base_url, steps, block_pins FROM runs ORDER BY run_id";

describe("upgrading a POC store (ST-20.1)", () => {
  it("rolls back an interrupted upgrade and completes on retry, keeping the original", () => {
    const original = digest(file);
    run("CREATE TRIGGER interrupt BEFORE UPDATE ON cases BEGIN SELECT RAISE(ABORT, 'interrupted'); END");
    const interrupted = digest(file);

    expect(() => new WorkspaceStore(file)).toThrow("interrupted");
    expect(query(file, "PRAGMA table_info(revisions)").map((column) => column["name"])).not.toContain("parents");
    expect(digest(`${file}.before-upgrade`)).toBe(interrupted);

    run("DROP TRIGGER interrupt");
    new WorkspaceStore(file).close();

    expect(digest(`${file}.before-upgrade`)).toBe(interrupted);
    expect(digest(join(root, "poc.sqlite"))).toBe(original);
    expect(query(file, history)).toEqual(query(join(root, "poc.sqlite"), history));
    expect(query(file, reports)).toEqual(query(join(root, "poc.sqlite"), reports));
  });

  it("keeps projects, worksheet groups, pins, drafts and unknown ancestry", () => {
    const store = new WorkspaceStore(file);
    try {
      expect(store.listWorkspaces().map((project) => project.name)).toEqual(["First", "Second"]);
      expect(store.collectionCases(poc.first).find((entry) => entry.uuid === poc.loginUuid)!.groupName).toBe("Login");
      expect(store.project(poc.first).ungroupedCount()).toBe(1);
      const login = store.readActive(poc.loginUuid)!;
      expect(login.sections[0]!.steps[1]!.blockRef).toEqual(poc.pin);
      expect(store.readDraft(poc.manualUuid)!.payload).toBe(poc.draft);
      expect(store.history(poc.loginUuid)[0]!.parents).toBeNull();
    } finally {
      store.close();
    }
  });

  it("records the legacy base on first edit and maps session aliases per project", () => {
    const store = new WorkspaceStore(file);
    try {
      const mapped = [poc.loginUuid, poc.otherUuid].map((uuid) => {
        const before = store.readActive(uuid)!;
        store.saveSnapshot(uuid, { ...before, name: "Edited" }, { expectedActiveRevisionId: before.revisionId });
        const after = store.readActive(uuid)!;
        expect(store.history(uuid).find((entry) => entry.revisionId === after.revisionId)!.parents).toEqual([before.revisionId]);
        expect(JSON.stringify(store.readRevision(before.revisionId))).toContain("{credential: qa.username}");
        expect(JSON.stringify(after)).not.toContain("qa.username");
        expect(after.credentials).toEqual([{ id: expect.stringMatching(/^cred_[0-9a-f]{32}$/), role: "username", site: "http://127.0.0.1:5174", field: "Username" }]);
        return after.credentials![0]!.id;
      });
      expect(mapped[0]).not.toBe(mapped[1]);
      expect(store.listCredentials(poc.first)).toEqual([]);
    } finally {
      store.close();
    }
  });

  it("leaves a store with unknown content untouched and says what is wrong", () => {
    run(`UPDATE revisions SET definition = json_set(definition, '$.surprise', 1) WHERE case_uuid = '${poc.loginUuid}'`);
    const before = digest(file);

    expect(() => new WorkspaceStore(file)).toThrow(/cannot be upgraded and was left unchanged\. LOGIN-001 v1:/);
    expect(digest(file)).toBe(before);
    expect(existsSync(`${file}.before-upgrade`)).toBe(false);
  });

  it("runs each upgraded project from the CLI without rewriting old reports (ST-20.2)", async () => {
    const out: string[] = [];
    const io = { out: (text: string) => void out.push(text), err: (text: string) => void out.push(text), interactive: false };
    const deps = { openStore: (path: string) => new WorkspaceStore(path) } as unknown as CliDeps;
    const plan = (project: string) =>
      runCli(["plan", "--workspace", file, "--project", project, "--case", "LOGIN-001", "--profile", "http://127.0.0.1:5174"], io, deps);

    expect(await plan("First")).toBe(0);
    expect(await plan("Second")).toBe(0);
    expect(query(file, reports)).toEqual(query(join(root, "poc.sqlite"), reports));

    run("PRAGMA user_version = 99");
    out.length = 0;
    expect(await plan("First")).not.toBe(0);
    expect(out.join("\n")).toContain("written by a newer Atomy");
  });

  it("refuses a store written by a newer version without writing to it", () => {
    run("PRAGMA user_version = 99");
    const before = digest(file);

    expect(() => new WorkspaceStore(file)).toThrow("written by a newer Atomy");
    expect(digest(file)).toBe(before);
  });
});
