import JSZip from "jszip";
import { readDefinitionWorkbook } from "./definition-workbook.js";
import type { GraphPackage } from "./graph-package.js";
import { confirmMigration, MigrationRefused, stageMigration } from "./migration.js";

export interface BundleFile {
  readonly graph: GraphPackage;
  readonly notes: readonly string[];
}

const NOT_A_BUNDLE = "This file is not an Atomy project bundle. Choose a file that ends in .atomy.";
const RESULTS_ONLY =
  "This is a spreadsheet, not a project bundle. Results downloaded from a run cannot be imported. Choose a file that ends in .atomy.";
const CONVERTED = "This file was made by an earlier version of Atomy. It was converted when it was opened.";

async function entriesOf(bytes: Buffer): Promise<ReadonlySet<string>> {
  try {
    return new Set(Object.keys((await JSZip.loadAsync(bytes)).files));
  } catch {
    throw new Error(NOT_A_BUNDLE);
  }
}

async function readWorkbook(bytes: Buffer, hasImage: (assetId: string, sha256: string) => boolean): Promise<BundleFile> {
  const reading = await readDefinitionWorkbook(bytes, hasImage);
  if (reading.ok) {
    const groups = new Map([...reading.placement].map(([revisionId, placed]) => [revisionId, placed.group]));
    return { graph: { ...reading.graph, groups }, notes: [CONVERTED, ...reading.notes] };
  }
  if (reading.problems.every((problem) => problem.column === "YAML" && problem.row === 1)) throw new Error(RESULTS_ONLY);
  throw new Error(
    reading.problems
      .map(({ sheet, row, path, reason }) => `${[sheet, row === null ? null : `row ${row}`, path].filter(Boolean).join(", ")}: ${reason}`)
      .join("\n"),
  );
}

export async function readBundleFile(
  bytes: Buffer,
  hasImage: (assetId: string, sha256: string) => boolean = () => false,
): Promise<BundleFile> {
  const entries = await entriesOf(bytes);
  if (entries.has("[Content_Types].xml")) return readWorkbook(bytes, hasImage);
  if (!entries.has("manifest.json")) throw new Error(NOT_A_BUNDLE);
  const staged = await stageMigration(bytes);
  if (!staged.summary.ok) throw new MigrationRefused(staged.summary.problems);
  return { graph: confirmMigration(staged), notes: staged.summary.steps.length === 0 ? [] : [CONVERTED] };
}
