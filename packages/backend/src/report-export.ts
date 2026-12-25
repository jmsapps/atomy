import { copyFile, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { basename, join } from "node:path";
import { slugify } from "@atomy/core";
import { renderInstructions, renderResults, type CaseContext, type EvidenceLink } from "./report-documents.js";
import { caseFolder, relativeCasePath } from "./report-text.js";
import { writeResultsWorkbook } from "./results-workbook.js";
import type { ReportCase } from "./report-selection.js";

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

async function newFolder(destination: string, name: string): Promise<string> {
  await mkdir(destination, { recursive: true });
  for (let suffix = 1; ; suffix += 1) {
    const folder = join(destination, suffix === 1 ? name : `${name}-${suffix}`);
    if (existsSync(folder)) continue;
    await mkdir(folder);
    return folder;
  }
}

/**
 * REPORT-02: write one reviewed folder per export.
 *
 * Every selected case gets a folder — including the ones that failed or never ran —
 * with its instructions, its results and its images. All links are relative, so the
 * folder still works after it is moved.
 */
export async function exportRunFolder(
  selections: readonly ReportCase[],
  options: ExportOptions,
): Promise<ExportResult> {
  const folder = await newFolder(options.destination, `QA-Report-${options.runId}`);

  const taken = new Set<string>();
  const cases: { tcid: string; folder: string; images: number }[] = [];

  for (const [index, selection] of selections.entries()) {
    const { definition } = selection;
    const relative = caseFolder(selection.groupName, definition.id, taken);
    taken.add(relative);

    const caseDirectory = join(folder, relative);
    await mkdir(caseDirectory, { recursive: true });

    const context: CaseContext = {
      tcid: definition.id,
      revisionNumber: selection.revisionNumber,
      revisionId: definition.revisionId,
      profile: options.profile ?? "desktop",
      environmentLabel: selection.runs[0]?.environmentLabel ?? options.environmentLabel ?? "Local",
      datasetLabel: null,
    };

    let images = 0;
    const documents: string[] = [];
    for (const run of selection.runs.length === 0 ? [null] : selection.runs) {
      const evidence: EvidenceLink[] = [];
      for (const step of run?.steps ?? []) {
        if (!step.instruction.startsWith("Capture") && step.evidencePath === undefined) continue;
        const source = step.evidencePath;
        if (source === undefined || !existsSync(source)) {
          evidence.push({
            occurrence: step.occurrence,
            stepId: step.stepId,
            path: null,
            reason: source === undefined ? (step.reason ?? "no image was captured") : "the image is no longer available",
          });
          continue;
        }
        images += 1;
        const label = slugify([run!.datasetRowId, step.stepId].filter(Boolean).join("-"), "image");
        const name = `${String(images).padStart(2, "0")}-${label}.png`;
        await mkdir(join(caseDirectory, "Screenshots"), { recursive: true });
        await copyFile(source, join(caseDirectory, "Screenshots", name));
        evidence.push({ occurrence: step.occurrence, stepId: step.stepId, path: `Screenshots/${name}`, reason: null });
      }
      documents.push(renderResults(definition, run, context, evidence));
    }

    await writeFile(
      join(caseDirectory, "Instructions.md"),
      renderInstructions(definition, context, { resolveBlock: selection.resolveBlock, dataset: selection.dataset }),
      "utf8",
    );
    await writeFile(join(caseDirectory, "Results.md"), documents.join("\n"), "utf8");

    cases.push({ tcid: definition.id, folder: relative, images });
    options.onProgress?.(index + 1, selections.length, definition.id);
  }

  const workbook = join(folder, "Test-Results.xlsx");
  await writeResultsWorkbook(
    workbook,
    selections.map((selection, index) => ({ ...selection, resultsPath: relativeCasePath(cases[index]!.folder) })),
    options.secrets,
  );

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
