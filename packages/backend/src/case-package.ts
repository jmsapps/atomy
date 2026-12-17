import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { CaseDefinition } from "@atomy/core";
import JSZip from "jszip";
import yauzl, { type Entry, type ZipFile } from "yauzl";
import { parseCaseYaml, toCaseYaml } from "./definition-io.js";

const definitionPath = "case.yaml";
const manifestPath = "manifest.json";
const maxPayload = 50_000_000;
const maxManifest = 65_536;
const decoder = new TextDecoder("utf-8", { fatal: true });

function inventory(definition: CaseDefinition, payload: Buffer) {
  return {
    path: definitionPath,
    bytes: payload.length,
    mediaType: "application/yaml",
    sha256: createHash("sha256").update(payload).digest("hex"),
    kind: definition.kind,
    uuid: definition.uuid,
    id: definition.id,
    revisionId: definition.revisionId,
  };
}

function checkStandalone(definition: CaseDefinition): void {
  for (const { steps } of definition.sections) {
    for (const step of steps) {
      if (String(step.kind) === "block") {
        throw new Error("Standalone packages cannot contain block dependencies.");
      }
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
  checkStandalone(result.definition);
  return result.definition;
}

function credentialsFor(definition: CaseDefinition): string[] {
  return [...new Set(
    definition.sections.flatMap(({ steps }) => steps.flatMap(({ value }) => {
      const match = typeof value === "string" ? /^\{credential:\s*(qa\.(?:username|password))\}$/.exec(value) : null;
      return match?.[1] === undefined ? [] : [match[1]];
    })),
  )].sort();
}

export async function writeCasePackage(definition: CaseDefinition): Promise<Buffer> {
  const source = toCaseYaml(definition);
  validated(source);
  const payload = Buffer.from(source);
  if (payload.length > maxPayload) throw new Error("Case definition exceeds the package size limit.");
  const archive = new JSZip();
  archive.file(definitionPath, payload);
  archive.file(manifestPath, JSON.stringify({
    formatVersion: 1,
    exportId: randomUUID(),
    createdAt: new Date().toISOString(),
    producerVersion: "0.1.0",
    roots: [definitionPath],
    requirements: { credentials: credentialsFor(definition) },
    files: [inventory(definition, payload)],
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
        const mode = (entry.externalFileAttributes >>> 16) & 0xf000;
        if ((name !== manifestPath && name !== definitionPath) || files.has(name)) {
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
): Promise<CaseDefinition> {
  const staged = await stage(bytes);
  const manifestBytes = staged.get(manifestPath);
  const payload = staged.get(definitionPath);
  if (!manifestBytes || !payload) throw new Error("ZIP must contain a manifest and one standalone case.");
  const manifest = JSON.parse(decoder.decode(manifestBytes)) as Record<string, unknown> | null;
  if (manifest?.["formatVersion"] !== 1) throw new Error("Unsupported case package version.");
  const definition = validated(decoder.decode(payload));
  if (!isDeepStrictEqual(manifest["roots"], [definitionPath]) ||
      !isDeepStrictEqual(manifest["requirements"], { credentials: credentialsFor(definition) }) ||
      !isDeepStrictEqual(manifest["files"], [inventory(definition, payload)])) {
    throw new Error("Case package inventory, definition identity or checksum did not match.");
  }
  const previous = findRevision?.(definition.revisionId);
  if (previous && !isDeepStrictEqual(previous, definition)) {
    throw new Error("The revision UUID already identifies a different definition.");
  }
  return definition;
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
