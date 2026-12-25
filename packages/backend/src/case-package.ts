import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  APP_VERSION,
  followsLatest,
  type BlockBinding,
  type BlockDefinition,
  type CaseDefinition,
} from "@atomy/core";
import JSZip from "jszip";
import yauzl, { type Entry, type ZipFile } from "yauzl";
import { parseBlockYaml, parseCaseYaml, toCaseYaml } from "./definition-io.js";

const definitionPath = "case.yaml";
const manifestPath = "manifest.json";
const maxPayload = 50_000_000;
const maxManifest = 2_000_000;
const decoder = new TextDecoder("utf-8", { fatal: true });

const blockPath = (revisionId: string): string => `blocks/${revisionId}.yaml`;
const BLOCK_ENTRY = /^blocks\/[0-9a-f-]{36}\.yaml$/;

function inventory(definition: CaseDefinition | BlockDefinition, payload: Buffer, path = definitionPath) {
  return {
    path,
    bytes: payload.length,
    mediaType: "application/yaml",
    sha256: createHash("sha256").update(payload).digest("hex"),
    kind: definition.kind,
    uuid: definition.uuid,
    id: definition.id,
    revisionId: definition.revisionId,
  };
}

function checkPaths(definition: CaseDefinition | BlockDefinition): void {
  const sections =
    definition.kind === "block"
      ? [{ steps: definition.steps }]
      : definition.sections;
  for (const { steps } of sections) {
    for (const step of steps) {
      if (step.action === "goto") {
        const path = step.value ?? "";
        const base = "https://atomy.invalid";
        if (!path.startsWith("/") || /[\u0000-\u0020\\]/.test(path) ||
            new URL(path, base).origin !== base || path.startsWith("//")) {
          throw new Error("Package navigation needs a profile-relative path, such as /login.");
        }
      }
    }
  }
}

function validated(source: string): CaseDefinition {
  const result = parseCaseYaml(source);
  if (!result.ok) throw new Error(result.errors.map(({ path, reason }) => path + ": " + reason).join("; "));
  checkPaths(result.definition);
  return result.definition;
}

function validatedBlock(source: string): BlockDefinition {
  const result = parseBlockYaml(source);
  if (!result.ok) throw new Error(result.errors.map(({ path, reason }) => path + ": " + reason).join("; "));
  checkPaths(result.block);
  return result.block;
}

function credentialsFor(definition: CaseDefinition, blocks: readonly BlockDefinition[] = []): string[] {
  const steps = [
    ...definition.sections.flatMap((section) => section.steps),
    ...definition.sections
      .flatMap((section) => section.steps)
      .flatMap((step) => Object.values(step.bindings ?? {}).map((value) => ({ value }))),
    ...blocks.flatMap((block) => block.steps),
  ];
  return [...new Set(
    [steps].flatMap((entries) => entries.flatMap(({ value }) => {
      const match = typeof value === "string" ? /^\{credential:\s*(qa\.(?:username|password))\}$/.exec(value) : null;
      return match?.[1] === undefined ? [] : [match[1]];
    })),
  )].sort();
}

export interface CasePackage {
  readonly definition: CaseDefinition;
  /** PKG-02: every revision the case pins, exactly as it pinned it. */
  readonly blocks: readonly BlockDefinition[];
  readonly history?: readonly unknown[];
}

function blockReferences(definition: CaseDefinition): readonly BlockBinding[] {
  return definition.sections.flatMap((section) =>
    section.steps.flatMap((step) =>
      step.kind === "block" && step.blockRef !== undefined ? [step.blockRef] : [],
    ),
  );
}

function packagedBlocks(
  definition: CaseDefinition,
  manifest: Record<string, unknown>,
  staged: ReadonlyMap<string, Buffer>,
): BlockDefinition[] {
  const references = blockReferences(definition);
  const listed = (manifest["requirements"] as { blocks?: { uuid: string; revisionId: string }[] } | undefined)
    ?.blocks ?? [];
  const blocks = listed.map((entry) => {
    const payload = staged.get(blockPath(entry.revisionId));
    if (payload === undefined) {
      const name = references.find((reference) => reference.uuid === entry.uuid)?.id ?? entry.uuid;
      throw new Error(`The package is missing block ${name} revision ${entry.revisionId}, which this case uses.`);
    }
    const block = validatedBlock(decoder.decode(payload));
    if (block.uuid !== entry.uuid || block.revisionId !== entry.revisionId) {
      throw new Error("A packaged block does not match the revision the case pins.");
    }
    return block;
  });

  const satisfies = (block: BlockDefinition, reference: BlockBinding): boolean =>
    block.uuid === reference.uuid &&
    (followsLatest(reference) || block.revisionId === reference.revisionId);
  for (const reference of references) {
    if (!blocks.some((block) => satisfies(block, reference))) {
      throw new Error(`The package is missing block ${reference.id ?? reference.uuid}, which this case uses.`);
    }
  }
  if (blocks.some((block) => !references.some((reference) => satisfies(block, reference)))) {
    throw new Error("The package carries a block the case does not pin.");
  }
  return blocks;
}

