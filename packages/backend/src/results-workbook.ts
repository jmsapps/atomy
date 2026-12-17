import { definitionToDraft, instructionRows, type CaseDefinition } from "@atomy/core";
import ExcelJS from "exceljs";
import { actualResultFor } from "./report-text.js";
import { TEMPLATE_HEADERS, type SourceSnapshot } from "./workbook.js";
import type { StoredRun } from "./workspace-store.js";

/** A case selected for the report, with whatever it came from and whatever it did. */
export interface ReportEntry {
  readonly definition: CaseDefinition;
  readonly source: SourceSnapshot | null;
  readonly run: StoredRun | null;
}

export interface ExportProblem {
  readonly tcid: string;
  readonly field: string;
  readonly reason: string;
}

/** The tab used for cases that never came from a workbook. */
export const AUTHORED_SHEET = "Cases";

/** DATA-01: Req ID is optional on a case, but required to export one to a workbook. */
export function validateForExport(entries: readonly ReportEntry[]): readonly ExportProblem[] {
  const problems: ExportProblem[] = [];
  for (const entry of entries) {
    if ((entry.definition.reqId ?? "").trim() === "") {
      problems.push({
        tcid: entry.definition.id,
        field: "Req ID",
        reason: `${entry.definition.id} has no Req ID, which a workbook row requires`,
      });
    }
    if (entry.definition.name.trim() === "") {
      problems.push({
        tcid: entry.definition.id,
        field: "Test case name",
        reason: `${entry.definition.id} has no title`,
      });
    }
  }
  return problems;
}

/** DOC-01: numbered multiline instructions for a case authored without a workbook. */
export function authoredSteps(definition: CaseDefinition): { steps: string; expected: string } {
  const rows = instructionRows(definitionToDraft(definition));
  const steps = rows.map((row) => `${row.number}. ${row.instruction}`).join("\n");
  const expected = rows
    .filter((row) => row.expected !== "")
    .map((row) => `${row.number}. ${row.expected}`)
    .join("\n");
  return { steps, expected };
}

interface PlannedRow {
  readonly sheet: string;
  readonly order: number;
  readonly values: readonly string[];
}

/**
 * LIB-05: group by source sheet in first-selection order, keeping each sheet's
 * original row order. Cases with no source sheet share one `Cases` tab.
 */
export function planRows(entries: readonly ReportEntry[]): readonly PlannedRow[] {
  const sheetOrder: string[] = [];
  const rows: PlannedRow[] = [];

  for (const [index, entry] of entries.entries()) {
    const sheet = entry.source?.sheet ?? AUTHORED_SHEET;
    if (!sheetOrder.includes(sheet)) sheetOrder.push(sheet);

    const imported = entry.source !== null;
    const authored = authoredSteps(entry.definition);
    const steps = imported ? (entry.source!.values[5] ?? "") : authored.steps;
    const expected = imported ? (entry.source!.values[6] ?? "") : authored.expected;

    rows.push({
      sheet,
      // Imported rows keep their workbook position; authored ones keep selection order.
      order: entry.source?.row ?? index,
      values: [
        entry.definition.id,
        entry.definition.reqId ?? "",
        entry.definition.name,
        entry.definition.description ?? "",
        (entry.definition.preconditions ?? []).join("\n"),
        steps,
        expected,
        entry.run === null
          ? "Not executed — this case was selected for the report but was not run"
          : actualResultFor(entry.run),
      ],
    });
  }

  return sheetOrder.flatMap((sheet) =>
    rows.filter((row) => row.sheet === sheet).sort((left, right) => left.order - right.order),
  );
}

export class ExportBlocked extends Error {
  readonly problems: readonly ExportProblem[];

  constructor(problems: readonly ExportProblem[]) {
    super(problems.map((problem) => `${problem.tcid} · ${problem.field}: ${problem.reason}`).join("\n"));
    this.name = "ExportBlocked";
    this.problems = problems;
  }
}

/**
 * LIB-05: write a fresh results workbook. Every cell is a literal string, so an
 * identifier keeps its leading zeros and formula-like text stays text.
 */
export async function writeResultsWorkbook(file: string, entries: readonly ReportEntry[]): Promise<void> {
  const problems = validateForExport(entries);
  if (problems.length > 0) throw new ExportBlocked(problems);

  const workbook = new ExcelJS.Workbook();
  const planned = planRows(entries);
  const sheets = new Map<string, ExcelJS.Worksheet>();

  for (const row of planned) {
    let sheet = sheets.get(row.sheet);
    if (sheet === undefined) {
      sheet = workbook.addWorksheet(row.sheet);
      sheet.addRow([...TEMPLATE_HEADERS]);
      // Every column is text: identifiers keep leading zeros, "=" stays a character.
      for (let column = 1; column <= TEMPLATE_HEADERS.length; column += 1) {
        sheet.getColumn(column).numFmt = "@";
      }
      sheets.set(row.sheet, sheet);
    }

    const added = sheet.addRow([]);
    for (const [index, value] of row.values.entries()) {
      const cell = added.getCell(index + 1);
      // Assigning a string never creates a formula; an object with `formula` would.
      cell.value = value;
      cell.numFmt = "@";
      cell.alignment = { wrapText: true, vertical: "top" };
    }
  }

  await workbook.xlsx.writeFile(file);
}
