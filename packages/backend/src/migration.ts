import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  APP_VERSION,
  PACKAGE_FORMAT,
  SCHEMA_VERSION,
  SUPPORTED_SCHEMA_VERSIONS,
  checkVersions,
  newUuid,
  type EntityDefinition,
  type EntityKind,
  type GraphRoot,
  type VersionReport,
} from "@atomy/core";
import JSZip from "jszip";
import { parseDocument, stringify } from "yaml";
import { readCasePackage } from "./case-package.js";
import { toCaseYaml } from "./definition-io.js";
import {
  decodePayload,
  groupsOf,
  isGraphFormat,
  verifyComplete,
  kindForPath,
  historyOf,
  manifestRoots,
  parsePayload,
  verifyGraphArchive,
  type GraphPackage,
} from "./graph-package.js";
import { applyRemap } from "./graph-import.js";

const MAX_ARCHIVE = 200_000_000;

/** OPS-03: the incoming bytes, kept exactly as they arrived. */
export interface PreservedOriginal {
  readonly bytes: Buffer;
  readonly sha256: string;
  readonly byteLength: number;
}

/**
 * OPS-03: one registered step on the schema line. It runs on the payload as it was
 * written, before any validation, because the shape it starts from is one this build
 * no longer accepts. Its output is validated like anything else.
 */
export interface SchemaMigration {
  readonly from: number;
  readonly to: number;
  readonly describe: string;
  readonly apply: (document: Record<string, unknown>) => Record<string, unknown>;
}

export interface MigrationPlanStep {
  readonly line: "package" | "schema";
  readonly from: number;
  readonly to: number;
  readonly describe: string;
  readonly subject?: string;
}

export interface RegeneratedPin {
  readonly entity: string;
  readonly from: string;
  readonly to: string;
}

/** OPS-03: everything a person needs to see before any of this is committed. */
export interface MigrationSummary {
  readonly ok: boolean;
  readonly versions: VersionReport;
  readonly steps: readonly MigrationPlanStep[];
  readonly entities: readonly { kind: EntityKind; id: string; revisionId: string }[];
  readonly assets: readonly string[];
  readonly regeneratedPins: readonly RegeneratedPin[];
  readonly problems: readonly string[];
  readonly original: PreservedOriginal;
}

export interface StagedMigration {
  readonly summary: MigrationSummary;
  /** Held, not applied. Null when the summary says this cannot be migrated. */
  readonly migrated: GraphPackage | null;
}

export class MigrationRefused extends Error {
  constructor(readonly problems: readonly string[]) {
    super(`This package cannot be migrated: ${problems.join("; ")}`);
    this.name = "MigrationRefused";
  }
}

/**
 * The migrations this build ships. Format 1 is the single-case package; its payloads
 * are already schema 1, so lifting it is a package-line step and nothing else.
 */
export const SCHEMA_MIGRATIONS: readonly SchemaMigration[] = [];

function preserve(bytes: Buffer): PreservedOriginal {
  const copy = Buffer.from(bytes);
  return {
    bytes: copy,
    sha256: createHash("sha256").update(copy).digest("hex"),
    byteLength: copy.length,
  };
}

/** Reads only the manifest, so a package this build cannot open is still judged. */
async function peekStamp(bytes: Buffer): Promise<{ packageFormat: unknown; producerVersion: unknown }> {
  if (bytes.length > MAX_ARCHIVE) throw new Error("ZIP exceeds the upload size limit.");
  const archive = await JSZip.loadAsync(bytes);
  const entry = archive.file("manifest.json");
  if (entry === null) throw new Error("The package has no manifest.");
  const manifest = JSON.parse(await entry.async("string")) as Record<string, unknown>;
  return { packageFormat: manifest["formatVersion"], producerVersion: manifest["producerVersion"] };
}

/** A payload as it was written, before this build has judged or validated it. */
interface RawPayload {
  readonly kind: EntityKind;
  readonly raw: Record<string, unknown>;
}

interface StagedPayloads {
  readonly payloads: readonly RawPayload[];
  readonly roots: readonly GraphRoot[];
  readonly assets: readonly { assetId: string; bytes: Buffer }[];
  readonly history?: readonly unknown[];
  readonly groups?: ReadonlyMap<string, string>;
}