/**
 * PKG-02: walk the case's direct pins, deduplicate by revision UUID and carry each
 * one with the case. A pin that cannot be read is refused rather than exported as a
 * package the recipient cannot open.
 */
export async function writeCasePackage(
  definition: CaseDefinition,
  resolveBlock?: (binding: { uuid: string; revisionId: string }) => BlockDefinition | null,
  historyFor?: (revisionIds: readonly string[]) => readonly unknown[],
): Promise<Buffer> {
  const source = toCaseYaml(definition);
  validated(source);
  const payload = Buffer.from(source);
  if (payload.length > maxPayload) throw new Error("Case definition exceeds the package size limit.");

  const blocks: { block: BlockDefinition; payload: Buffer }[] = [];
  for (const pin of blockReferences(definition)) {
    const block = resolveBlock?.(pin) ?? null;
    if (block === null) {
      throw new Error(
        `This case pins block ${pin.id ?? pin.uuid} revision ${pin.revisionId}, which is not available to export.`,
      );
    }
    if (blocks.some((entry) => entry.block.revisionId === block.revisionId)) continue;
    const blockSource = toCaseYaml(block);
    validatedBlock(blockSource);
    blocks.push({ block, payload: Buffer.from(blockSource) });
  }

  const archive = new JSZip();
  archive.file(definitionPath, payload);
  for (const entry of blocks) {
    // No folder entry: a package holds files and nothing else.
    archive.file(blockPath(entry.block.revisionId), entry.payload, { createFolders: false });
  }
  const history = historyFor?.([definition.revisionId, ...blocks.map(({ block }) => block.revisionId)]) ?? [];
  archive.file(manifestPath, JSON.stringify({
    formatVersion: 1,
    exportId: randomUUID(),
    createdAt: new Date().toISOString(),
    producerVersion: APP_VERSION,
    roots: [definitionPath],
    requirements: {
      credentials: credentialsFor(definition, blocks.map((entry) => entry.block)),
      blocks: blocks.map(({ block }) => ({ uuid: block.uuid, revisionId: block.revisionId })),
    },
    files: [
      inventory(definition, payload),
      ...blocks.map((entry) =>
        inventory(entry.block, entry.payload, blockPath(entry.block.revisionId)),
      ),
    ],
    ...(history.length === 0 ? {} : { history }),
  }));
  return archive.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}

function openArchive(bytes: Buffer): Promise<ZipFile> {
  return new Promise((resolve, reject) => {
    yauzl.fromBuffer(bytes, { lazyEntries: true, strictFileNames: true }, (error, zip) => {
      if (error || !zip) reject(error ?? new Error("Cannot read ZIP."));
      else resolve(zip);
    });
  });
}

function readEntry(zip: ZipFile, entry: Entry, limit: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    zip.openReadStream(entry, (error, stream) => {
      if (error || !stream) { reject(error ?? new Error("Cannot read ZIP payload.")); return; }
      const chunks: Buffer[] = [];
      let size = 0;
      stream.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > limit || size > entry.uncompressedSize) {
          stream.destroy(new Error("Expanded ZIP entry exceeds its declared size or limit."));
          return;
        }
        chunks.push(chunk);
      });
      stream.once("error", reject);
      stream.once("end", () => resolve(Buffer.concat(chunks, size)));
    });
  });
}

