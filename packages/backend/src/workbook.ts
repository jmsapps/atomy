import ExcelJS from "exceljs";

/** LIB-02: the exact eight headers, in this order, in row 1. */
export const TEMPLATE_HEADERS = [
  "TCID",
  "Req ID",
  "Test case name",
  "Description",
  "Pre-condition",
  "Test steps",
  "Expected",
  "Actual Result",
] as const;

export const REQUIRED_COLUMNS = [
  "TCID",
  "Req ID",
  "Test case name",
  "Test steps",
  "Expected",
] as const;

export interface WorkbookRow {
  readonly sheet: string;
  readonly sheetIndex: number;
  readonly row: number;
  readonly tcid: string;
  readonly reqId: string;
  readonly name: string;
  readonly description: string;
  readonly precondition: string;
  readonly steps: string;
  readonly expected: string;
  /** LIB-02: required column, may be blank on input, prior observations ignored. */
  readonly actualResult: string;
}

export interface WorkbookProblem {
  readonly sheet: string;
  readonly row: number | null;
  readonly column: string | null;
  readonly reason: string;
}

export interface SheetSummary {
  readonly name: string;
  readonly index: number;
  readonly rowCount: number;
  readonly included: boolean;
  readonly reason: string | null;
}

export interface WorkbookReading {
  readonly sheets: readonly SheetSummary[];
  readonly rows: readonly WorkbookRow[];
  readonly problems: readonly WorkbookProblem[];
  readonly ok: boolean;
}

function displayed(cell: ExcelJS.Cell): string {
  const value = cell.value;
  if (value === null || value === undefined) return "";
  if (typeof value === "object" && "richText" in value) {
    return (value.richText as { text: string }[]).map((part) => part.text).join("");
  }
  // LIB-03: identifiers are read as displayed text, preserving leading zeros.
  return String(cell.text ?? "").replace(/\r\n/g, "\n");
}

function hasFormula(cell: ExcelJS.Cell): boolean {
  const value = cell.value as { formula?: unknown; sharedFormula?: unknown } | null;
  if (value === null || typeof value !== "object") return false;
  return value.formula !== undefined || value.sharedFormula !== undefined;
}

function headerProblem(sheet: ExcelJS.Worksheet): string | null {
  const header = sheet.getRow(1);
  for (const [index, expected] of TEMPLATE_HEADERS.entries()) {
    const actual = displayed(header.getCell(index + 1)).trim();
    if (actual !== expected) {
      return `column ${index + 1} should be “${expected}” but reads “${actual}”`;
    }
  }
  return null;
}

/**
 * LIB-02 / LIB-03: read the fixed template.
 *
 * Nothing is evaluated: formulas are rejected rather than computed, and every value
 * is taken as the text the workbook displays.
 */
export async function readWorkbook(file: string): Promise<WorkbookReading> {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(file);

  const sheets: SheetSummary[] = [];
  const rows: WorkbookRow[] = [];
  const problems: WorkbookProblem[] = [];
  const seenTcids = new Map<string, { sheet: string; row: number }>();

  // Worksheets are processed in tab order.
  workbook.eachSheet((sheet, id) => {
    const index = id - 1;
    const headerIssue = headerProblem(sheet);
    if (headerIssue !== null) {
      sheets.push({ name: sheet.name, index, rowCount: 0, included: false, reason: headerIssue });
      problems.push({ sheet: sheet.name, row: 1, column: null, reason: headerIssue });
      return;
    }

    let counted = 0;
    for (let rowNumber = 2; rowNumber <= sheet.rowCount; rowNumber += 1) {
      const row = sheet.getRow(rowNumber);
      const values = TEMPLATE_HEADERS.map((_, column) => displayed(row.getCell(column + 1)));
      // LIB-03: empty rows are ignored.
      if (values.every((value) => value.trim() === "")) continue;
      counted += 1;

      let rejected = false;
      for (const [column, header] of TEMPLATE_HEADERS.entries()) {
        if (hasFormula(row.getCell(column + 1))) {
          problems.push({
            sheet: sheet.name,
            row: rowNumber,
            column: header,
            reason: "a formula is not allowed in an imported field",
          });
          rejected = true;
        }
      }

      for (const header of REQUIRED_COLUMNS) {
        const value = values[TEMPLATE_HEADERS.indexOf(header)] ?? "";
        if (value.trim() === "") {
          problems.push({
            sheet: sheet.name,
            row: rowNumber,
            column: header,
            reason: `${header} is required`,
          });
          rejected = true;
        }
      }

      const tcid = (values[0] ?? "").trim();
      if (tcid !== "") {
        const earlier = seenTcids.get(tcid);
        if (earlier !== undefined) {
          problems.push({
            sheet: sheet.name,
            row: rowNumber,
            column: "TCID",
            reason: `${tcid} already appears on ${earlier.sheet} row ${earlier.row}`,
          });
          rejected = true;
        } else {
          seenTcids.set(tcid, { sheet: sheet.name, row: rowNumber });
        }
      }

      if (rejected) continue;

      rows.push({
        sheet: sheet.name,
        sheetIndex: index,
        row: rowNumber,
        tcid,
        reqId: values[1] ?? "",
        name: values[2] ?? "",
        description: values[3] ?? "",
        precondition: values[4] ?? "",
        steps: values[5] ?? "",
        expected: values[6] ?? "",
        // LIB-02: prior observations are ignored on import.
        actualResult: "",
      });
    }

    sheets.push({ name: sheet.name, index, rowCount: counted, included: true, reason: null });
  });

  if (!sheets.some((sheet) => sheet.included)) {
    problems.push({
      sheet: "(workbook)",
      row: null,
      column: null,
      reason: "no worksheet matches the required template",
    });
  }

  return { sheets, rows, problems, ok: problems.length === 0 };
}

/** LIB-04: the source snapshot compared on reimport — the first seven values and the tab. */
export interface SourceSnapshot {
  readonly sheet: string;
  readonly sheetIndex: number;
  readonly row: number;
  readonly values: readonly string[];
}

export function snapshotOf(row: WorkbookRow): SourceSnapshot {
  return {
    sheet: row.sheet,
    sheetIndex: row.sheetIndex,
    row: row.row,
    // Actual Result is deliberately excluded: changing it alone is not a change.
    values: [row.tcid, row.reqId, row.name, row.description, row.precondition, row.steps, row.expected],
  };
}

export function sameSource(left: SourceSnapshot, right: SourceSnapshot): boolean {
  return (
    left.sheet === right.sheet &&
    left.values.length === right.values.length &&
    left.values.every((value, index) => value === right.values[index])
  );
}
