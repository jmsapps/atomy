import { closeSync, existsSync, openSync, readSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

interface InspectedDatabase {
  prepare(sql: string): { get(): unknown; all(): unknown[] };
  close(): void;
}

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as {
  DatabaseSync: new (path: string, options: { readonly readOnly: boolean }) => InspectedDatabase;
};

export const STORE_VERSION = 3;

export const DEFAULT_WORKSPACE = join(homedir(), ".atomy", "workspace.sqlite");

const SQLITE_HEADER = "SQLite format 3\u0000";

export class UnreadableStore extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = "UnreadableStore";
  }
}

export type StoreFormat = "absent" | "current" | "earlier" | "newer" | "foreign";

function startsLikeSqlite(file: string): boolean {
  const header = Buffer.alloc(SQLITE_HEADER.length);
  const handle = openSync(file, "r");
  try {
    readSync(handle, header, 0, header.length, 0);
  } finally {
    closeSync(handle);
  }
  return header.toString("latin1") === SQLITE_HEADER;
}

export function storeFormat(file: string): StoreFormat {
  if (!existsSync(file)) return "absent";
  const found = statSync(file);
  if (!found.isFile()) return "foreign";
  if (found.size === 0) return "absent";
  if (!startsLikeSqlite(file)) return "foreign";

  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const { user_version: version } = db.prepare("PRAGMA user_version").get() as { user_version: number };
    const tables = new Set(
      db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((row) => (row as { name: string }).name),
    );
    if (!["workspaces", "cases", "revisions"].every((name) => tables.has(name))) return "foreign";
    if (version > STORE_VERSION) return "newer";
    return version === STORE_VERSION && tables.has("environments") ? "current" : "earlier";
  } finally {
    db.close();
  }
}

function waysToContinue(file: string): string {
  return resolve(file) === DEFAULT_WORKSPACE
    ? "Move that file away to start empty, or open another one with --workspace."
    : "Leave out --workspace to open your usual library, or name a new file to start empty.";
}

export function refuseUnusableStore(file: string): void {
  switch (storeFormat(file)) {
    case "newer":
      throw new UnreadableStore(`${file} was written by a newer Atomy. Open it with that version. Nothing was changed.`);
    case "earlier":
      throw new UnreadableStore(
        `${file} was made by an earlier Atomy, and this version cannot open it. Nothing was changed. ${waysToContinue(file)}`,
      );
    case "foreign":
      throw new UnreadableStore(`${file} is not an Atomy workspace. Nothing was changed. ${waysToContinue(file)}`);
    default:
      return;
  }
}