async function stage(bytes: Buffer): Promise<Map<string, Buffer>> {
  if (bytes.length > maxPayload + maxManifest + 100_000) throw new Error("ZIP exceeds the upload size limit.");
  const zip = await openArchive(bytes);
  try {
    return await new Promise((resolve, reject) => {
      const files = new Map<string, Buffer>();
      zip.once("error", reject);
      zip.once("end", () => resolve(files));
      zip.on("entry", (entry: Entry) => {
        const name = entry.fileName;
        const limit = name === manifestPath ? maxManifest : maxPayload;
        if (files.size > 64) {
          reject(new Error("ZIP contains more entries than a case package can hold."));
          return;
        }
        const mode = (entry.externalFileAttributes >>> 16) & 0xf000;
        if (
          (name !== manifestPath && name !== definitionPath && !BLOCK_ENTRY.test(name)) ||
          files.has(name)
        ) {
          reject(new Error("Unexpected or duplicate ZIP path: " + name));
        } else if (mode !== 0 && mode !== 0x8000) {
          reject(new Error("ZIP entries must be regular files."));
        } else if (entry.uncompressedSize > limit) {
          reject(new Error("ZIP entry exceeds the expanded size limit."));
        } else {
          void readEntry(zip, entry, limit).then((content) => {
            files.set(name, content);
            zip.readEntry();
          }, reject);
        }
      });
      zip.readEntry();
    });
  } finally {
    zip.close();
  }
}

export async function readCasePackage(
  bytes: Buffer,
  findRevision?: (revisionId: string) => CaseDefinition | null,
): Promise<CasePackage> {
  const staged = await stage(bytes);
  const manifestBytes = staged.get(manifestPath);
  const payload = staged.get(definitionPath);
  if (!manifestBytes || !payload) throw new Error("ZIP must contain a manifest and one standalone case.");
  const manifest = JSON.parse(decoder.decode(manifestBytes)) as Record<string, unknown> | null;
  if (manifest?.["formatVersion"] !== 1) throw new Error("Unsupported case package version.");
  const definition = validated(decoder.decode(payload));

  const blocks = packagedBlocks(definition, manifest, staged);
  // Anything beyond the case, the manifest and the pins is not part of this package.
  if (staged.size !== blocks.length + 2) {
    throw new Error("The package carries a block the case does not pin.");
  }

  if (!isDeepStrictEqual(manifest["roots"], [definitionPath]) ||
      !isDeepStrictEqual(manifest["requirements"], {
        credentials: credentialsFor(definition, blocks),
        blocks: blocks.map((block) => ({ uuid: block.uuid, revisionId: block.revisionId })),
      }) ||
      !isDeepStrictEqual(manifest["files"], [
        inventory(definition, payload),
        ...blocks.map((block) =>
          inventory(block, staged.get(blockPath(block.revisionId))!, blockPath(block.revisionId)),
        ),
      ])) {
    throw new Error("Case package inventory, definition identity or checksum did not match.");
  }
  const previous = findRevision?.(definition.revisionId);
  if (previous && !isDeepStrictEqual(previous, definition)) {
    throw new Error("The revision UUID already identifies a different definition.");
  }
  return { definition, blocks, ...(Array.isArray(manifest["history"]) ? { history: manifest["history"] } : {}) };
}

/** Compare fields by stable section and step IDs, independently of position. */
export function compareCaseFields(local: CaseDefinition, incoming: CaseDefinition) {
  function fields(definition: CaseDefinition): Map<string, unknown> {
    const { sections, revisionId: _revision, ...metadata } = definition;
    const values = new Map<string, unknown>();
    function add(path: string, value: unknown): void {
      if (value !== null && typeof value === "object" && !Array.isArray(value)) {
        for (const [key, nested] of Object.entries(value)) add(path + "." + key, nested);
      } else {
        values.set(path, value);
      }
    }
    for (const [name, value] of Object.entries(metadata)) add("Case." + name, value);
    for (const section of sections) {
      const prefix = "Section[" + section.id + "]";
      add(prefix + ".name", section.name);
      add(prefix + ".enabled", section.enabled ?? true);
      for (const { id, ...step } of section.steps) add(prefix + ".Step[" + id + "]", step);
      add(prefix + ".step order", section.steps.map(({ id }) => id));
    }
    return values;
  }
  const before = fields(local);
  const after = fields(incoming);
  return [...new Set([...before.keys(), ...after.keys()])].flatMap((field) => {
    const previous = before.get(field);
    const next = after.get(field);
    return isDeepStrictEqual(previous, next) ? [] : [{
      field,
      before: JSON.stringify(previous) ?? null,
      after: JSON.stringify(next) ?? null,
    }];
  });
}
