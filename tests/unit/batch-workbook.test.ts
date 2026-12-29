import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync as Database } from "node:sqlite";
import {
  batchWorkbookName,
  runBatch,
  selectBatch,
  selectRun,
  sheetNames,
  unstartedRecord,
  WorkspaceStore,
  writeBatchWorkbook,
  writeRunWorkbook,
  type RunRecord,
} from "@atomy/backend";
import { freezePlan, type CaseDefinition, type RunPlan, type Step } from "@atomy/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readBatchWorkbook } from "../support/batch-workbook.js";
import { readRunWorkbook } from "../support/run-workbook.js";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as { DatabaseSync: typeof Database };
const HEADERS = ["TCID", "Req ID", "Test case name", "Description", "Pre-condition", "Test steps", "Expected", "Actual Result"];
const PIXEL = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

let root: string;
let store: WorkspaceStore;
let project: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "atomy-batch-"));
  store = new WorkspaceStore(":memory:");
  project = store.createWorkspace("Customer: Portal").id;
});

afterEach(() => {
  store.close();
  rmSync(root, { recursive: true, force: true });
});

const STEPS: readonly Step[] = [
  { id: "open", kind: "action", enabled: true, action: "goto", value: "/login" },
  { id: "title", kind: "assert", enabled: true, property: "text", operator: "equals", expected: "Sign in", target: { role: "heading", name: "Sign in" } },
];

interface Member {
  readonly definition: CaseDefinition;
  readonly group: string;
}

function addCase(tcid: string, group: string | null, over: Partial<CaseDefinition> = {}): Member {
  const uuid = store.createCase(project, tcid, `Case ${tcid}`);
  store.saveSnapshot(uuid, {
    schemaVersion: 1, kind: "case", uuid, id: tcid, name: `Case ${tcid}`, revisionId: randomUUID(),
    sections: [{ id: "main", name: "Main", steps: STEPS }],
    ...over,
  });
  store.moveCase(project, uuid, group);
  return {
    definition: store.readActive(uuid)!,
    group: store.listGroups(project).find((entry) => entry.id === group)?.name ?? "Ungrouped",
  };
}

function withRows(tcid: string, group: string): Member {
  const uuid = store.createDataset(project, "NAMES", "Names");
  const { revisionId } = store.saveDataset(uuid, {
    schemaVersion: 1, kind: "dataset", uuid, id: "NAMES", name: "Names", revisionId: randomUUID(),
    columns: [{ name: "name", type: "text", required: true }],
    rows: [{ id: "missing", values: { name: "Nobody" } }, { id: "ada", values: { name: "Ada" } }],
  });
  return addCase(tcid, group, {
    dataset: { uuid, revisionId, rows: ["missing", "ada"] },
    sections: [{ id: "main", name: "Main", steps: [
      STEPS[0]!,
      { id: "shown", kind: "assert", enabled: true, property: "visibility", operator: "visible", target: { role: "heading", name: "{dataset: name}" } },
    ] }],
  });
}

function plansOf({ definition, group }: Member): { plan: RunPlan; groupName: string }[] {
  const destination = { baseUrl: "http://127.0.0.1:5174", resolveBlock: store.blockResolver() };
  const wanted = new Set(definition.dataset?.rows);
  const rows = (store.datasetFor(definition)?.rows ?? []).filter((row) => wanted.has(row.id));
  const plans = rows.length === 0 ? [freezePlan(definition, destination)] : rows.map((row) => freezePlan(definition, { ...destination, row }));
  return plans.map((plan) => ({ plan, groupName: group }));
}

function pass(plan: RunPlan): RunRecord {
  const record = unstartedRecord(plan, "", "passed");
  return { ...record, reason: null, steps: record.steps.map(({ reason: _reason, ...step }) => ({ ...step, status: "passed" as const })) };
}

function fail(plan: RunPlan, evidencePath?: string): RunRecord {
  const record = pass(plan);
  return {
    ...record,
    outcome: "failed",
    steps: record.steps.map((step, index) => ({
      ...step,
      ...(evidencePath === undefined ? {} : { evidencePath }),
      ...(index === record.steps.length - 1 ? { status: "failed" as const, expected: "Sign in", observed: "Welcome" } : {}),
    })),
  };
}

async function run(members: readonly Member[], result: (plan: RunPlan) => RunRecord = pass, signal?: AbortSignal): Promise<string> {
  const { batchId } = await runBatch({
    store, workspaceId: project, frozen: "{}", artifactsRoot: join(root, "runs"),
    ...(signal === undefined ? {} : { signal }),
    members: members.flatMap(plansOf),
    run: async (plan) => result(plan),
  });
  return batchId;
}

