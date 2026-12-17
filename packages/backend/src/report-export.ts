import { copyFile, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import type { CaseDefinition } from "@atomy/core";
import { renderInstructions, renderResults, type CaseContext, type EvidenceLink } from "./report-documents.js";
import { actualResultFor, caseFolder } from "./report-text.js";
import { writeResultsWorkbook, type ReportEntry } from "./results-workbook.js";
import type { SourceSnapshot } from "./workbook.js";
import type { StoredRun } from "./workspace-store.js";

export interface ExportSelection {
  readonly definition: CaseDefinition;
  readonly source: SourceSnapshot | null;
  readonly run: StoredRun | null;
  readonly revisionNumber: number | null;
}

export interface ExportResult {
  readonly folder: string;
  readonly workbook: string;
  readonly cases: readonly { tcid: string; folder: string; images: number }[];
  /** Values that must not appear anywhere in the folder. */
  readonly redactionChecked: boolean;
}

export interface ExportOptions {
  readonly destination: string;
  readonly runId: string;
  readonly profile?: string;
  readonly environmentLabel?: string;
  /** OPS-01: session values, verified absent from everything written. */
  readonly secrets?: readonly string[];
  onProgress?(done: number, total: number, tcid: string): void;
}

async function filesUnder(directory: string): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) found.push(...(await filesUnder(path)));
    else found.push(path);
  }
  return found;
}

/**
 * REPORT-02: write one reviewed folder per run.
 *
 * Every selected case gets a folder — including the ones that failed or never ran —
 * with its instructions, its results and its images. All links are relative, so the
 * folder still works after it is moved.
 */
export async function exportRunFolder(
  selections: readonly ExportSelection[],
  options: ExportOptions,
): Promise<ExportResult> {
  const folder = join(options.destination, `QA-Report-${options.runId}`);
  await mkdir(folder, { recursive: true });

  const taken = new Set<string>();
  const cases: { tcid: string; folder: string; images: number }[] = [];

  for (const [index, selection] of selections.entries()) {
    const sheet = selection.source?.sheet ?? "Cases";
    const relative = caseFolder(sheet, selection.definition.id, taken);
    taken.add(relative);

    const caseDirectory = join(folder, relative);
    await mkdir(caseDirectory, { recursive: true });

    const context: CaseContext = {
      tcid: selection.definition.id,
      revisionNumber: selection.revisionNumber,
      revisionId: selection.run?.revisionId ?? selection.definition.revisionId,
      profile: options.profile ?? "desktop",
      environmentLabel: selection.run?.environmentLabel ?? options.environmentLabel ?? "Local",
      datasetLabel: null,
    };

    // Copy each captured image beside its case, and link it relatively.
    const evidence: EvidenceLink[] = [];
    let images = 0;
    for (const step of selection.run?.steps ?? []) {
      if (step.instruction.startsWith("Capture") || step.evidencePath !== undefined) {
        if (step.evidencePath === undefined) {
          evidence.push({
            stepId: step.stepId,
            path: null,
            reason: step.reason ?? "no image was captured",
          });
          continue;
        }
        images += 1;
        const name = `${String(images).padStart(2, "0")}-${basename(step.evidencePath)}`;
        await mkdir(join(caseDirectory, "Screenshots"), { recursive: true });
        await copyFile(step.evidencePath, join(caseDirectory, "Screenshots", name));
        evidence.push({ stepId: step.stepId, path: `Screenshots/${name}`, reason: null });
      }
    }

    await writeFile(
      join(caseDirectory, "Instructions.md"),
      renderInstructions(selection.definition, context),
      "utf8",
    );
    await writeFile(
      join(caseDirectory, "Results.md"),
      renderResults(selection.definition, selection.run, context, evidence),
      "utf8",
    );

    cases.push({ tcid: selection.definition.id, folder: relative, images });
    options.onProgress?.(index + 1, selections.length, selection.definition.id);
  }

  // LIB-05: one fresh workbook, with the relative case path in Actual Result.
  const entries: ReportEntry[] = selections.map((selection) => {
    const row = cases.find((entry) => entry.tcid === selection.definition.id);
    if (selection.run === null) return { ...selection, run: null };
    return {
      definition: selection.definition,
      source: selection.source,
      run: {
        ...selection.run,
        reason:
          row === undefined
            ? selection.run.reason
            : `${actualResultFor(selection.run).replace(/^[^—]*— ?/, "")}; see ${row.folder}/Results.md`,
      },
    };
  });
  const workbook = join(folder, "Test-Results.xlsx");
  await writeResultsWorkbook(workbook, entries);

  // OPS-01: nothing written may carry a session value.
  const secrets = (options.secrets ?? []).filter((secret) => secret !== "");
  if (secrets.length > 0) {
    for (const file of await filesUnder(folder)) {
      const bytes = await readFile(file);
      for (const secret of secrets) {
        if (bytes.includes(Buffer.from(secret))) {
          throw new Error(`Export aborted: ${basename(file)} contains a session value.`);
        }
      }
    }
  }

  return { folder, workbook, cases, redactionChecked: secrets.length > 0 };
}
