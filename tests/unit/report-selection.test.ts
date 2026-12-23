import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { exportRunFolder, runBatch, selectBatch, unstartedRecord, WorkspaceStore } from "@atomy/backend";
import { freezePlan, type CaseDefinition, type DatasetDefinition, type RunRecord } from "@atomy/core";
import ExcelJS from "exceljs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

let root: string;
let store: WorkspaceStore;
let workspace: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "atomy-selection-"));
  store = new WorkspaceStore(":memory:");
  workspace = store.createWorkspace("Practice").id;
});

afterEach(() => {
  store.close();
  rmSync(root, { recursive: true, force: true });
});

function addCase(tcid: string, group: string, data?: Omit<DatasetDefinition, "revisionId">): CaseDefinition {
  const uuid = store.createCase(workspace, tcid, `Case ${tcid}`);
  const pinned = data === undefined ? undefined : { uuid: data.uuid, revisionId: store.saveDataset(data.uuid, { ...data, revisionId: randomUUID() }).revisionId };
  const definition: CaseDefinition = {
    schemaVersion: 1,
    kind: "case",
    uuid,
    id: tcid,
    name: `Case ${tcid}`,
    revisionId: randomUUID(),
    ...(pinned === undefined ? {} : { dataset: pinned }),
    sections: [{ id: "main", name: "Main", steps: [{ id: "open", kind: "action", enabled: true, action: "goto", value: "/login" }] }],
  };
  store.saveSnapshot(uuid, definition);
  store.moveCase(workspace, uuid, group);
  return store.readActive(uuid)!;
}

async function sheetRows(folder: string): Promise<string[][]> {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(join(folder, "Test-Results.xlsx"));
  return workbook.worksheets.flatMap((sheet) =>
    Array.from({ length: sheet.rowCount - 1 }, (_, index) =>
      [sheet.name, sheet.getRow(index + 2).getCell(1).text, sheet.getRow(index + 2).getCell(9).text]));
}

describe("a saved batch as a report selection (RUN-03, ST-19.2)", () => {
  it("keeps dispatched order, groups and unfinished rows after the library changes", async () => {
    const before = store.createGroup(workspace, "Before");
    const after = store.createGroup(workspace, "After");
    const second = addCase("B-002", before);
    const first = addCase("A-001", before);
    const third = addCase("C-003", before);
    const stop = new AbortController();
    const batch = await runBatch({
      store,
      workspaceId: workspace,
      frozen: "{}",
      signal: stop.signal,
      artifactsRoot: join(root, "runs"),
      members: [second, first, third].map((definition) => ({
        plan: freezePlan(definition, { baseUrl: "http://127.0.0.1:4173", resolveBlock: store.blockResolver() }),
        groupName: "Before",
        ...(definition === second ? { blockedReason: "No approval." } : {}),
      })),
      run: async (plan): Promise<RunRecord> => {
        stop.abort();
        return { ...unstartedRecord(plan, "", "passed"), steps: [] };
      },
    });

    store.moveCase(workspace, second.uuid, after);
    store.saveSnapshot(second.uuid, { ...second, name: "Renamed", revisionId: randomUUID() }, { expectedActiveRevisionId: store.readActive(second.uuid)!.revisionId });

    const selection = selectBatch(store, workspace, batch.batchId);
    expect(selection.map((entry) => [entry.definition.id, entry.groupName, entry.definition.name]))
      .toEqual([["B-002", "Before", "Case B-002"], ["A-001", "Before", "Case A-001"], ["C-003", "Before", "Case C-003"]]);
    expect(selection.flatMap((entry) => entry.runs.map((run) => run.outcome))).toEqual(["blocked", "passed", "not-executed"]);

    const exported = await exportRunFolder(selection, { destination: join(root, "out"), runId: batch.batchId, secrets: [] });
    expect((await sheetRows(exported.folder)).map((row) => row.slice(0, 2)))
      .toEqual([["Before", "B-002"], ["Before", "A-001"], ["Before", "C-003"]]);
    for (const tcid of ["b-002", "a-001", "c-003"]) {
      expect(existsSync(join(exported.folder, "before", tcid, "Results.md"))).toBe(true);
    }
    expect(readFileSync(join(exported.folder, "before", "b-002", "Results.md"), "utf8")).toContain("No approval.");
  });
});
