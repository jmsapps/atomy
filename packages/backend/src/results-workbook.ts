import { writeFile } from "node:fs/promises";
import { writeCaseWorkbook } from "./definition-workbook.js";
import { actualResultForRows } from "./report-text.js";
import type { ReportCase } from "./report-selection.js";

/** XLSX-01: a report is the definition workbook of the frozen revisions, with what each did. */
export async function writeResultsWorkbook(
  file: string,
  cases: readonly (ReportCase & { readonly resultsPath?: string })[],
  secrets: readonly string[] = [],
): Promise<void> {
  await writeFile(file, await writeCaseWorkbook(
    cases.map((entry) => ({
      ...entry,
      actualResult: [
        actualResultForRows(entry.runs),
        ...(entry.resultsPath === undefined ? [] : [`see ${entry.resultsPath}`]),
      ].join("; "),
    })),
    secrets,
  ));
}
