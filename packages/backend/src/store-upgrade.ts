import { isLegacyAlias, LEGACY_ALIASES, type CaseDefinition } from "@atomy/core";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, renameSync } from "node:fs";
import { parseBlockYaml, parseCaseYaml, parseDatasetYaml, parseSuiteYaml } from "./definition-io.js";

export const STORE_VERSION = 2;

export class UnreadableStore extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = "UnreadableStore";
  }
}

interface Database {
  prepare(sql: string): { run(...values: unknown[]): unknown; get(...values: unknown[]): unknown; all(...values: unknown[]): unknown[] };
}

type Row = Record<string, unknown>;

function columnsOf(db: Database, table: string): readonly string[] {
  return db.prepare(`PRAGMA table_info(${table})`).all().map((row) => String((row as Row)["name"]));
}

function problemIn(source: string): string | null {
  let kind: unknown;
  try {
    kind = (JSON.parse(source) as { kind?: unknown }).kind;
  } catch {
    return "it is not readable JSON";
  }
  const parse = { case: parseCaseYaml, block: parseBlockYaml, dataset: parseDatasetYaml, suite: parseSuiteYaml }[String(kind)];
  if (parse === undefined) return "its kind is unknown to this build";
  const result = parse(source);
  return result.ok ? null : `${result.errors[0]?.path ?? ""} ${result.errors[0]?.reason ?? "is not valid"}`.trim();
}

export function predatesProjects(db: Database): boolean {
  const revisions = columnsOf(db, "revisions");
  return revisions.length > 0 && !revisions.includes("parents");
}

export function refuseNewerStore(db: Database, file: string): void {
  const found = Number((db.prepare("PRAGMA user_version").get() as Row)["user_version"]);
  if (found > STORE_VERSION) {
    throw new UnreadableStore(`${file} was written by a newer Atomy (store version ${found}). Open it with that version; nothing was changed.`);
  }
}

export function preserveOriginal(db: Database, file: string): void {
  const unreadable = db
    .prepare("SELECT c.tcid AS tcid, r.number AS number, r.definition AS definition FROM revisions r JOIN cases c ON c.uuid = r.case_uuid")
    .all()
    .flatMap((raw) => {
      const row = raw as Row;
      const reason = problemIn(String(row["definition"]));
      return reason === null ? [] : [`${String(row["tcid"])} v${String(row["number"])}: ${reason}`];
    });
  if (unreadable.length > 0) {
    throw new UnreadableStore(`${file} cannot be upgraded and was left unchanged. ${unreadable.join("; ")}`);
  }
  for (const suffix of ["-wal", ""]) {
    const target = `${file}.before-upgrade${suffix}`;
    if (!existsSync(`${file}${suffix}`) || existsSync(`${file}.before-upgrade`)) continue;
    copyFileSync(`${file}${suffix}`, `${target}.partial`);
    renameSync(`${target}.partial`, target);
  }
}

export function groupByWorksheet(db: Database, createGroup: (workspaceId: string, name: string) => string): void {
  const groups = new Map<string, string>();
  const imported = db
    .prepare("SELECT uuid, workspace_id, source_snapshot FROM cases WHERE kind = 'case' AND group_id IS NULL AND source_snapshot IS NOT NULL ORDER BY rowid")
    .all() as Row[];
  for (const row of imported) {
    let sheet: unknown;
    try {
      sheet = (JSON.parse(String(row["source_snapshot"])) as { sheet?: unknown }).sheet;
    } catch {
      continue;
    }
    if (typeof sheet !== "string" || sheet.trim() === "") continue;
    const workspaceId = String(row["workspace_id"]);
    const key = JSON.stringify([workspaceId, sheet]);
    const groupId = groups.get(key) ?? createGroup(workspaceId, sheet);
    groups.set(key, groupId);
    db.prepare("UPDATE cases SET group_id = ? WHERE uuid = ?").run(groupId, String(row["uuid"]));
  }
}

export function withPortableReferences(definition: CaseDefinition, projectId: string, site: string): CaseDefinition {
  const used = new Map<string, string>();
  const portableId = (alias: string): string => {
    const id = used.get(alias) ?? `cred_${createHash("sha256").update(`${projectId} ${alias}`).digest("hex").slice(0, 32)}`;
    used.set(alias, id);
    return id;
  };
  const rewritten = JSON.parse(JSON.stringify(definition), (_key, value: unknown) =>
    typeof value === "string"
      ? value.replace(/\{credential:\s*([^}]+?)\s*\}/g, (whole, alias: string) =>
          isLegacyAlias(alias) ? `{credential: ${portableId(alias)}}` : whole)
      : value) as CaseDefinition;
  if (used.size === 0) return definition;
  const declared = rewritten.credentials ?? [];
  return {
    ...rewritten,
    credentials: [
      ...declared,
      ...[...used]
        .filter(([, id]) => !declared.some((reference) => reference.id === id))
        .map(([alias, id]) => ({ id, role: LEGACY_ALIASES[alias]!, site, field: alias === "qa.username" ? "Username" : "Password" })),
    ],
  };
}
