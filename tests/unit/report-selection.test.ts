import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { exportRunFolder, readDefinitionWorkbook, runBatch, selectBatch, selectLatest, unstartedRecord, WorkspaceStore } from "@atomy/backend";
import { freezePlan, manualRows, type BlockDefinition, type CaseDefinition, type DatasetDefinition, type RunPlan, type RunRecord, type Step } from "@atomy/core";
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

function manual(id: string, description: string): Step {
  return { id, kind: "manual", enabled: true, description };
}

function use(id: string, block: BlockDefinition, follow: "latest" | "pinned"): Step {
  return {
    id,
    kind: "block",
    enabled: true,
    occurrenceId: id,
    blockRef: { uuid: block.uuid, revisionId: block.revisionId, id: block.id, name: block.name, follow },
  };
}

function addBlock(id: string, steps: readonly Step[]): BlockDefinition {
  const uuid = store.createBlock(workspace, id, id);
  store.saveBlock(uuid, { schemaVersion: 1, kind: "block", uuid, id, name: id, revisionId: randomUUID(), inputs: [], steps });
  return store.readActiveBlock(uuid)!;
}

function reviseBlock(block: BlockDefinition, steps: readonly Step[]): void {
  store.saveBlock(block.uuid, { ...block, steps, revisionId: randomUUID() }, { expectedActiveRevisionId: store.readActiveBlock(block.uuid)!.revisionId });
}

function saveSteps(definition: CaseDefinition, steps: readonly Step[]): CaseDefinition {
  store.saveSnapshot(
    definition.uuid,
    { ...definition, revisionId: randomUUID(), sections: [{ id: "main", name: "Main", steps }] },
    { expectedActiveRevisionId: store.readActive(definition.uuid)!.revisionId },
  );
  return store.readActive(definition.uuid)!;
}

function plan(definition: CaseDefinition): RunPlan {
  return freezePlan(definition, { baseUrl: "http://127.0.0.1:4173", resolveBlock: store.blockResolver() });
}

function runPlans(
  plans: readonly RunPlan[],
  run: (plan: RunPlan, position: number) => RunRecord = (planned) => unstartedRecord(planned, "", "passed"),
  signal?: AbortSignal,
) {
  let position = 0;
  return runBatch({
    store,
    workspaceId: workspace,
    frozen: JSON.stringify({ plans }),
    artifactsRoot: join(root, "runs"),
    ...(signal === undefined ? {} : { signal }),
    members: plans.map((planned) => ({ plan: planned, groupName: "Main" })),
    run: async (planned) => run(planned, position++),
  });
}