const exported = async (batchId: string, secrets: readonly string[] = []) =>
  readBatchWorkbook(await writeBatchWorkbook(selectBatch(store, project, batchId), secrets));

describe("one workbook for a run of several cases (XLSX-01, ST-27.6)", () => {
  it("gives each group a tab in project order and each case one line that agrees with its own export", async () => {
    const accounts = store.createGroup(project, "Accounts");
    const customers = store.createGroup(project, "Customers");
    store.createGroup(project, "Unused");
    const loose = addCase("LOOSE", null);
    const zero = addCase("0007", accounts, { name: "=SUM(A1)" });
    const second = addCase("A-002", accounts);
    const rows = withRows("CUS-001", customers);
    const batchId = await run([loose, rows, second, zero], (plan) => (plan.datasetRowId === "missing" ? fail(plan) : pass(plan)));

    const workbook = await exported(batchId);
    expect(workbook.sheets).toEqual(["Accounts", "Customers", "Ungrouped", "Run details"]);
    expect(workbook.headers("Accounts")).toEqual([...HEADERS, ""]);
    expect(workbook.cases("Accounts").map(([id, reqId, name]) => [id, reqId, name])).toEqual([
      ["A-002", "", "Case A-002"],
      ["0007", "", "=SUM(A1)"],
    ]);
    expect(workbook.everything).not.toContain("<f>");
    const [customer, ...others] = workbook.cases("Customers");
    expect(others).toEqual([]);
    expect(customer![5]).toContain("Row missing");
    expect(customer![5]).toContain("Row ada");
    expect(customer![7]).toBe("Failed — 2 rows: 1 failed, 1 passed\nrow missing: Failed — expected Sign in, observed Welcome; at step 2");

    const lines = ["Accounts", "Customers", "Ungrouped"].flatMap((name) => workbook.cases(name));
    for (const { run: ran } of store.readBatch(project, batchId)!.rows) {
      const single = await readRunWorkbook(await writeRunWorkbook(selectRun(store, project, ran!.runId)));
      expect(lines).toContainEqual(single.summary);
    }
    const headings = workbook.details.filter(([id]) => ["A-002", "0007", "CUS-001", "LOOSE"].includes(id!)).map(([id]) => id);
    expect(headings).toEqual(["A-002", "0007", "CUS-001", "LOOSE"]);
    expect(batchWorkbookName(selectBatch(store, project, batchId))).toMatch(/^Customer-Portal-results-\d{4}-\d\d-\d\d-\d{6}\.xlsx$/);
  });

  it("does not change after cases and groups are edited, moved, renamed, reordered or removed", async () => {
    const [first, second, third] = ["First", "Second", "Third"].map((name) => store.createGroup(project, name)) as [string, string, string];
    const members = [addCase("C-3", third), addCase("A-1", first), addCase("B-2", second)];
    const batchId = await run(members);
    const contents = async () => {
      const { sheets, details, cases } = await exported(batchId);
      return { details, lines: sheets.slice(0, -1).map((sheet) => [sheet, cases(sheet)]) };
    };
    const before = await contents();
    expect(before.lines.map(([sheet]) => sheet)).toEqual(["First", "Second", "Third"]);

    const [moved] = members;
    store.saveSnapshot(moved!.definition.uuid, { ...moved!.definition, name: "Renamed", revisionId: randomUUID() }, { expectedActiveRevisionId: moved!.definition.revisionId });
    store.moveCase(project, moved!.definition.uuid, first);
    store.renameGroup(project, second, "Zulu");
    store.reorderGroups(project, [third, second, first]);
    store.removeGroup(project, third);

    expect(await contents()).toEqual(before);
  });

  it("lists cases a stopped run never started", async () => {
    const group = store.createGroup(project, "Accounts");
    const stop = new AbortController();
    const batchId = await run([addCase("A-1", group), withRows("B-2", group), addCase("C-3", group)], (plan) => {
      if (plan.datasetRowId === "missing") stop.abort();
      return pass(plan);
    }, stop.signal);

    const results = (await exported(batchId)).cases("Accounts").map(([id, , , , , , , actual]) => [id, actual]);
    expect(results.map(([id]) => id)).toEqual(["A-1", "B-2", "C-3"]);
    expect(results[0]![1]).toMatch(/^Passed/);
    expect(results[1]![1]).toContain("1 not executed, 1 passed");
    expect(results[2]![1]).toMatch(/^Not executed — .*cancelled before this row started/);
  });

  it("reports both revisions of a case a pinned suite ran twice", async () => {
    const group = store.createGroup(project, "Accounts");
    const old = addCase("A-1", group);
    store.saveSnapshot(old.definition.uuid, { ...old.definition, name: "Newer", revisionId: randomUUID() }, { expectedActiveRevisionId: old.definition.revisionId });
    const newer = { ...old, definition: store.readActive(old.definition.uuid)! };
    const batchId = await run([old, newer, addCase("B-2", group)]);

    expect((await exported(batchId)).cases("Accounts").map(([, , name]) => name)).toEqual(["Case A-1", "Newer", "Case B-2"]);
  });

  it("embeds pictures from failed steps only and explains a missing one", async () => {
    const group = store.createGroup(project, "Accounts");
    const picture = join(root, "shot.png");
    writeFileSync(picture, PIXEL);
    const batchId = await run([addCase("A-1", group), addCase("B-2", group)], (plan) =>
      fail(plan, plan.tcid === "A-1" ? picture : join(root, "gone.png")));

    const workbook = await exported(batchId);
    expect(workbook.pictures).toBe(1);
    expect(workbook.details[0]!.slice(0, 2)).toEqual(["Screenshots", expect.stringContaining("Only failed steps")]);
    expect(workbook.details.filter((row) => row[8] === "The screenshot has expired or was removed.")).toHaveLength(1);
    for (const path of [root, homedir(), process.cwd()]) expect(workbook.everything.includes(path)).toBe(false);
  });

  it("exports a run saved before group order was recorded, in the order its groups ran", async () => {
    const file = join(root, "older.sqlite");
    store.close();
    store = new WorkspaceStore(file);
    project = store.createWorkspace("Older").id;
    const [first, second] = ["First", "Second"].map((name) => store.createGroup(project, name)) as [string, string];
    const batchId = await run([addCase("LOOSE", null), addCase("B-2", second), addCase("A-1", first)]);
    store.close();
    const older = new DatabaseSync(file);
    older.exec("ALTER TABLE batches DROP COLUMN group_order");
    older.close();
    store = new WorkspaceStore(file);

    expect((await exported(batchId)).sheets).toEqual(["Second", "First", "Ungrouped", "Run details"]);
  });

  it("says when a result is no longer kept instead of calling it not executed", async () => {
    const group = store.createGroup(project, "Accounts");
    const batchId = await run([addCase("A-1", group), withRows("B-2", group)]);
    const runs = store.readBatch(project, batchId)!.rows.map((row) => row.run!.runId);
    store.deleteRun(runs[0]!);
    store.deleteRun(runs[1]!);

    const actual = (await exported(batchId)).cases("Accounts").map((line) => line[7]);
    expect(actual[0]).toBe("This result is no longer kept.");
    expect(actual[1]).toMatch(/^Passed[^]*1 row’s result is no longer kept\.$/);
  });

  it("refuses a saved value, a run of one case, an unfinished run and another project's run", async () => {
    const group = store.createGroup(project, "Accounts");
    const rows = withRows("B-2", group);
    const both = await run([addCase("A-1", group), rows]);
    await expect(exported(both, ["Sign in"])).rejects.toThrow(/contains a saved value/);

    const one = await run([rows]);
    expect(() => selectBatch(store, project, one)).toThrow(/one case/);
    expect(() => selectBatch(store, store.createWorkspace("Other").id, both)).toThrow(/no longer in this project/);

    let during: unknown;
    await run([rows, addCase("C-3", group)], (plan) => {
      try {
        selectBatch(store, project, store.listBatches(project)[0]!.batchId);
      } catch (cause) {
        during = cause;
      }
      return pass(plan);
    });
    expect(String(during)).toContain("still going");
  });
});

describe("tab names Excel accepts", () => {
  it("shortens, cleans and separates group names", () => {
    const long = "Customers with an unusually long name";
    const names = sheetNames([`${long} one`, `${long} two`, "A/B: [c]?*\\", "a-b- -c----", "'Quoted'", "Run details", "history", "  "]);
    expect(names).toEqual([
      "Customers with an unusually lon",
      "Customers with an unusually (2)",
      "A-B- -c----",
      "a-b- -c---- (2)",
      "Quoted",
      "Run details (2)",
      "history (2)",
      "Group",
    ]);
    expect(names.every((name) => name.length <= 31)).toBe(true);
    expect(sheetNames([`${"a".repeat(30)}😀`])).toEqual(["a".repeat(30)]);
  });
});
