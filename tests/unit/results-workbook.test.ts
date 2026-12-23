import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ExcelJS from "exceljs";
import { randomUUID } from "node:crypto";
import {
  AUTHORED_SHEET,
  DEFINITION_HEADERS,
  WorkspaceStore,
  writeDefinitionWorkbook,
  ExportBlocked,
  readWorkbook,
  TEMPLATE_HEADERS,
  validateForExport,
  writeResultsWorkbook,
  type ReportEntry,
  type StoredRun,
} from "@atomy/backend";
import type { CaseDefinition } from "@atomy/core";
import { PRACTICE_SHEETS, writeWorkbook } from "../support/workbooks.js";

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "atomy-results-"));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function definition(id: string, over: Partial<CaseDefinition> = {}): CaseDefinition {
  return {
    schemaVersion: 1,
    kind: "case",
    uuid: `uuid-${id}`,
    id,
    name: `Case ${id}`,
    revisionId: `rev-${id}`,
    reqId: `DRS-${id}`,
    sections: [
      {
        id: "only",
        name: "Only",
        steps: [
          { id: "open", kind: "action", enabled: true, action: "goto", value: "/login" },
          {
            id: "heading",
            kind: "assert",
            enabled: true,
            target: { role: "heading", name: "Dashboard" },
            property: "visibility",
            operator: "visible",
          },
        ],
      },
    ],
    ...over,
  };
}

function passed(tcid: string): StoredRun {
  return {
    runId: `run-${tcid}`,
    caseUuid: `uuid-${tcid}`,
    revisionId: `rev-${tcid}`,
    tcid,
    caseName: `Case ${tcid}`,
    environmentLabel: "Practice",
    baseUrl: "http://127.0.0.1:5174",
    startedAt: "2026-12-17T10:00:00.000Z",
    durationMs: 100,
    outcome: "passed",
    reason: null,
    stale: false,
    steps: [
      { occurrence: "a", stepId: "open", instruction: "Open /login.", status: "passed", durationMs: 10 },
      {
        occurrence: "b",
        stepId: "heading",
        instruction: "Check the heading.",
        status: "passed",
        expected: "visible",
        observed: "visible",
        durationMs: 20,
      },
    ],
  };
}

async function reopen(file: string) {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(file);
  return workbook;
}

