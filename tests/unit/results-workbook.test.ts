import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ExcelJS from "exceljs";
import { randomUUID } from "node:crypto";
import {
  DEFINITION_HEADERS,
  WorkspaceStore,
  writeDefinitionWorkbook,
  writeResultsWorkbook,
  exportRunFolder,
  selectLatest,
  selectRun,
  type ReportCase,
  type StoredRun,
} from "@atomy/backend";
import { VERDICT_WORDING, type CaseDefinition, type Verdict } from "@atomy/core";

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

const reportCase = (value: CaseDefinition, run: StoredRun | null, groupName = "Login"): ReportCase => ({
  definition: value,
  groupName,
  revisionNumber: 1,
  runs: run === null ? [] : [run],
  resolveBlock: () => null,
  dataset: null,
  history: [],
});

describe("results workbook (XLSX-01, ST-19.1)", () => {
  it("writes the nine headers, one sheet per group, with literal text and blank Req ID", async () => {
    const out = join(root, "Test-Results.xlsx");
    const { reqId: _reqId, ...unnumbered } = definition("0007", { description: "=SUM(A1:A2)" });
    await writeResultsWorkbook(out, [
      reportCase(unnumbered, passed("0007"), "E2E"),
      reportCase(definition("LOGIN-001"), null),
    ]);
    const workbook = await reopen(out);

    expect(workbook.worksheets.map((sheet) => sheet.name)).toEqual(["E2E", "Login"]);
    const e2e = workbook.getWorksheet("E2E")!;
    expect(e2e.getRow(1).values).toEqual([undefined, ...DEFINITION_HEADERS]);
    expect(e2e.getRow(2).getCell(1).value).toBe("0007");
    expect(e2e.getRow(2).getCell(2).text).toBe("");
    expect(e2e.getRow(2).getCell(4).value).toBe("=SUM(A1:A2)");
    expect(e2e.getRow(2).getCell(8).text).toContain("Passed");
    expect(workbook.getWorksheet("Login")!.getRow(2).getCell(8).text).toBe("Not executed");
  });

  it("words every verdict the same in the workbook and in Results.md", async () => {
    const outcomes = Object.keys(VERDICT_WORDING);
    const exported = await exportRunFolder(
      outcomes.map((outcome) => reportCase(definition(outcome), { ...passed(outcome), outcome: outcome as Verdict })),
      { destination: root, runId: "verdicts" },
    );
    const sheet = (await reopen(exported.workbook)).worksheets[0]!;

    for (const [index, outcome] of outcomes.entries()) {
      const wording = VERDICT_WORDING[outcome as Verdict];
      expect(sheet.getRow(index + 2).getCell(8).text).toContain(wording);
      expect(readFileSync(join(exported.folder, "login", outcome, "Results.md"), "utf8")).toContain(wording);
    }
  });

  it("re-exports an old run unchanged after the case moved and its block changed", async () => {
    const store = new WorkspaceStore(":memory:");
    try {
      const project = store.createWorkspace("Report").id;
      const blockUuid = store.createBlock(project, "BLK-OPEN", "Open");
      const publish = (heading: string) => store.saveBlock(blockUuid, {
        schemaVersion: 1, kind: "block", uuid: blockUuid, id: "BLK-OPEN", name: "Open", revisionId: randomUUID(),
        inputs: [],
        steps: [{ id: "heading", kind: "assert", enabled: true, target: { role: "heading", name: heading },
          property: "text", operator: "equals", expected: heading }],
      });
      const first = publish("Dashboard");
      const ran = store.createCase(project, "0007", "Search");
      store.moveCase(project, ran, store.createGroup(project, "Original"));
      const saved = store.saveSnapshot(ran, {
        ...definition("0007"), uuid: ran, revisionId: randomUUID(), name: "Search",
        sections: [{ id: "only", name: "Only", steps: [{ id: "use", kind: "block", enabled: true, occurrenceId: "use",
          blockRef: { uuid: blockUuid, revisionId: first.revisionId, id: "BLK-OPEN", follow: "latest" } }] }],
      });
      store.recordRun({
        ...passed("0007"), caseUuid: ran, revisionId: saved.revisionId, groupName: "Original",
        outcome: "failed",
        steps: [{ occurrence: `${ran}/only/use/heading`, stepId: "use/heading", instruction: "Check the heading.",
          status: "failed", expected: "Dashboard", observed: "Sign in", durationMs: 1,
          blockRevisionIds: [first.revisionId] }],
      });

      const before = await exportRunFolder(selectLatest(store, project, [ran]), { destination: root, runId: "old" });
      const current = store.readActive(ran)!;
      store.saveSnapshot(ran, { ...current, name: "Renamed", revisionId: randomUUID() });
      store.moveCase(project, ran, store.createGroup(project, "Moved"));
      publish("Changed");
      const after = await exportRunFolder(selectRun(store, project, "run-0007"), { destination: root, runId: "old" });

      const cells = async (file: string) => {
        const workbook = await reopen(file);
        return workbook.worksheets.map((sheet) => [sheet.name, sheet.getRow(1).values, sheet.getRow(2).values]);
      };
      const [[name, headers, row]] = await cells(after.workbook) as [[string, unknown[], string[]]];
      expect(name).toBe("Original");
      expect(headers).toEqual([undefined, ...DEFINITION_HEADERS]);
      expect(await cells(after.workbook)).toEqual(await cells(before.workbook));
      expect(row[7]).toBe("1. The value is “Dashboard”.");
      expect(row[8]).toContain("expected Dashboard, observed Sign in");
      expect(row[8]).toContain("see original/0007/Results.md");
      expect(row[9]).toContain(first.revisionId);
      expect(after.folder).not.toBe(before.folder);
      const read = (folder: string, file: string) => readFileSync(join(folder, "original/0007", file), "utf8");
      for (const file of ["Instructions.md", "Results.md"]) {
        expect(read(after.folder, file).replace("- Note: the case has changed since this run\n", ""))
          .toBe(read(before.folder, file));
      }
    } finally {
      store.close();
    }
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
