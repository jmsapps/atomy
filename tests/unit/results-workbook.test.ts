import { afterEach, beforeEach, describe, expect, it } from "vitest";
import ExcelJS from "exceljs";
import { randomUUID } from "node:crypto";
import {
  DEFINITION_HEADERS,
  WorkspaceStore,
  explainRun,
  TEMPLATE_HEADERS,
  runWorkbookName,
  selectRun,
  writeRunWorkbook,
  type RunSource,
  type StoredRun,
} from "@atomy/backend";
import { VERDICT_WORDING, type CaseDefinition, type DatasetDefinition, type Verdict } from "@atomy/core";
import { readRunWorkbook } from "../support/run-workbook.js";
import { writeLegacyWorkbook } from "../support/legacy-workbook.js";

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
    datasetRowId: null,
    steps: [
      { occurrence: `uuid-${tcid}/only/open`, stepId: "open", instruction: "Open /login.", status: "passed", durationMs: 10 },
      {
        occurrence: `uuid-${tcid}/only/heading`,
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

const source = (value: CaseDefinition, runs: readonly StoredRun[]): RunSource => ({
  definition: value,
  groupName: "Login",
  revisionNumber: 1,
  runs,
  resolveBlock: () => null,
  dataset: null,
});

describe("the workbook for one run (XLSX-01, REPORT-02, ST-27.2)", () => {
  it("writes the eight manual columns with literal text and a blank Req ID", async () => {
    const { reqId: _reqId, ...unnumbered } = definition("0007", {
      description: "=SUM(A1:A2)",
      preconditions: ["Account exists.", "Signed out."],
    });
    const file = await writeRunWorkbook(source(unnumbered, [passed("0007")]));
    const workbook = await readRunWorkbook(file);

    expect(workbook.sheets).toEqual(["Summary", "Run details"]);
    expect(workbook.headers).toEqual([...TEMPLATE_HEADERS, ""]);
    expect(workbook.summary.slice(0, 5)).toEqual([
      "0007", "", "Case 0007", "=SUM(A1:A2)", "Account exists.\nSigned out.",
    ]);
    expect(workbook.summary[5]).toMatch(/^1\. .+\n2\. .+/);
    expect(workbook.summary[6]).toBe("2. The element is visible.");
    expect(workbook.summary[7]).toBe("Passed — 2 steps ran, 1 check satisfied");

    const raw = new ExcelJS.Workbook();
    await raw.xlsx.load(file as unknown as ArrayBuffer);
    expect(raw.getWorksheet("Summary")!.getRow(2).getCell(4).value).toBe("=SUM(A1:A2)");
    expect(raw.worksheets.every((sheet) => sheet.state === "visible")).toBe(true);
    expect(workbook.everything).not.toMatch(/<hyperlink|<f>|schemaVersion|revisionId/);
  });

  it("names the file after the case and when it ran", () => {
    const started = new Date(2026, 11, 17, 9, 5, 3).toISOString();
    const name = (id: string) => runWorkbookName(source(definition(id), [{ ...passed(id), startedAt: started }]));
    expect(name("LOGIN-001")).toBe("LOGIN-001-run-2026-12-17-090503.xlsx");
    expect(name("../../etc/passwd")).toBe("etc-passwd-run-2026-12-17-090503.xlsx");
  });

  it("words every verdict as Atomy does", async () => {
    for (const [outcome, wording] of Object.entries(VERDICT_WORDING)) {
      const run = { ...passed("A-1"), outcome: outcome as Verdict };
      const workbook = await readRunWorkbook(await writeRunWorkbook(source(definition("A-1"), [run])));
      expect(workbook.summary[7]).toContain(wording);
      expect(workbook.details).toContainEqual(["Result", wording, ...Array<string>(7).fill("")]);
    }
  });

  it("leaves out steps that are turned off and keeps the numbers of the rest", async () => {
    const [section] = definition("A-1").sections;
    const steps = [
      section!.steps[0]!,
      { id: "old", kind: "action" as const, enabled: false, action: "click" as const, target: { role: "button", name: "Old" } },
      section!.steps[1]!,
    ];
    const workbook = await readRunWorkbook(
      await writeRunWorkbook(source(definition("A-1", { sections: [{ ...section!, steps }] }), [passed("A-1")])),
    );
    expect(workbook.summary[5]).toMatch(/^1\. .+\n3\. .+$/);
    expect(workbook.steps.map(([number]) => number)).toEqual(["1", "3"]);
  });

  it("shows each data row that ran, with a rolled-up result", async () => {
    const dataset: DatasetDefinition = {
      schemaVersion: 2, kind: "dataset", uuid: "table", id: "DATA-1", name: "Users", revisionId: "table-1",
      columns: [{ name: "role", type: "text" }],
      rows: [
        { id: "admin", values: { role: "Administrator" } },
        { id: "guest", values: { role: "Guest" } },
        { id: "unused", values: { role: "Unused" } },
      ],
    };
    const base = definition("ROLES");
    const value: CaseDefinition = {
      ...base,
      dataset: { uuid: "table", revisionId: "table-1", rows: ["admin", "guest", "unused"] },
      sections: [{ id: "only", name: "Only", steps: [
        { id: "open", kind: "action", enabled: true, action: "goto", value: "/login" },
        { id: "heading", kind: "assert", enabled: true, description: "Check the {dataset: role} heading.",
          target: { role: "heading", name: "{dataset: role}" }, property: "visibility", operator: "visible" },
      ] }],
    };
    const runs = [
      { ...passed("ROLES"), runId: "run-a", datasetRowId: "admin" },
      { ...passed("ROLES"), runId: "run-b", datasetRowId: "guest", outcome: "failed" as const, steps: passed("ROLES").steps.map((step) =>
        step.stepId === "heading" ? { ...step, status: "failed" as const, observed: "hidden" } : step) },
    ];
    const workbook = await readRunWorkbook(await writeRunWorkbook({ ...source(value, runs), dataset }));

    expect(workbook.summary[5]).toContain("Row admin");
    expect(workbook.summary[5]).toContain("2. Check the Guest heading.");
    expect(workbook.summary[5]).not.toContain("Unused");
    expect(workbook.summary[7]).toBe(
      "Failed — 2 rows: 1 failed, 1 passed\nrow guest: Failed — expected visible, observed hidden; at step 2",
    );
    expect(workbook.details.map(([label]) => label).filter((label) => label?.startsWith("Row "))).toEqual(["Row admin", "Row guest"]);
    expect(workbook.steps).toHaveLength(4);
  });

  it("exports an old run unchanged after the case moved and its block changed", async () => {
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
      const exported = async () => {
        const { summary, details } = await readRunWorkbook(await writeRunWorkbook(selectRun(store, project, "run-0007")));
        return { summary, details };
      };

      const before = await exported();
      store.saveSnapshot(ran, { ...store.readActive(ran)!, name: "Renamed", revisionId: randomUUID() });
      store.moveCase(project, ran, store.createGroup(project, "Moved"));
      publish("Changed");

      expect(await exported()).toEqual(before);
      expect(before.summary[2]).toBe("Search");
      expect(before.summary[6]).toBe("1. The value is “Dashboard”.");
      expect(before.summary[7]).toBe("Failed — expected Dashboard, observed Sign in; at step 1");
      expect(before.details.find(([label]) => label === "Reason")![1]).toContain("Failed at step 1: Check the heading.");
      expect(before.details).toContainEqual(["Group", "Original", ...Array<string>(7).fill("")]);
    } finally {
      store.close();
    }
  });
});

describe("the step a failed run names", () => {
  it("is the numbered step in the case, not the count of actions inside its blocks", async () => {
    const store = new WorkspaceStore(":memory:");
    try {
      const project = store.createWorkspace("Report").id;
      const blockUuid = store.createBlock(project, "BLK-FORM", "Form");
      const block = store.saveBlock(blockUuid, {
        schemaVersion: 1, kind: "block", uuid: blockUuid, id: "BLK-FORM", name: "Form", revisionId: randomUUID(), inputs: [],
        steps: ["first", "second", "third"].map((id) => ({
          id, kind: "action", enabled: true, action: "fill", target: { label: id }, value: id,
        })),
      });
      const uuid = store.createCase(project, "0009", "Sign in");
      const saved = store.saveSnapshot(uuid, {
        ...definition("0009"), uuid, revisionId: randomUUID(),
        sections: [{ id: "only", name: "Only", steps: [
          { id: "use", kind: "block", enabled: true, occurrenceId: "use",
            blockRef: { uuid: blockUuid, revisionId: block.revisionId, id: "BLK-FORM", follow: "latest" } },
          { id: "heading", kind: "assert", enabled: true, target: { role: "heading", name: "Dashboard" }, property: "visibility", operator: "visible" },
        ] }],
      });
      store.recordRun({
        ...passed("0009"), caseUuid: uuid, revisionId: saved.revisionId, outcome: "failed",
        steps: [
          ...["first", "second", "third"].map((id) => ({
            occurrence: `${uuid}/only/use/${id}`, stepId: `use/${id}`, instruction: `Enter ${id}.`,
            status: "passed" as const, durationMs: 1, blockRevisionIds: [block.revisionId],
          })),
          { occurrence: `${uuid}/only/heading`, stepId: "heading", instruction: "Check the heading.", status: "failed", expected: "visible", observed: "hidden", durationMs: 1 },
        ],
      });
      const [run] = store.runRows("run-0009");
      const { details } = await readRunWorkbook(await writeRunWorkbook(selectRun(store, project, "run-0009")));

      expect(explainRun(store, run!)).toContain("Failed at step 2: Check the heading.");
      expect(details.find(([label]) => label === "Reason")![1]).toContain("Failed at step 2: Check the heading.");
    } finally {
      store.close();
    }
  });
});

describe("a workbook from an earlier version (XLSX-01, ST-17.1)", () => {
  let store: WorkspaceStore;
  let workspaceId: string;

  beforeEach(() => {
    store = new WorkspaceStore(":memory:");
    workspaceId = store.createWorkspace("Practice").id;
  });

  afterEach(() => store.close());

  async function exported(): Promise<ExcelJS.Workbook> {
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load((await writeLegacyWorkbook(store, workspaceId)) as unknown as ArrayBuffer);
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
});
