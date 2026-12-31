import ExcelJS from "exceljs";
import { readWorkbook, snapshotOf, TEMPLATE_HEADERS, type WorkspaceStore } from "@atomy/backend";
import { randomUUID } from "node:crypto";

export interface SheetSpec {
  readonly name: string;
  /** Row values in template order; a short row is padded with blanks. */
  readonly rows: readonly (readonly string[])[];
  /** Replace the header row entirely, to exercise header errors. */
  readonly headers?: readonly string[];
  /** Put a formula in one cell: [rowIndex (0-based data row), column, formula]. */
  readonly formulaAt?: readonly [number, number, string];
}

/** Build a workbook on disk from synthetic rows. No real customer data is involved. */
export async function writeWorkbook(file: string, sheets: readonly SheetSpec[]): Promise<string> {
  const workbook = new ExcelJS.Workbook();
  for (const spec of sheets) {
    const sheet = workbook.addWorksheet(spec.name);
    sheet.addRow([...(spec.headers ?? TEMPLATE_HEADERS)]);
    for (const row of spec.rows) {
      const padded = [...row];
      while (padded.length < TEMPLATE_HEADERS.length) padded.push("");
      sheet.addRow(padded);
    }
    if (spec.formulaAt !== undefined) {
      const [dataRow, column, formula] = spec.formulaAt;
      sheet.getRow(dataRow + 2).getCell(column + 1).value = { formula, result: "computed" };
    }
    // Identifiers keep their displayed spelling, including leading zeros.
    sheet.getColumn(1).numFmt = "@";
  }
  await workbook.xlsx.writeFile(file);
  return file;
}

export const MULTILINE_STEPS = [
  "1. Open the sign-in page.",
  "2. Enter the test account.",
  "3. Select Sign in.",
].join("\n");

/** The practice workbook: an E2E tab and a Login tab, in that order. */
export const PRACTICE_SHEETS: readonly SheetSpec[] = [
  {
    name: "E2E",
    rows: [
      [
        "0007",
        "DRS-1041",
        "Customer search and edit",
        "A seeded customer can be found and amended.",
        "An active test account is available.",
        ["1. Sign in.", "2. Open Customers.", "3. Find the customer and save a change."].join("\n"),
        "The change is saved and shown on the record.",
        "",
      ],
      [
        "0008",
        "DRS-1042",
        "Customer search rejects a bad value",
        "",
        "",
        "1. Open a customer.\n2. Clear the name and save.",
        "The form reports that the name is required.",
        "",
      ],
    ],
  },
  {
    name: "Login",
    rows: [
      [
        "LOGIN-001",
        "DRS-2001",
        "Successful login",
        "The documented practice account signs in.",
        "An active test account is available.",
        MULTILINE_STEPS,
        "The dashboard is shown.",
        "",
      ],
    ],
  },
];

export async function seedPracticeCases(store: WorkspaceStore, workspaceId: string, file: string): Promise<void> {
  const groups = new Map<string, string>();
  for (const row of (await readWorkbook(file)).rows) {
    const uuid = store.createCase(workspaceId, row.tcid, row.name);
    store.saveSnapshot(uuid, {
      schemaVersion: 1,
      kind: "case",
      uuid,
      id: row.tcid,
      name: row.name,
      revisionId: randomUUID(),
      reqId: row.reqId,
      ...(row.description === "" ? {} : { description: row.description }),
      ...(row.precondition === "" ? {} : { preconditions: [row.precondition] }),
      sections: [{ id: "imported", name: "Imported steps", steps: [
        { id: "manual-1", kind: "manual", enabled: true, description: row.steps, expected: row.expected },
      ] }],
    });
    groups.set(row.sheet, groups.get(row.sheet) ?? store.createGroup(workspaceId, row.sheet));
    store.moveCase(workspaceId, uuid, groups.get(row.sheet)!);
    store.setSourceSnapshot(uuid, JSON.stringify(snapshotOf(row)));
  }
}