function describeRaw(raw: Record<string, unknown>): string {
  const id = raw["id"];
  return typeof id === "string" && id !== "" ? id : "an unnamed definition";
}

/** PKG-02 → format 2: one case and the blocks it pins, as a graph, dependencies first. */
async function liftCasePackage(bytes: Buffer): Promise<StagedPayloads> {
  const { definition, blocks, history } = await readCasePackage(bytes);
  const asRaw = (value: EntityDefinition): Record<string, unknown> =>
    JSON.parse(JSON.stringify(value)) as Record<string, unknown>;
  return {
    payloads: [
      ...blocks.map((block) => ({ kind: "block" as EntityKind, raw: asRaw(block) })),
      { kind: "case" as EntityKind, raw: asRaw(definition) },
    ],
    roots: [{ kind: "case", revisionId: definition.revisionId }],
    assets: [],
    ...(history === undefined ? {} : { history }),
  };
}

/**
 * OPS-03: verify the archive against the bytes that arrived, then hand back each
 * payload as it was written. Nothing is validated here, because a payload written
 * at an older schema is one this build's validator would reject outright.
 */
async function stageGraphPayloads(bytes: Buffer): Promise<StagedPayloads> {
  const { manifest, staged, paths } = await verifyGraphArchive(bytes, isGraphFormat);

  const payloads: RawPayload[] = [];
  const assets: { assetId: string; bytes: Buffer }[] = [];
  const carried = new Set<string>();

  for (const path of paths) {
    if (path.startsWith("assets/")) {
      assets.push({ assetId: path.slice("assets/".length, -".png".length), bytes: staged.get(path)! });
      continue;
    }
    const kind = kindForPath(path);
    if (kind === null) throw new Error(`The package carries an unexpected path ${path}.`);
    const raw = parseDocument(decodePayload(staged.get(path)!)).toJS() as Record<string, unknown> | null;
    if (raw === null || typeof raw !== "object") throw new Error(`${path} does not hold a definition.`);
    if (raw["kind"] !== kind) throw new Error(`${path} does not hold a ${kind}.`);
    const revisionId = raw["revisionId"];
    if (typeof revisionId !== "string" || `${FOLDER_OF[kind]}/${revisionId}.yaml` !== path) {
      throw new Error(`${path} is not named after the revision it holds.`);
    }
    carried.add(revisionId);
    payloads.push({ kind, raw });
  }

  return {
    payloads,
    roots: manifestRoots(manifest, (revisionId) => carried.has(revisionId)),
    assets,
    ...historyOf(manifest),
    ...groupsOf(manifest),
  };
}

const FOLDER_OF: Record<EntityKind, string> = {
  case: "cases",
  block: "blocks",
  dataset: "datasets",
  suite: "suites",
};

/** OPS-03: a migrated object goes through exactly the checks an authored one does. */
function revalidate(kind: EntityKind, definition: EntityDefinition): string | null {
  try {
    const round = parsePayload(kind, toCaseYaml(definition));
    return round.revisionId === definition.revisionId ? null : `${definition.id} did not survive its own round trip`;
  } catch (cause) {
    return `${definition.id} is not valid after migration: ${cause instanceof Error ? cause.message : String(cause)}`;
  }
}

/**
 * §8.2: an older schema this build reads natively needs no step at all. Its content
 * is left exactly as it arrived, keeping its revision identity, and it moves to the
 * current schema when the analyst next edits and publishes it.
 */
function pathTo(schemaVersion: number, migrations: readonly SchemaMigration[]): SchemaMigration[] | null {
  const path: SchemaMigration[] = [];
  let at = schemaVersion;
  while (at < SCHEMA_VERSION) {
    const next = migrations.find((migration) => migration.from === at);
    if (next === undefined) return SUPPORTED_SCHEMA_VERSIONS.includes(at) ? path : null;
    path.push(next);
    at = next.to;
  }
  return at === SCHEMA_VERSION ? path : null;
}

/**
 * OPS-03: stage, never commit. The original bytes are preserved first, the three
 * version lines are judged separately, supported migrations are applied to a copy,
 * every migrated object is revalidated and every pin that pointed at a rewritten
 * revision is regenerated. Nothing is written anywhere.
 */
