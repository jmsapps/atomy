import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runBatch, selectRun, unstartedRecord, WorkspaceStore, writeRunWorkbook, type RunSource } from "@atomy/backend";
import { freezePlan, manualRows, type BlockDefinition, type CaseDefinition, type DatasetDefinition, type RunPlan, type RunRecord, type Step } from "@atomy/core";
import ExcelJS from "exceljs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readRunWorkbook } from "../support/run-workbook.js";
import { useEnvironment } from "../support/environments.js";

let root: string;
let store: WorkspaceStore;
let workspace: string;
let environment: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "atomy-selection-"));
  store = new WorkspaceStore(":memory:");
  workspace = store.createWorkspace("Practice").id;
  environment = useEnvironment(store, workspace, "http://127.0.0.1:4173");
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

function batchRuns(batchId: string): RunSource[] {
  return store.listBatches(workspace, environment).find((batch) => batch.batchId === batchId)!.rows.map((row) => selectRun(store, workspace, row.run!.runId));
}

const exported = async (source: RunSource) => readRunWorkbook(await writeRunWorkbook(source));

describe("one run of a saved batch (RUN-03, ST-19.2, ST-27.2)", () => {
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
      environmentId: environment,
      frozen: "{}",
      signal: stop.signal,
      artifactsRoot: join(root, "runs"),
      members: [second, first, third].map((definition) => ({
        plan: freezePlan(definition, { baseUrl: "http://127.0.0.1:4173", environmentId: environment, environmentLabel: "LOCAL", resolveBlock: store.blockResolver() }),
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

    const selection = batchRuns(batch.batchId);
    expect(selection.map((entry) => [entry.definition.id, entry.groupName, entry.definition.name]))
      .toEqual([["B-002", "Before", "Case B-002"], ["A-001", "Before", "Case A-001"], ["C-003", "Before", "Case C-003"]]);
    expect(selection.flatMap((entry) => entry.runs.map((run) => run.outcome))).toEqual(["blocked", "passed", "not-executed"]);

    const [blocked, passed, queued] = await Promise.all(selection.map(async (entry) => (await exported(entry)).summary));
    expect(blocked![2]).toBe("Case B-002");
    expect(blocked![7]).toContain("Blocked — No approval.");
    expect(passed![7]).toContain("Passed");
    expect(queued![7]).toContain("Not executed");
  });

  it("includes the other data rows of the same case, and only those", async () => {
    const group = store.createGroup(workspace, "Rows");
    const tableUuid = store.createDataset(workspace, "DATA-1", "Users");
    const many = addCase("MANY-001", group, {
      schemaVersion: 2, kind: "dataset", uuid: tableUuid, id: "DATA-1", name: "Users",
      columns: [{ name: "role", type: "text" }],
      rows: [{ id: "admin", values: { role: "Administrator" } }, { id: "guest", values: { role: "Guest" } }],
    });
    const rowPlan = (datasetRowId: string): RunPlan => ({ ...plan(many), datasetRowId });
    const batch = await runPlans([rowPlan("admin"), plan(addCase("ONE-001", group)), rowPlan("guest")]);

    const sources = batchRuns(batch.batchId);
    expect(sources.map((entry) => entry.runs.map((run) => run.datasetRowId))).toEqual([["admin", "guest"], [null], ["admin", "guest"]]);
    expect((await exported(sources[2]!)).summary[7]).toContain("2 rows: 2 passed");
  });

  it("refuses a run from another project", async () => {
    const definition = addCase("A-001", store.createGroup(workspace, "Here"));
    const batch = await runPlans([plan(definition)]);
    const other = store.createWorkspace("Other").id;
    const runId = store.listBatches(workspace, environment)[0]!.rows[0]!.run!.runId;
    expect(() => selectRun(store, other, runId)).toThrow("That run is no longer in this project.");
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
  return freezePlan(definition, { baseUrl: "http://127.0.0.1:4173", environmentId: environment, environmentLabel: "LOCAL", resolveBlock: store.blockResolver() });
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
    environmentId: environment,
    frozen: JSON.stringify({ plans }),
    artifactsRoot: join(root, "runs"),
    ...(signal === undefined ? {} : { signal }),
    members: plans.map((planned) => ({ plan: planned, groupName: "Main" })),
    run: async (planned) => run(planned, position++),
  });
}

function png(width: number): Buffer {
  const header = Buffer.from("89504e470d0a1a0a0000000d49484452000000000000000108060000001f15c489", "hex");
  header.writeUInt32BE(width, 16);
  return header;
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

    const [entry] = batchRuns(batch.batchId);
    const shown = manualRows(entry!.definition, entry!.resolveBlock, entry!.dataset)
      .flatMap((row) => row.steps.map((step) => step.instruction))
      .filter((text) => /^(Inner|Outer) (one|two|three)/.test(text));
    expect(shown).toEqual(wording);

    const { summary, steps } = await exported(entry!);
    expect([...summary[5]!.matchAll(/(?:Inner|Outer) (?:one|two|three)\./g)].map(([text]) => text)).toEqual(wording);
    const ran = steps.filter(([, , action]) => action !== "Inner detail.");
    expect(ran.map(([, , action]) => action)).toEqual(wording);
    expect(ran.map(([, instruction]) => instruction)).toEqual(wording);
    expect(new Set(steps.map(([number]) => number)).size).toBe(steps.length);
  });

  it("reports each case revision of a legacy suite with its own content and result", async () => {
    const first = saveSteps(addCase("TWICE-001", store.createGroup(workspace, "Twice")), [manual("do", "Do it the old way.")]);
    const second = saveSteps(first, [manual("do", "Do it the new way.")]);
    const batch = await runPlans([plan(first), plan(second)], (planned, position) =>
      unstartedRecord(planned, position === 0 ? "Old broke." : "", position === 0 ? "failed" : "passed"));

    const [old, latest] = batchRuns(batch.batchId);
    expect([old, latest].map((entry) => [entry!.definition.revisionId, entry!.revisionNumber, entry!.runs.map((run) => run.outcome)])).toEqual([
      [first.revisionId, 2, ["failed"]],
      [second.revisionId, 3, ["passed"]],
    ]);
    const before = (await exported(old!)).summary;
    expect(before[5]).toBe("1. Do it the old way.");
    expect(before[7]).toContain("Failed — Old broke.");
    const after = (await exported(latest!)).summary;
    expect(after[5]).toBe("1. Do it the new way.");
    expect(after[7]).not.toContain("Old broke.");
  });

  it("puts each nested occurrence’s own image beside it", async () => {
    const shot = addBlock("SHOT", [{ id: "image", kind: "assert", enabled: true, target: { name: "Result" }, operator: "visible", screenshot: { area: "viewport" } }]);
    const wrap = addBlock("WRAP", [use("inner", shot, "pinned")]);
    const definition = saveSteps(addCase("SHOTS-001", store.createGroup(workspace, "Shots")), [use("one", wrap, "pinned"), use("two", wrap, "pinned")]);
    const batch = await runPlans([plan(definition)], (planned) => {
      const record = unstartedRecord(planned, "", "incomplete");
      return {
        ...record,
        steps: record.steps.map((step, index) => {
          const evidencePath = join(root, `${index}.png`);
          writeFileSync(evidencePath, png(index + 1));
          return { ...step, status: "passed" as const, evidencePath };
        }),
      };
    });
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load((await writeRunWorkbook(batchRuns(batch.batchId)[0]!)) as unknown as ArrayBuffer);
    const sheet = workbook.getWorksheet("Run details")!;
    const widths = sheet.getImages().map(({ imageId, range }) => ({
      step: sheet.getRow(range.tl.nativeRow + 1).getCell(1).text,
      width: Buffer.from(workbook.getImage(Number(imageId)).buffer as unknown as Uint8Array).readUInt32BE(16),
    }));
    expect(widths.map(({ width }) => width)).toEqual([1, 2]);
    expect(new Set(widths.map(({ step }) => step)).size).toBe(2);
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

    const batch = store.listBatches(workspace, environment)[0]!;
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
    expect(store.listBatches(workspace, environment)[0]!.status).toBe("finished");
  });
});
