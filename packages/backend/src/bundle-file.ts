import JSZip from "jszip";
import { PACKAGE_FORMAT } from "@atomy/core";
import { readGraphPackage, type GraphPackage } from "./graph-package.js";

export interface BundleFile {
  readonly graph: GraphPackage;
}

const NOT_A_BUNDLE = "This file is not an Atomy project bundle. Choose a file that ends in .atomy.";
const SPREADSHEET =
  "This is a spreadsheet, not a project bundle. Results downloaded from a run cannot be imported. Choose a file that ends in .atomy.";
const EARLIER = "This bundle was made by an earlier Atomy, and this version cannot open it. Ask for a new export.";
const NEWER = "This bundle was made by a newer Atomy. Update Atomy to open it.";

async function archiveOf(bytes: Buffer): Promise<JSZip> {
  try {
    return await JSZip.loadAsync(bytes);
  } catch {
    throw new Error(NOT_A_BUNDLE);
  }
}

async function formatOf(manifest: JSZip.JSZipObject): Promise<unknown> {
  try {
    return (JSON.parse(await manifest.async("string")) as { formatVersion?: unknown } | null)?.formatVersion;
  } catch {
    throw new Error(NOT_A_BUNDLE);
  }
}

export async function readBundleFile(bytes: Buffer): Promise<BundleFile> {
  const archive = await archiveOf(bytes);
  if (archive.file("[Content_Types].xml") !== null) throw new Error(SPREADSHEET);
  const manifest = archive.file("manifest.json");
  if (manifest === null) throw new Error(NOT_A_BUNDLE);
  const format = await formatOf(manifest);
  if (typeof format !== "number") throw new Error(NOT_A_BUNDLE);
  if (format < PACKAGE_FORMAT) throw new Error(EARLIER);
  if (format > PACKAGE_FORMAT) throw new Error(NEWER);
  return { graph: await readGraphPackage(bytes) };
}