export async function stageMigration(
  bytes: Buffer,
  migrations: readonly SchemaMigration[] = SCHEMA_MIGRATIONS,
): Promise<StagedMigration> {
  const original = preserve(bytes);
  const problems: string[] = [];
  const steps: MigrationPlanStep[] = [];

  let stamp: { packageFormat: unknown; producerVersion: unknown };
  try {
    stamp = await peekStamp(original.bytes);
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : String(cause);
    const versions = checkVersions({ schemaVersion: SCHEMA_VERSION, packageFormat: 0, producerVersion: "unknown" });
    return {
      summary: {
        ok: false,
        versions,
        steps,
        entities: [],
        assets: [],
        regeneratedPins: [],
        problems: [`this file cannot be read as a package: ${message}`],
        original,
      },
      migrated: null,
    };
  }

  const versions = checkVersions({
    schemaVersion: SCHEMA_VERSION,
    packageFormat: stamp.packageFormat,
    producerVersion: stamp.producerVersion,
  });

  if (versions.package.verdict === "unsupported") {
    return {
      summary: {
        ok: false,
        versions,
        steps,
        entities: [],
        assets: [],
        regeneratedPins: [],
        problems: [...versions.problems],
        original,
      },
      migrated: null,
    };
  }

  let staged: StagedPayloads;
  try {
    if (versions.package.found === 1) {
      steps.push({
        line: "package",
        from: versions.package.found,
        to: PACKAGE_FORMAT,
        describe: "read the single-case package and carry its pinned blocks as a graph",
      });
      staged = await liftCasePackage(original.bytes);
    } else {
      if (versions.package.verdict === "migratable") {
        steps.push({
          line: "package",
          from: versions.package.found,
          to: PACKAGE_FORMAT,
          describe: "read the earlier graph package as it was written",
        });
      }
      staged = await stageGraphPayloads(original.bytes);
    }
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : String(cause);
    return {
      summary: {
        ok: false,
        versions,
        steps,
        entities: [],
        assets: [],
        regeneratedPins: [],
        problems: [message],
        original,
      },
      migrated: null,
    };
  }

  const substitutions = new Map<string, { uuid: string; revisionId: string; id: string }>();
  const regeneratedPins: RegeneratedPin[] = [];
  const entities: { kind: EntityKind; definition: EntityDefinition }[] = [];
  const schemaFound: number[] = [];

  // Dependencies come first, so a pin is repointed before the thing holding it is read.
  for (const entry of staged.payloads) {
    const found = entry.raw["schemaVersion"];
    const line = checkVersions({
      schemaVersion: found,
      packageFormat: versions.package.found,
      producerVersion: versions.producer.found,
    }).schema;
    schemaFound.push(line.found);

    const path = line.verdict === "current" ? [] : pathTo(line.found, migrations);
    if (path === null) {
      problems.push(`${describeRaw(entry.raw)} ${line.reason}`);
      continue;
    }

    let raw = entry.raw;
    for (const migration of path) {
      raw = migration.apply(raw);
      steps.push({
        line: "schema",
        from: migration.from,
        to: migration.to,
        describe: migration.describe,
        subject: describeRaw(entry.raw),
      });
    }
    if (path.length > 0) raw = { ...raw, schemaVersion: SCHEMA_VERSION };

    // OPS-03: a migrated object is validated exactly as an authored one is, so an
    // unknown field a migration failed to account for is reported, never dropped.
    let definition: EntityDefinition;
    try {
      definition = parsePayload(entry.kind, stringify(raw));
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      problems.push(
        path.length > 0
          ? `${describeRaw(entry.raw)} is not valid after migration: ${message}`
          : `${describeRaw(entry.raw)} is not valid: ${message}`,
      );
      continue;
    }

    const before = definition;
    definition = applyRemap(definition, substitutions);
    const repointed = !isDeepStrictEqual(definition, before);
    if (repointed) regeneratedPins.push(...pinChanges(before, substitutions));

    if (path.length > 0 || repointed) {
      // The content changed, so the revision that named the old content is retired
      // and everything pointing at it is regenerated against the new one.
      const nextRevision = newUuid();
      substitutions.set(before.revisionId, {
        uuid: definition.uuid,
        revisionId: nextRevision,
        id: definition.id,
      });
      regeneratedPins.push({ entity: definition.id, from: before.revisionId, to: nextRevision });
      definition = { ...definition, revisionId: nextRevision } as EntityDefinition;
    }

    const invalid = revalidate(entry.kind, definition);
    if (invalid !== null) problems.push(invalid);
    entities.push({ kind: entry.kind, definition });
  }

  const schemaLine = checkVersions({
    schemaVersion: schemaFound.length === 0 ? SCHEMA_VERSION : Math.min(...schemaFound),
    packageFormat: versions.package.found,
    producerVersion: versions.producer.found,
  }).schema;
  const reported: VersionReport = { ...versions, schema: schemaLine };

  const roots: GraphRoot[] = staged.roots.map((root) => {
    const moved = substitutions.get(root.revisionId);
    return moved === undefined ? root : { kind: root.kind, revisionId: moved.revisionId };
  });

  if (problems.length === 0) {
    try {
      verifyComplete(roots, entities.map((entry) => entry.definition), staged.assets);
    } catch (cause) {
      problems.push(cause instanceof Error ? cause.message : String(cause));
    }
  }

  const ok = problems.length === 0;
  const summary: MigrationSummary = {
    ok,
    versions: reported,
    steps,
    entities: entities.map((entry) => ({
      kind: entry.kind,
      id: entry.definition.id,
      revisionId: entry.definition.revisionId,
    })),
    assets: staged.assets.map((asset) => asset.assetId),
    regeneratedPins,
    problems,
    original,
  };

  const history = regeneratedPins.length === 0 ? staged.history : undefined;
  const groups = staged.groups && new Map([...staged.groups].map(
    ([revisionId, group]) => [substitutions.get(revisionId)?.revisionId ?? revisionId, group] as const,
  ));
  return {
    summary,
    migrated: ok
      ? {
          roots,
          entities,
          assets: staged.assets,
          ...(history === undefined ? {} : { history }),
          ...(groups === undefined ? {} : { groups }),
        }
      : null,
  };
}