describe("historical content by occurrence and revision (ST-22.4)", () => {
  it("keeps a pinned and a following use of one block apart, nested and unexecuted uses included", async () => {
    const inner = addBlock("INNER", [manual("say", "Inner one."), manual("more", "Inner detail.")]);
    const outer = addBlock("OUTER", [use("nested-pin", inner, "pinned"), use("nested-follow", inner, "latest"), manual("own", "Outer one.")]);
    const definition = saveSteps(addCase("MIX-001", store.createGroup(workspace, "Mix")), [
      use("pin", outer, "pinned"),
      use("follow", outer, "latest"),
    ]);
    reviseBlock(inner, [manual("say", "Inner two."), manual("more", "Inner detail.")]);
    reviseBlock(outer, [use("nested-pin", inner, "pinned"), use("nested-follow", inner, "latest"), manual("own", "Outer two.")]);
    const frozen = plan(definition);
    const wording = ["Inner one.", "Inner two.", "Outer one.", "Inner one.", "Inner two.", "Outer two."];
    expect(frozen.steps.map((step) => step.instruction).filter((text) => text !== "Inner detail.")).toEqual(wording);

    const stop = new AbortController();
    const batch = await runPlans([frozen, frozen], (planned) => {
      stop.abort();
      return unstartedRecord(planned, "The run was cancelled.", "cancelled");
    }, stop.signal);
    reviseBlock(inner, [manual("say", "Inner three."), manual("more", "Inner detail.")]);
    reviseBlock(outer, [manual("own", "Outer three.")]);

    const [entry] = selectBatch(store, workspace, batch.batchId);
    const shown = manualRows(entry!.definition, entry!.resolveBlock, entry!.dataset)
      .flatMap((row) => row.steps.map((step) => step.instruction))
      .filter((text) => /^(Inner|Outer) (one|two|three)/.test(text));
    expect(shown).toEqual(wording);

    const exported = await exportRunFolder([entry!], { destination: join(root, "out"), runId: batch.batchId });
    const moved = join(root, "moved");
    renameSync(exported.folder, moved);
    const instructions = readFileSync(join(moved, exported.cases[0]!.folder, "Instructions.md"), "utf8");
    expect([...instructions.matchAll(/(?:Inner|Outer) (?:one|two|three)\./g)].map(([text]) => text)).toEqual(wording);
    const results = readFileSync(join(moved, exported.cases[0]!.folder, "Results.md"), "utf8");
    expect([...results.matchAll(/(?:Inner|Outer) (?:one|two|three)\./g)].map(([text]) => text)).toEqual([...wording, ...wording]);
    const workbook = await readDefinitionWorkbook(readFileSync(join(moved, "Test-Results.xlsx")));
    expect(workbook.ok ? [] : workbook.problems).toEqual([]);
  });

  it("reports each case revision of a legacy suite with its own content and result", async () => {
    const first = saveSteps(addCase("TWICE-001", store.createGroup(workspace, "Twice")), [manual("do", "Do it the old way.")]);
    const second = saveSteps(first, [manual("do", "Do it the new way.")]);
    const batch = await runPlans([plan(first), plan(second)], (planned, position) =>
      unstartedRecord(planned, position === 0 ? "Old broke." : "", position === 0 ? "failed" : "passed"));

    const selection = selectBatch(store, workspace, batch.batchId);
    expect(selection.map((entry) => [entry.definition.revisionId, entry.runs.map((run) => run.outcome)])).toEqual([
      [first.revisionId, ["failed"]],
      [second.revisionId, ["passed"]],
    ]);
    const exported = await exportRunFolder(selection, { destination: join(root, "out"), runId: batch.batchId });
    expect(exported.cases.map((entry) => entry.folder)).toEqual(["main/twice-001", "main/twice-001-2"]);
    const read = (index: number, name: string) => readFileSync(join(exported.folder, exported.cases[index]!.folder, name), "utf8");
    expect(read(0, "Instructions.md")).toContain("Do it the old way.");
    expect(read(0, "Results.md")).toContain("Old broke.");
    expect(read(1, "Instructions.md")).toContain("Do it the new way.");
    expect(read(1, "Results.md")).not.toContain("Old broke.");

    const latest = store.latestRun(first.uuid)!;
    const [chosen] = selectLatest(store, workspace, [first.uuid]);
    expect(chosen!.definition.revisionId).toBe(latest.revisionId);
    expect(chosen!.runs.map((run) => run.revisionId)).toEqual([latest.revisionId]);
  });

  it("links each nested occurrence to its own image", async () => {
    const shot = addBlock("SHOT", [{ id: "image", kind: "assert", enabled: true, target: { name: "Result" }, operator: "visible", screenshot: { area: "viewport" } }]);
    const wrap = addBlock("WRAP", [use("inner", shot, "pinned")]);
    const definition = saveSteps(addCase("SHOTS-001", store.createGroup(workspace, "Shots")), [use("one", wrap, "pinned"), use("two", wrap, "pinned")]);
    const batch = await runPlans([plan(definition)], (planned) => {
      const record = unstartedRecord(planned, "", "incomplete");
      return {
        ...record,
        steps: record.steps.map((step, index) => {
          const evidencePath = join(root, `${index}.png`);
          writeFileSync(evidencePath, `image ${index}`);
          return { ...step, status: "passed" as const, evidencePath };
        }),
      };
    });
    const exported = await exportRunFolder(selectBatch(store, workspace, batch.batchId), { destination: join(root, "out"), runId: batch.batchId });
    const folder = join(exported.folder, exported.cases[0]!.folder);
    const links = [...readFileSync(join(folder, "Results.md"), "utf8").matchAll(/\[image\]\(([^)]+)\)/g)].map(([, link]) => link!);
    expect(links.map((link) => readFileSync(join(folder, link), "utf8"))).toEqual(["image 0", "image 1"]);
  });
});

describe("a cancelled batch (ST-22.4)", () => {
  const queued = "The batch was cancelled before this row started.";

  it.each([
    { name: "the only row", rows: 1, cancelled: 0 },
    { name: "the last row", rows: 3, cancelled: 2 },
    { name: "a middle row", rows: 3, cancelled: 1 },
  ])("is stored as cancelled when $name is stopped", async ({ rows, cancelled }) => {
    const group = store.createGroup(workspace, "Rows");
    const plans = Array.from({ length: rows }, (_, index) => plan(addCase(`ROW-${index}`, group)));
    const stop = new AbortController();
    const result = await runPlans(plans, (planned, position) => {
      if (position !== cancelled) return unstartedRecord(planned, "", "passed");
      stop.abort();
      return unstartedRecord(planned, "the run was cancelled", "cancelled");
    }, stop.signal);

    const batch = store.listBatches(workspace)[0]!;
    expect(result.outcome).toBe("cancelled");
    expect([batch.status, batch.cancelledDispatch]).toEqual(["cancelled", true]);
    expect(batch.rows.map((row) => row.run?.outcome)).toEqual(
      plans.map((_, index) => (index < cancelled ? "passed" : index === cancelled ? "cancelled" : "not-executed")),
    );
    expect(batch.rows.slice(cancelled + 1).map((row) => row.run?.reason)).toEqual(plans.slice(cancelled + 1).map(() => queued));
  });

  it("is finished when the last row completed before the stop took effect", async () => {
    const stop = new AbortController();
    const result = await runPlans([plan(addCase("DONE-001", store.createGroup(workspace, "Done")))], (planned) => {
      stop.abort();
      return unstartedRecord(planned, "", "passed");
    }, stop.signal);
    expect(result.outcome).toBe("passed");
    expect(store.listBatches(workspace)[0]!.status).toBe("finished");
  });
});