describe("results workbook (LIB-05, ST-11.3)", () => {
  it("writes the eight headers and one row per TCID, in tab and row order", async () => {
    const source = await readWorkbook(await writeWorkbook(join(root, "in.xlsx"), PRACTICE_SHEETS));
    const entries: ReportEntry[] = source.rows.map((row) => ({
      definition: definition(row.tcid, { reqId: row.reqId, name: row.name }),
      source: {
        sheet: row.sheet,
        sheetIndex: row.sheetIndex,
        row: row.row,
        values: [row.tcid, row.reqId, row.name, row.description, row.precondition, row.steps, row.expected],
      },
      run: passed(row.tcid),
    }));

    const out = join(root, "Test-Results.xlsx");
    await writeResultsWorkbook(out, entries);
    const workbook = await reopen(out);

    expect(workbook.worksheets.map((sheet) => sheet.name)).toEqual(["E2E", "Login"]);
    const e2e = workbook.getWorksheet("E2E")!;
    expect(e2e.getRow(1).values).toEqual([undefined, ...TEMPLATE_HEADERS]);
    expect(e2e.getRow(2).getCell(1).text).toBe("0007");
    expect(e2e.getRow(3).getCell(1).text).toBe("0008");
    expect(workbook.getWorksheet("Login")!.getRow(2).getCell(1).text).toBe("LOGIN-001");
    // One row per case, plus the header.
    expect(e2e.rowCount).toBe(3);
  });

  it("keeps an identifier as text, with its leading zeros", async () => {
    const entries: ReportEntry[] = [
      {
        definition: definition("0007"),
        source: { sheet: "E2E", sheetIndex: 0, row: 2, values: ["0007", "DRS-1", "A case", "", "", "Do it.", "It works."] },
        run: passed("0007"),
      },
    ];
    const out = join(root, "Test-Results.xlsx");
    await writeResultsWorkbook(out, entries);

    const cell = (await reopen(out)).getWorksheet("E2E")!.getRow(2).getCell(1);
    expect(cell.text).toBe("0007");
    expect(typeof cell.value).toBe("string");
  });

  it("writes formula-like text literally rather than as a formula", async () => {
    const entries: ReportEntry[] = [
      {
        definition: definition("0007", { description: "=SUM(A1:A2) must be shown literally" }),
        source: {
          sheet: "E2E",
          sheetIndex: 0,
          row: 2,
          values: ["0007", "DRS-1", "A case", "", "", "=1+1", "+ALSO(formula-like)"],
        },
        run: passed("0007"),
      },
    ];
    const out = join(root, "Test-Results.xlsx");
    await writeResultsWorkbook(out, entries);

    const row = (await reopen(out)).getWorksheet("E2E")!.getRow(2);
    for (const column of [4, 6, 7]) {
      const cell = row.getCell(column);
      expect(typeof cell.value).toBe("string");
      expect((cell.value as { formula?: string }).formula).toBeUndefined();
    }
    expect(row.getCell(6).text).toBe("=1+1");
    expect(row.getCell(7).text).toBe("+ALSO(formula-like)");
    expect(row.getCell(4).text).toContain("=SUM(A1:A2)");
  });

  it("preserves the imported wording rather than regenerating it", async () => {
    const entries: ReportEntry[] = [
      {
        definition: definition("LOGIN-001"),
        source: {
          sheet: "Login",
          sheetIndex: 1,
          row: 2,
          values: [
            "LOGIN-001",
            "DRS-2001",
            "Successful login",
            "",
            "",
            "1. Open the sign-in page.\n2. Select Sign in.",
            "The dashboard is shown.",
          ],
        },
        run: passed("LOGIN-001"),
      },
    ];
    const out = join(root, "Test-Results.xlsx");
    await writeResultsWorkbook(out, entries);

    const row = (await reopen(out)).getWorksheet("Login")!.getRow(2);
    expect(row.getCell(6).text).toBe("1. Open the sign-in page.\n2. Select Sign in.");
    expect(row.getCell(7).text).toBe("The dashboard is shown.");
  });

  it("generates numbered wording for a case authored without a workbook", async () => {
    const entries: ReportEntry[] = [
      { definition: definition("NEW-001"), source: null, run: passed("NEW-001") },
    ];
    const out = join(root, "Test-Results.xlsx");
    await writeResultsWorkbook(out, entries);

    const workbook = await reopen(out);
    expect(workbook.worksheets.map((sheet) => sheet.name)).toEqual([AUTHORED_SHEET]);
    const row = workbook.getWorksheet(AUTHORED_SHEET)!.getRow(2);
    expect(row.getCell(6).text).toBe("1. Open /login.\n2. Check that the heading “Dashboard” is visible.");
    expect(row.getCell(7).text).toContain("2. The element is visible.");
  });

  it("puts imported and authored cases on their own tabs, in selection order", async () => {
    const entries: ReportEntry[] = [
      {
        definition: definition("LOGIN-001"),
        source: { sheet: "Login", sheetIndex: 1, row: 2, values: ["LOGIN-001", "DRS-2", "L", "", "", "s", "e"] },
        run: passed("LOGIN-001"),
      },
      { definition: definition("NEW-001"), source: null, run: passed("NEW-001") },
      {
        definition: definition("0007"),
        source: { sheet: "E2E", sheetIndex: 0, row: 2, values: ["0007", "DRS-1", "E", "", "", "s", "e"] },
        run: passed("0007"),
      },
    ];
    const out = join(root, "Test-Results.xlsx");
    await writeResultsWorkbook(out, entries);

    // First selection order decides the tabs.
    expect((await reopen(out)).worksheets.map((sheet) => sheet.name)).toEqual([
      "Login",
      AUTHORED_SHEET,
      "E2E",
    ]);
  });

  it("writes the observed outcome, including for a case that never ran", async () => {
    const entries: ReportEntry[] = [
      { definition: definition("NEW-001"), source: null, run: passed("NEW-001") },
      { definition: definition("NEW-002"), source: null, run: null },
    ];
    const out = join(root, "Test-Results.xlsx");
    await writeResultsWorkbook(out, entries);

    const sheet = (await reopen(out)).getWorksheet(AUTHORED_SHEET)!;
    expect(sheet.getRow(2).getCell(8).text).toContain("Passed");
    expect(sheet.getRow(3).getCell(8).text).toContain("Not executed");
  });

  it("refuses to export a case with no Req ID, naming the field", async () => {
    const entries: ReportEntry[] = [
      { definition: definition("NEW-001", { reqId: "" }), source: null, run: passed("NEW-001") },
    ];
    expect(validateForExport(entries)[0]).toEqual({
      tcid: "NEW-001",
      field: "Req ID",
      reason: "NEW-001 has no Req ID, which a workbook row requires",
    });
    await expect(writeResultsWorkbook(join(root, "out.xlsx"), entries)).rejects.toBeInstanceOf(
      ExportBlocked,
    );
  });

  it("leaves the source workbook byte-identical", async () => {
    const input = await writeWorkbook(join(root, "in.xlsx"), PRACTICE_SHEETS);
    const before = readFileSync(input);
    const source = await readWorkbook(input);

    await writeResultsWorkbook(
      join(root, "Test-Results.xlsx"),
      source.rows.map((row) => ({
        definition: definition(row.tcid, { reqId: row.reqId, name: row.name }),
        source: {
          sheet: row.sheet,
          sheetIndex: row.sheetIndex,
          row: row.row,
          values: [row.tcid, row.reqId, row.name, row.description, row.precondition, row.steps, row.expected],
        },
        run: passed(row.tcid),
      })),
    );

    expect(readFileSync(input).equals(before)).toBe(true);
  });

  it("the written workbook reads back through the same template reader", async () => {
    const entries: ReportEntry[] = [
      { definition: definition("NEW-001"), source: null, run: passed("NEW-001") },
    ];
    const out = join(root, "Test-Results.xlsx");
    await writeResultsWorkbook(out, entries);

    const reading = await readWorkbook(out);
    expect(reading.sheets[0]?.included).toBe(true);
    expect(reading.rows.map((row) => row.tcid)).toEqual(["NEW-001"]);
  });
});

