import { existsSync, readdirSync, realpathSync, rmdirSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { storeFormat, WorkspaceStore } from "../packages/backend/dist/index.js";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite");

const REFUSALS = {
  absent: "does not exist or is already empty",
  current: "is already in the current format",
  newer: "was written by a newer Atomy",
  foreign: "is not an Atomy workspace",
};

function requireEarlierStore(file) {
  const format = storeFormat(file);
  if (format !== "earlier") throw new Error(`${file} ${REFUSALS[format]}. Nothing was changed.`);
}

function openStore(file, options, read) {
  const db = new DatabaseSync(file, options);
  try {
    return read(db);
  } finally {
    db.close();
  }
}

export function describeTestWorkspace(file) {
  requireEarlierStore(file);
  return openStore(file, { readOnly: true }, (db) => ({
    projects: db.prepare("SELECT name FROM workspaces ORDER BY name").all().map(({ name }) => name),
    cases: db.prepare("SELECT COUNT(*) AS total FROM cases").get().total,
    runs: db.prepare("SELECT COUNT(*) AS total FROM runs").get().total,
  }));
}

function requireUnused(file) {
  try {
    openStore(file, {}, (db) => db.exec("PRAGMA journal_mode = DELETE"));
  } catch (cause) {
    throw new Error(`${file} is open in Atomy. Close it first. Nothing was changed.`, { cause });
  }
}

function evidenceOwnedBy(file, evidenceRoot) {
  const steps = openStore(file, { readOnly: true }, (db) => db.prepare("SELECT steps FROM runs").all());
  return steps
    .flatMap((row) => JSON.parse(row.steps))
    .flatMap(({ evidencePath }) => (evidencePath ? [resolve(evidencePath)] : []))
    .filter((path) => !relative(evidenceRoot, path).startsWith(".."));
}

function removeEvidence(path, evidenceRoot) {
  rmSync(path, { force: true });
  for (let folder = dirname(path); folder !== evidenceRoot; folder = dirname(folder)) {
    if (!existsSync(folder)) continue;
    if (readdirSync(folder).length > 0) return;
    rmdirSync(folder);
  }
}

function filesOf(file) {
  const upgradeCopy = `${basename(file)}.before-upgrade`;
  const copies = readdirSync(dirname(file)).filter((name) => name.startsWith(upgradeCopy));
  return [file, `${file}-wal`, `${file}-shm`, `${file}.files`, ...copies.map((name) => join(dirname(file), name))];
}

export function resetTestWorkspace(file, evidenceRoot = resolve("artifacts/runs")) {
  requireEarlierStore(file);
  requireUnused(file);
  const evidence = evidenceOwnedBy(file, evidenceRoot);
  for (const path of evidence) removeEvidence(path, evidenceRoot);
  for (const path of filesOf(file)) rmSync(path, { recursive: true, force: true });
  new WorkspaceStore(file).close();
  return { evidence: evidence.length };
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const [given, confirmed] = process.argv.slice(2);
  if (given === undefined) {
    console.error("usage: node scripts/reset-test-workspace.mjs <workspace.sqlite> [--confirm]");
    process.exit(2);
  }
  try {
    const file = resolve(given);
    const { projects, cases, runs } = describeTestWorkspace(file);
    console.log(`${file} holds ${projects.join(", ") || "no projects"} with ${cases} library items and ${runs} runs.`);
    if (confirmed !== "--confirm") {
      console.log("Nothing was changed. Add --confirm to erase it and start empty.");
      process.exit(0);
    }
    const { evidence } = resetTestWorkspace(file);
    console.log(`Erased it with ${evidence} evidence files. The workspace is now empty. Saved values were not touched.`);
  } catch (cause) {
    console.error(cause instanceof Error ? cause.message : String(cause));
    process.exit(1);
  }
}
