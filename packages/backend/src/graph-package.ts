import { createHash, randomUUID } from "node:crypto";
import {
  authoredAddressProblem,
  collectGraph,
  describeGraph,
  environmentKey,
  followsLatest,
  holdsAddress,
  isCredentialId,
  readEnvironmentFields,
  stepsIn,
  type EntityDefinition,
  type EntityKind,
  type EnvironmentFields,
  type GraphRoot,
  type GraphSources,
  type GraphSummary,
  type BlockDefinition,
  type CaseDefinition,
  MAX_BLOCK_DEPTH,
  type PackageGraph,
  PACKAGE_FORMAT,
  APP_VERSION,
} from "@atomy/core";
import JSZip from "jszip";
import { parseBlockYaml, parseCaseYaml, parseDatasetYaml, parseSuiteYaml, toCaseYaml } from "./definition-io.js";
import { openPackage, type StagedFiles } from "./zip-reader.js";

export { PACKAGE_FORMAT };

const manifestPath = "manifest.json";
const maxPayload = 50_000_000;
const maxTotal = 200_000_000;
const decoder = new TextDecoder("utf-8", { fatal: true });

const FOLDER: Record<EntityKind, string> = {
  case: "cases",
  block: "blocks",
  dataset: "datasets",
  suite: "suites",
};

export const payloadPath = (kind: EntityKind, revisionId: string): string =>
  `${FOLDER[kind]}/${revisionId}.yaml`;
export const assetPath = (assetId: string): string => `assets/${assetId}.png`;