/** OPS-03: the migration happens here, and only after a person has seen the summary. */
export function confirmMigration(staged: StagedMigration): GraphPackage {
  if (!staged.summary.ok || staged.migrated === null) {
    throw new MigrationRefused(staged.summary.problems);
  }
  return staged.migrated;
}

/** OPS-03: cancelling gives back exactly the bytes that arrived. */
export function cancelMigration(staged: StagedMigration): PreservedOriginal {
  return staged.summary.original;
}

export function describeMigration(summary: MigrationSummary): readonly string[] {
  const sentence = (reason: string): string => reason.charAt(0).toUpperCase() + reason.slice(1);
  const lines = [
    sentence(summary.versions.package.reason),
    sentence(summary.versions.schema.reason),
    summary.versions.producer.matches
      ? `Written by Atomy ${summary.versions.producer.found}`
      : `Written by Atomy ${summary.versions.producer.found}; this build is ${APP_VERSION}`,
  ];
  for (const step of summary.steps) {
    lines.push(`${step.subject === undefined ? "" : `${step.subject}: `}${step.describe}`);
  }
  for (const pin of summary.regeneratedPins) {
    lines.push(`${pin.entity}: pin ${pin.from} regenerated as ${pin.to}`);
  }
  for (const entry of summary.entities) lines.push(`${entry.kind} ${entry.id} (${entry.revisionId})`);
  for (const problem of summary.problems) lines.push(`Cannot continue: ${problem}`);
  return lines;
}

function pinChanges(
  before: EntityDefinition,
  substitutions: ReadonlyMap<string, { uuid: string; revisionId: string; id: string }>,
): RegeneratedPin[] {
  const changes: RegeneratedPin[] = [];
  for (const [from, to] of substitutions) {
    if (mentions(before, from)) changes.push({ entity: before.id, from, to: to.revisionId });
  }
  return changes;
}

function mentions(definition: EntityDefinition, revisionId: string): boolean {
  if (definition.kind === "suite") {
    return definition.entries.some((entry) => entry.revisionId === revisionId);
  }
  if (definition.kind === "dataset") return false;
  const steps =
    definition.kind === "case" ? definition.sections.flatMap((section) => section.steps) : definition.steps;
  if (steps.some((step) => step.blockRef?.revisionId === revisionId)) return true;
  return definition.kind === "case" && definition.dataset?.revisionId === revisionId;
}