describe("definition workbook (XLSX-01, ST-17.1)", () => {
  let store: WorkspaceStore;
  let workspaceId: string;

  beforeEach(() => {
    store = new WorkspaceStore(":memory:");
    workspaceId = store.createWorkspace("Practice").id;
  });

  afterEach(() => store.close());

  async function exported(): Promise<ExcelJS.Workbook> {
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load((await writeDefinitionWorkbook(store, workspaceId)) as unknown as ArrayBuffer);
    return workbook;
  }

  function save(tcid: string, over: Partial<CaseDefinition> = {}): string {
    const uuid = store.createCase(workspaceId, tcid, `Case ${tcid}`);
    const { reqId: _reqId, ...base } = definition(tcid);
    store.saveSnapshot(uuid, { ...base, uuid, revisionId: randomUUID(), ...over });
    return uuid;
  }

  const assert = (id: string, name: string) => ({ id, kind: "assert" as const, enabled: true,
    property: "visibility" as const, operator: "visible" as const, target: { role: "heading", name } });

  it("writes nine literal columns, one sheet per group, with linked numbers and no private detail", async () => {
    const group = store.createGroup(workspaceId, "Login: smoke");
    const login = save("0007", {
      description: "=SUM(A1:A2)",
      preconditions: ["Account exists.", "Signed out."],
      sections: [{ id: "main", name: "Main",
        steps: [
          { id: "open", kind: "action", enabled: true, action: "goto", value: "/login", pauseBefore: true },
          assert("heading", "Sign in"),
          { id: "skipped", kind: "action", enabled: false, action: "click", target: { role: "button", name: "Old" } },
          assert("landed", "Dashboard"),
        ],
        instructions: [
          { id: "first", text: "Open the login page.", operationIds: ["open", "heading"] },
          { id: "second", operationIds: ["skipped"] },
          { id: "third", text: "Sign in.", expectedResult: "The dashboard opens.", operationIds: ["landed"] },
        ],
      }],
    });
    store.moveCase(workspaceId, login, group);
    save("0008");

    const workbook = await exported();
    expect(workbook.worksheets.map((sheet) => sheet.name)).toEqual(["Login  smoke", "Ungrouped"]);
    const sheet = workbook.worksheets[0]!;
    expect((sheet.getRow(1).values as unknown[]).slice(1)).toEqual([...DEFINITION_HEADERS]);
    const cell = (column: number) => sheet.getRow(2).getCell(column).value as string;
    expect([cell(1), cell(2), cell(4), cell(5), cell(8)]).toEqual(["0007", "", "=SUM(A1:A2)", "Account exists.\nSigned out.", "Not executed"]);
    expect(cell(6)).toBe("1. Open the login page.\n3. Sign in.");
    expect(cell(7)).toBe("1. The element is visible.\n3. The dashboard opens.");
    expect(cell(9)).toContain("instruction: Open the login page.");
    expect(cell(9)).toContain('name: "Login: smoke"');
  });

  it("nests a multi-step block, repeats rows by key and keeps a one-step block unrepeated", async () => {
    const blockUuid = store.createBlock(workspaceId, "BLK-LOGIN", "Sign in");
    const block = store.saveBlock(blockUuid, {
      schemaVersion: 2, kind: "block", uuid: blockUuid, id: "BLK-LOGIN", name: "Sign in", revisionId: randomUUID(), inputs: [],
      steps: [assert("a", "Email"), assert("b", "Password")],
    });
    const tableUuid = store.createDataset(workspaceId, "DATA-1", "Users");
    const table = store.saveDataset(tableUuid, {
      schemaVersion: 2, kind: "dataset", uuid: tableUuid, id: "DATA-1", name: "Users", revisionId: randomUUID(),
      columns: [{ name: "role", type: "text" }],
      rows: [{ id: "admin", values: { role: "Administrator" } }, { id: "guest", values: { role: "Guest" } }],
    });
    save("LOGIN-001", {
      dataset: { uuid: tableUuid, revisionId: table.revisionId, rows: ["admin", "guest"] },
      sections: [{ id: "main", name: "Main", steps: [
        { id: "login", kind: "block", enabled: true, occurrenceId: "login", description: "Sign in.",
          blockRef: { uuid: blockUuid, revisionId: block.revisionId, id: "BLK-LOGIN" } },
        { ...assert("role", "{dataset: role}") , description: "Check the {dataset: role} heading." },
      ] }],
    });

    const steps = (await exported()).worksheets[0]!.getRow(2).getCell(6).value as string;
    expect(steps.split("\n")).toEqual([
      "Row admin", "1. Sign in.", expect.stringMatching(/^1\.1\. /), expect.stringMatching(/^1\.2\. /), "2. Check the Administrator heading.",
      "Row guest", "1. Sign in.", expect.stringMatching(/^1\.1\. /), expect.stringMatching(/^1\.2\. /), "2. Check the Guest heading.",
    ]);
  });

  it("refuses an oversized cell and names the sheet, case and column", async () => {
    save("BIG-1", { description: "x".repeat(32_768) });
    await expect(writeDefinitionWorkbook(store, workspaceId)).rejects.toThrow(
      /sheet Ungrouped, case BIG-1, column Description is too large.*ZIP/,
    );
  });

  it("refuses to write a session credential", async () => {
    save("LEAK-1", { description: "synthetic-secret-value" });
    await expect(writeDefinitionWorkbook(store, workspaceId, { secrets: ["synthetic-secret-value"] }))
      .rejects.toThrow(/case LEAK-1, column Description contains a session credential/);
  });
});
