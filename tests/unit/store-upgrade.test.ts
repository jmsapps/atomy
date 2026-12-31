import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCli, storeFormat, WorkspaceStore, type CliDeps } from "@atomy/backend";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { describeTestWorkspace, resetTestWorkspace } from "../../scripts/reset-test-workspace.mjs";
import { useEnvironment } from "../support/environments.js";
import { writePocStore } from "../support/poc-store.js";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as {
  DatabaseSync: new (path: string) => { exec(sql: string): void; prepare(sql: string): { run(...values: unknown[]): void }; close(): void };
};

let root: string;
let file: string;
let evidenceRoot: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "atomy-clean-start-"));
  file = join(root, "workspace.sqlite");
  evidenceRoot = join(root, "artifacts", "runs");
  mkdirSync(evidenceRoot, { recursive: true });
  writePocStore(file);
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

const digest = (path: string): string => createHash("sha256").update(readFileSync(path)).digest("hex");

function change(sql: string, ...values: unknown[]): void {
  const db = new DatabaseSync(file);
  try {
    db.prepare(sql).run(...values);
  } finally {
    db.close();
  }
}

function writeEvidence(...folders: string[]): string {
  mkdirSync(join(evidenceRoot, ...folders), { recursive: true });
  const path = join(evidenceRoot, ...folders, "01-open.png");
  writeFileSync(path, "image");
  return path;
}

describe("a store from an earlier Atomy (ST-28.2)", () => {
  it.each([
    ["an earlier version", () => undefined, /made by an earlier Atomy/],
    ["a newer version", () => change("PRAGMA user_version = 99"), /written by a newer Atomy/],
    ["another application's database", () => change("DROP TABLE revisions"), /not an Atomy workspace/],
    ["a file that is not a database", () => writeFileSync(file, "quarterly notes"), /not an Atomy workspace/],
  ])("refuses %s without changing it", (_label, prepare, reason) => {
    prepare();
    const before = digest(file);

    expect(() => new WorkspaceStore(file)).toThrow(reason);

    expect(digest(file)).toBe(before);
    expect(readdirSync(root).filter((name) => name.includes("before-upgrade"))).toEqual([]);
  });

  it("reports the refusal from the command line", async () => {
    const out: string[] = [];
    const io = { out: (text: string) => void out.push(text), err: (text: string) => void out.push(text), interactive: false };
    const deps = { openStore: (path: string) => new WorkspaceStore(path) } as unknown as CliDeps;

    expect(await runCli(["plan", "--workspace", file, "--project", "First", "--case", "LOGIN-001"], io, deps)).not.toBe(0);
    expect(out.join("\n")).toContain("Leave out --workspace to open your usual library, or name a new file to start empty");
  });
});

describe("resetting the identified test workspace once (ST-28.2)", () => {
  it("removes that store and its own evidence, starts empty and leaves everything else alone", () => {
    const owned = writeEvidence("batch-1", "1");
    const unrelated = writeEvidence("someone-else");
    const outside = join(root, "report.png");
    writeFileSync(outside, "kept");
    change("UPDATE runs SET steps = ?", JSON.stringify([{ evidencePath: owned }, { evidencePath: outside }]));
    mkdirSync(`${file}.files/assets`, { recursive: true });
    copyFileSync(file, `${file}.before-upgrade`);
    const sentinel = join(root, "sentinel.sqlite");
    writePocStore(sentinel);
    const vault = join(root, "vault");
    writeFileSync(vault, "encrypted");
    const untouched = [sentinel, vault, unrelated, outside].map((path) => [path, digest(path)]);

    expect(describeTestWorkspace(file)).toMatchObject({ projects: ["First", "Second"] });
    resetTestWorkspace(file, evidenceRoot);

    expect(existsSync(join(evidenceRoot, "batch-1"))).toBe(false);
    expect(existsSync(`${file}.files`)).toBe(false);
    expect(existsSync(`${file}.before-upgrade`)).toBe(false);
    for (const [path, content] of untouched) expect(digest(path!)).toBe(content);

    const store = new WorkspaceStore(file);
    expect(store.listWorkspaces()).toEqual([]);
    const project = store.createWorkspace("First").id;
    expect(store.listCases(project)).toEqual([]);
    expect(store.listEnvironments(project)).toEqual([]);
    store.close();
  });

  it("does not run twice, so later work survives", () => {
    resetTestWorkspace(file, evidenceRoot);
    const store = new WorkspaceStore(file);
    const project = store.createWorkspace("New work").id;
    useEnvironment(store, project);
    store.close();

    expect(() => resetTestWorkspace(file, evidenceRoot)).toThrow("already in the current format");
    expect(storeFormat(file)).toBe("current");
    const reopened = new WorkspaceStore(file);
    expect(reopened.selectedEnvironment(project)?.name).toBe("LOCAL");
    reopened.close();
  });

  it("refuses unrelated files, missing files and a store that is open", () => {
    const notes = join(root, "notes.txt");
    writeFileSync(notes, "keep me");
    expect(() => resetTestWorkspace(notes, evidenceRoot)).toThrow("is not an Atomy workspace");
    expect(readFileSync(notes, "utf8")).toBe("keep me");
    expect(() => resetTestWorkspace(join(root, "absent.sqlite"), evidenceRoot)).toThrow("does not exist");
    expect(existsSync(join(root, "absent.sqlite"))).toBe(false);

    const holding = new DatabaseSync(file);
    holding.exec("PRAGMA journal_mode = WAL; BEGIN; SELECT * FROM cases");
    try {
      expect(() => resetTestWorkspace(file, evidenceRoot)).toThrow("is open in Atomy");
      expect(storeFormat(file)).toBe("earlier");
    } finally {
      holding.close();
    }
  });
});