/** PKG-04: nothing that identifies a machine, a session or a person may travel. */
const ANY_CREDENTIAL = /\{credential:\s*([^}]*)\}/g;
const FORBIDDEN = [
  { pattern: /https?:\/\/[^/\s"']*@/i, reason: "a URL with embedded credentials" },
  { pattern: /(^|[^A-Za-z0-9])(\/Users\/|\/home\/|[A-Za-z]:\\)/, reason: "a machine path" },
];

export interface AssetSource {
  /** Returns the bytes of an approved image, or null when it is gone. */
  readonly readAsset: (assetId: string) => Buffer | null;
}

export interface PackageReview extends GraphSummary {
  /** PKG-04: text a person must look at before this is shared. */
  readonly sensitive: readonly string[];
}

function scanForSensitive(definition: EntityDefinition, echoes: readonly string[]): string[] {
  const found: string[] = [];
  const source = toCaseYaml(definition);
  for (const { pattern, reason } of FORBIDDEN) {
    if (pattern.test(source)) found.push(`${definition.kind} ${definition.id} contains ${reason}`);
  }
  for (const match of source.matchAll(ANY_CREDENTIAL)) {
    const alias = (match[1] ?? "").trim();
    if (!isCredentialId(alias)) {
      found.push(`${definition.kind} ${definition.id} names an unknown credential alias ${alias}`);
    }
  }
  for (const echo of echoes) {
    if (echo !== "" && source.includes(echo)) {
      found.push(`${definition.kind} ${definition.id} contains a session credential value`);
    }
  }
  if (definition.kind === "case" || definition.kind === "block") {
    found.push(...destinationProblems(definition));
  }
  return found;
}


/** NAV-01: an address follows the environment as a path, or is a plain http(s) address. */
function destinationProblems(definition: CaseDefinition | BlockDefinition): string[] {
  return stepsIn(definition)
    .filter((step) => holdsAddress(step) && authoredAddressProblem((step.kind === "action" ? step.value : step.expected) ?? "") !== null)
    .map((step) => `${definition.kind} ${definition.id} step ${step.id} has an address that cannot be used safely`);
}

/**
 * PKG-01: what the export would contain, before any bytes are written. The roots,
 * everything they pin, the images, the size, what is unresolved and what a person
 * has to look at first.
 */
export function reviewPackage(
  graph: PackageGraph,
  assets: AssetSource,
  echoes: readonly string[] = [],
): PackageReview {
  let assetBytes = 0;
  const missing: string[] = [];
  for (const asset of graph.assets) {
    const bytes = assets.readAsset(asset.assetId);
    if (bytes === null) {
      missing.push(`image ${asset.assetId} for check ${asset.stepId} is not on disk`);
      continue;
    }
    assetBytes += bytes.length;
  }

  const summary = describeGraph(graph, assetBytes);
  return {
    ...summary,
    unresolved: [...summary.unresolved, ...missing],
    sensitive: graph.entities.flatMap((entity) => scanForSensitive(entity.definition, echoes)),
  };
}

export interface GraphPackage {
  readonly roots: readonly GraphRoot[];
  readonly entities: readonly { kind: EntityKind; definition: EntityDefinition }[];
  readonly assets: readonly { assetId: string; bytes: Buffer }[];
  readonly history?: readonly unknown[];
  /** PKG-01: the sender's group for each case, by revision. */
  readonly groups?: ReadonlyMap<string, string>;
  readonly environments: readonly EnvironmentFields[];
}

export interface PackageExtras {
  readonly echoes?: readonly string[];
  readonly history?: readonly unknown[];
  readonly groups?: ReadonlyMap<string, string>;
  readonly environments?: readonly EnvironmentFields[];
}

function environmentsOf(manifest: Record<string, unknown>): readonly EnvironmentFields[] {
  const listed = manifest["environments"];
  if (!Array.isArray(listed)) throw new Error("The package manifest lists no environments.");
  const found = new Map<string, EnvironmentFields>();
  for (const raw of listed) {
    const { name, baseUrl, sites } = (raw ?? {}) as Partial<Record<keyof EnvironmentFields, unknown>>;
    if (typeof name !== "string" || typeof baseUrl !== "string" || !Array.isArray(sites) || !sites.every((site) => typeof site === "string")) {
      throw new Error("The package manifest has a malformed environment.");
    }
    const fields = readEnvironmentFields({ name, baseUrl, sites });
    const key = environmentKey(fields.name);
    if (found.has(key)) throw new Error(`The package lists the environment ${fields.name} twice.`);
    found.set(key, fields);
  }
  return [...found.values()];
}

export const historyOf = (manifest: Record<string, unknown>): { history?: readonly unknown[] } =>
  Array.isArray(manifest["history"]) ? { history: manifest["history"] } : {};

export function groupsOf(manifest: Record<string, unknown>): { groups?: ReadonlyMap<string, string> } {
  const listed = manifest["groups"];
  if (!Array.isArray(listed)) return {};
  return {
    groups: new Map(listed.map((raw) => {
      const entry = raw as { revisionId?: unknown; group?: unknown };
      if (typeof entry.revisionId !== "string" || typeof entry.group !== "string" || entry.group.trim() === "") {
        throw new Error("The package manifest has a malformed group.");
      }
      return [entry.revisionId, entry.group] as const;
    })),
  };
}

export function carriedSources(definitions: readonly EntityDefinition[], roots: readonly GraphRoot[]): GraphSources {
  const byRevision = new Map(definitions.map((definition) => [definition.revisionId, definition]));
  const shared = new Set(roots.map((root) => root.revisionId));
  const read = <Kind extends EntityDefinition["kind"]>(kind: Kind) => (revisionId: string) => {
    const found = byRevision.get(revisionId);
    return found?.kind === kind ? (found as Extract<EntityDefinition, { kind: Kind }>) : null;
  };
  return {
    readCase: read("case"),
    readBlock: read("block"),
    readDataset: read("dataset"),
    readSuite: read("suite"),
    resolveBlock: (binding) => {
      const carried = definitions.filter(
        (entry): entry is BlockDefinition => entry.kind === "block" && entry.uuid === binding.uuid,
      );
      return carried.find((entry) => shared.has(entry.revisionId)) ?? carried.at(-1) ?? null;
    },
  };
}

function resolutionsOf(graph: PackageGraph) {
  const sources = carriedSources(graph.entities.map((entity) => entity.definition), graph.roots);
  return graph.entities.flatMap(({ definition }) => {
    if (definition.kind !== "case") return [];
    const found: { root: string; occurrence: string; uuid: string; revisionId: string }[] = [];
    const walk = (source: CaseDefinition | BlockDefinition, chain: readonly string[]): void => {
      for (const step of stepsIn(source)) {
        if (step.kind !== "block" || step.blockRef === undefined || chain.length >= MAX_BLOCK_DEPTH) continue;
        const block = followsLatest(step.blockRef)
          ? sources.resolveBlock!(step.blockRef)
          : sources.readBlock(step.blockRef.revisionId);
        if (block === null) continue;
        const occurrence = [...chain, step.occurrenceId ?? step.id];
        found.push({ root: definition.revisionId, occurrence: occurrence.join("/"), uuid: block.uuid, revisionId: block.revisionId });
        walk(block, occurrence);
      }
    };
    walk(definition, []);
    return found;
  });
}

function inventoryOf(path: string, payload: Buffer, entity?: EntityDefinition) {
  return {
    path,
    bytes: payload.length,
    mediaType: path.endsWith(".png") ? "image/png" : "application/yaml",
    sha256: createHash("sha256").update(payload).digest("hex"),
    ...(entity === undefined
      ? {}
      : { kind: entity.kind, uuid: entity.uuid, id: entity.id, revisionId: entity.revisionId }),
  };
}

/**
 * PKG-02 / PKG-03: one ZIP holding every pinned revision the roots reach, each
 * payload once, with a manifest that names the roots, the requirements and a
 * checksummed inventory.
 */
export async function writeGraphPackage(
  graph: PackageGraph,
  assets: AssetSource,
  { echoes = [], history = [], groups = new Map<string, string>(), environments = [] }: PackageExtras = {},
): Promise<Buffer> {
  if (graph.problems.length > 0) {
    throw new Error(`This export is missing dependencies: ${graph.problems.join("; ")}`);
  }
  const review = reviewPackage(graph, assets, echoes);
  if (review.unresolved.length > 0) {
    throw new Error(`This export is missing dependencies: ${review.unresolved.join("; ")}`);
  }
  if (review.sensitive.length > 0) {
    throw new Error(`Review and remove private content first: ${review.sensitive.join("; ")}`);
  }

  const archive = new JSZip();
  const files: ReturnType<typeof inventoryOf>[] = [];
  let total = 0;

  for (const entity of graph.entities) {
    const path = payloadPath(entity.kind, entity.revisionId);
    const payload = Buffer.from(toCaseYaml(entity.definition));
    if (payload.length > maxPayload) throw new Error(`${entity.id} exceeds the package size limit.`);
    total += payload.length;
    archive.file(path, payload, { createFolders: false });
    files.push(inventoryOf(path, payload, entity.definition));
  }

  for (const asset of graph.assets) {
    const bytes = assets.readAsset(asset.assetId)!;
    if (bytes.length > maxPayload) throw new Error(`image ${asset.assetId} exceeds the package size limit.`);
    total += bytes.length;
    archive.file(assetPath(asset.assetId), bytes, { createFolders: false });
    files.push(inventoryOf(assetPath(asset.assetId), bytes));
  }

  if (total > maxTotal) throw new Error("This export exceeds the package size limit.");

  archive.file(
    manifestPath,
    JSON.stringify({
      formatVersion: PACKAGE_FORMAT,
      exportId: randomUUID(),
      createdAt: new Date().toISOString(),
      producerVersion: APP_VERSION,
      roots: graph.roots.map((root) => ({
        kind: root.kind,
        revisionId: root.revisionId,
        path: payloadPath(root.kind, root.revisionId),
      })),
      requirements: {
        credentials: graph.credentials,
        assets: graph.assets.map((asset) => ({ assetId: asset.assetId, sha256: asset.sha256 })),
      },
      files,
      groups: [...groups]
        .filter(([revisionId]) => graph.entities.some((entity) => entity.revisionId === revisionId))
        .map(([revisionId, group]) => ({ revisionId, group })),
      environments: environments.map(({ name, baseUrl, sites }) => ({ name, baseUrl, sites })),
      resolutions: resolutionsOf(graph),
      ...(history.length === 0 ? {} : { history }),
    }),
  );

  return archive.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}

const PARSERS: Record<EntityKind, (source: string) => EntityDefinition> = {
  case: (source) => {
    const result = parseCaseYaml(source);
    if (!result.ok) throw new Error(result.errors.map((error) => error.reason).join("; "));
    return result.definition;
  },
  block: (source) => {
    const result = parseBlockYaml(source);
    if (!result.ok) throw new Error(result.errors.map((error) => error.reason).join("; "));
    return result.block;
  },
  dataset: (source) => {
    const result = parseDatasetYaml(source);
    if (!result.ok) throw new Error(result.errors.map((error) => error.reason).join("; "));
    return result.dataset;
  },
  suite: (source) => {
    const result = parseSuiteYaml(source);
    if (!result.ok) throw new Error(result.errors.map((error) => error.reason).join("; "));
    return result.suite;
  },
};

function kindOf(path: string): EntityKind | null {
  for (const [kind, folder] of Object.entries(FOLDER)) {
    if (path.startsWith(`${folder}/`)) return kind as EntityKind;
  }
  return null;
}

/**
 * IMP-01: read a package without trusting it. Every declared file must be present
 * with the exact bytes its checksum names, every payload must parse, and nothing
 * outside the inventory may be in the archive.
 */
export interface VerifiedArchive {
  readonly manifest: Record<string, unknown>;
  readonly staged: StagedFiles;
  /** Every path the manifest declares, verified present, sized and checksummed. */
  readonly paths: ReadonlySet<string>;
}

/**
 * IMP-01: verify an archive without interpreting a single payload. Every declared
 * file must be present with the exact bytes its checksum names, and nothing outside
 * the inventory may be in the archive. The format version is judged by the caller,
 * so a migration can verify an older archive before it rewrites anything.
 */
export async function verifyGraphArchive(
  bytes: Buffer,
  acceptFormat: (found: unknown) => boolean,
): Promise<VerifiedArchive> {
  const staged: StagedFiles = await openPackage(bytes, maxPayload, maxTotal);
  const manifestBytes = staged.get(manifestPath);
  if (manifestBytes === undefined) throw new Error("The package has no manifest.");

  const manifest = JSON.parse(decoder.decode(manifestBytes)) as Record<string, unknown>;
  if (!acceptFormat(manifest["formatVersion"])) {
    throw new Error("Unsupported package format version.");
  }

  const declared = manifest["files"];
  if (!Array.isArray(declared) || declared.length === 0) {
    throw new Error("The package manifest declares no payloads.");
  }

  const paths = new Set<string>();
  for (const raw of declared) {
    const file = raw as { path?: unknown; sha256?: unknown; bytes?: unknown };
    if (typeof file.path !== "string" || typeof file.sha256 !== "string") {
      throw new Error("The package manifest has a malformed inventory entry.");
    }
    if (paths.has(file.path)) throw new Error(`Duplicate inventory entry ${file.path}.`);
    paths.add(file.path);

    const payload = staged.get(file.path);
    if (payload === undefined) throw new Error(`The package is missing ${file.path}.`);
    if (payload.length !== file.bytes) throw new Error(`${file.path} is not the declared size.`);
    if (createHash("sha256").update(payload).digest("hex") !== file.sha256) {
      throw new Error(`${file.path} does not match its checksum.`);
    }
  }

  for (const path of staged.keys()) {
    if (path !== manifestPath && !paths.has(path)) {
      throw new Error(`The package carries ${path}, which its manifest does not declare.`);
    }
  }

  return { manifest, staged, paths };
}

/** The roots a verified manifest names, checked against what the archive carries. */
export function manifestRoots(
  manifest: Record<string, unknown>,
  carries: (revisionId: string) => boolean,
): GraphRoot[] {
  const roots = manifest["roots"];
  if (!Array.isArray(roots) || roots.length === 0) {
    throw new Error("The package manifest names no roots.");
  }
  return roots.map((raw) => {
    const root = raw as { kind?: unknown; revisionId?: unknown };
    if (typeof root.kind !== "string" || typeof root.revisionId !== "string") {
      throw new Error("The package manifest has a malformed root.");
    }
    if (!carries(root.revisionId)) {
      throw new Error(`The package names root ${root.revisionId}, which it does not carry.`);
    }
    return { kind: root.kind as EntityKind, revisionId: root.revisionId };
  });
}

export function kindForPath(path: string): EntityKind | null {
  return kindOf(path);
}

export function parsePayload(kind: EntityKind, source: string): EntityDefinition {
  return PARSERS[kind](source);
}

export const decodePayload = (bytes: Buffer): string => decoder.decode(bytes);

/**
 * IMP-01: read a package without trusting it. Every declared file must be present
 * with the exact bytes its checksum names, every payload must parse, and nothing
 * outside the inventory may be in the archive.
 */
export async function readGraphPackage(bytes: Buffer): Promise<GraphPackage> {
  const { manifest, staged, paths } = await verifyGraphArchive(bytes, isGraphFormat);

  const entities: { kind: EntityKind; definition: EntityDefinition }[] = [];
  const assets: { assetId: string; bytes: Buffer }[] = [];

  for (const path of paths) {
    if (path.startsWith("assets/")) {
      assets.push({ assetId: path.slice("assets/".length, -".png".length), bytes: staged.get(path)! });
      continue;
    }
    const kind = kindOf(path);
    if (kind === null) throw new Error(`The package carries an unexpected path ${path}.`);
    const definition = PARSERS[kind](decoder.decode(staged.get(path)!));
    if (definition.kind !== kind) throw new Error(`${path} does not hold a ${kind}.`);
    if (payloadPath(kind, definition.revisionId) !== path) {
      throw new Error(`${path} is not named after the revision it holds.`);
    }
    entities.push({ kind, definition });
  }

  const parsedRoots = manifestRoots(manifest, (revisionId) =>
    entities.some((entity) => entity.definition.revisionId === revisionId),
  );

  verifyComplete(parsedRoots, entities.map((entity) => entity.definition), assets);

  return {
    roots: parsedRoots,
    entities,
    assets,
    environments: environmentsOf(manifest),
    ...historyOf(manifest),
    ...groupsOf(manifest),
  };
}

const isGraphFormat = (found: unknown): boolean => found === PACKAGE_FORMAT;

/** IMP-01: everything a carried definition needs has to be in the same archive. */
export function verifyComplete(
  roots: readonly GraphRoot[],
  definitions: readonly EntityDefinition[],
  assets: GraphPackage["assets"],
): void {
  const needed = collectGraph(roots, carriedSources(definitions, roots));
  if (needed.problems.length > 0) throw new Error(`The package is incomplete: ${needed.problems.join("; ")}`);
  for (const definition of definitions) {
    if (definition.kind !== "case" && definition.kind !== "block") continue;
    const unsafe = destinationProblems(definition);
    if (unsafe.length > 0) throw new Error(unsafe.join("; "));
  }
  const carried = new Map(assets.map((asset) => [asset.assetId, createHash("sha256").update(asset.bytes).digest("hex")]));
  for (const asset of needed.assets) {
    if (carried.get(asset.assetId) !== asset.sha256) {
      throw new Error(`The package is missing the approved image for check ${asset.stepId}, or it was altered.`);
    }
  }
}

/** Builds the graph for a selection and the sources it reads from. */
export function graphFor(roots: readonly GraphRoot[], sources: GraphSources): PackageGraph {
  return collectGraph(roots, sources);
}
