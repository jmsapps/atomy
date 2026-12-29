import yauzl, { type Entry, type ZipFile } from "yauzl";

export type StagedFiles = Map<string, Buffer>;

const MAX_ENTRIES = 20_000;
/** One folder of known names, then a flat file. No traversal, no absolutes, no links. */
const SAFE_PATH = /^(manifest\.json|(cases|blocks|datasets|suites)\/[0-9a-zA-Z._-]{1,80}\.yaml|assets\/[0-9a-zA-Z._-]{1,80}\.png)$/;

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
      if (error || !stream) {
        reject(error ?? new Error("Cannot read ZIP payload."));
        return;
      }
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

/**
 * IMP-01: stage an archive in memory before anything is interpreted. Only the
 * allowlisted shapes are accepted, every entry must be a regular file inside its
 * declared size, and the whole archive is bounded.
 */
export async function openPackage(
  bytes: Buffer,
  maxEntryBytes: number,
  maxTotalBytes: number,
): Promise<StagedFiles> {
  if (bytes.length > maxTotalBytes) throw new Error("ZIP exceeds the upload size limit.");
  const zip = await openArchive(bytes);
  try {
    return await new Promise<StagedFiles>((resolve, reject) => {
      const files: StagedFiles = new Map();
      let expanded = 0;
      zip.once("error", reject);
      zip.once("end", () => resolve(files));
      zip.on("entry", (entry: Entry) => {
        const name = entry.fileName;
        const mode = (entry.externalFileAttributes >>> 16) & 0xf000;

        if (files.size >= MAX_ENTRIES) {
          reject(new Error("ZIP contains more entries than a package can hold."));
        } else if (!SAFE_PATH.test(name) || files.has(name)) {
          reject(new Error(`Unexpected or duplicate ZIP path: ${name}`));
        } else if (mode !== 0 && mode !== 0x8000) {
          reject(new Error("ZIP entries must be regular files."));
        } else if (entry.uncompressedSize > maxEntryBytes) {
          reject(new Error("ZIP entry exceeds the expanded size limit."));
        } else {
          void readEntry(zip, entry, maxEntryBytes).then((content) => {
            expanded += content.length;
            if (expanded > maxTotalBytes) {
              reject(new Error("Expanded ZIP exceeds the total size limit."));
              return;
            }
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
