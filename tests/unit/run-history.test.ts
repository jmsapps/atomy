import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isBatchAlive, WorkspaceStore, type RunRecord } from "@atomy/backend";
import { newUuid, type CaseDefinition } from "@atomy/core";
import { useEnvironment } from "../support/environments.js";

let root: string;
let file: string;
let store: WorkspaceStore;
let workspace: string;
let environment: string;
let caseUuid: string;

function definitionFor(uuid: string, name: string): CaseDefinition {
  return {
    schemaVersion: 1,
    kind: "case",
    uuid,
    id: "LOGIN-001",
    name,
    revisionId: newUuid(),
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
            operator: "visible",
          },
        ],
      },
    ],
  };
}

function runFor(revisionId: string, outcome: RunRecord["outcome"], startedAt: string): RunRecord {
  return {
    runId: newUuid(),
    caseUuid,
    tcid: "LOGIN-001",
    caseName: "Successful login",
    revisionId,
    environmentId: environment,
    environmentLabel: "Practice",
    baseUrl: "http://127.0.0.1:5174",
    startedAt,
    durationMs: 1234,
    outcome,
    reason: outcome === "failed" ? "expected Dashboards, observed Dashboard" : null,
    steps: [
      {
        occurrence: `${caseUuid}/only/open`,
        stepId: "open",
        instruction: "Open /login.",
        status: "passed",
        durationMs: 10,
      },
      {
        occurrence: `${caseUuid}/only/heading`,
        stepId: "heading",
        instruction: "Check that the heading “Dashboard” is visible.",
        status: outcome === "failed" ? "failed" : "passed",
        expected: outcome === "failed" ? "Dashboards" : "visible",
        observed: "Dashboard",
        ...(outcome === "failed" ? { reason: "expected Dashboards, observed Dashboard" } : {}),
        durationMs: 20,
      },
    ],
  };
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "atomy-runs-"));
  file = join(root, "workspace.sqlite");
  store = new WorkspaceStore(file);
  workspace = store.createWorkspace("Practice").id;
  environment = useEnvironment(store, workspace);
  caseUuid = store.createCase(workspace, "LOGIN-001", "Successful login");
});

afterEach(() => {
  store.close();
  rmSync(root, { recursive: true, force: true });
});

describe("run history (ST-7.4)", () => {
  it("keeps a past run against the revision it ran, and marks it stale after a restore", () => {
    // Save through v4.
    let expected: string | null = null;
    const revisions: string[] = [];
    for (const name of ["v1", "v2", "v3", "v4"]) {
      const saved = store.saveSnapshot(caseUuid, definitionFor(caseUuid, name), {
        expectedActiveRevisionId: expected,
      });
      expected = saved.revisionId;
      revisions.push(saved.revisionId);
    }
    const v4 = revisions[3]!;

    // A failing run against v4.
    const run = runFor(v4, "failed", "2026-12-16T10:00:00.000Z");
    store.recordRun(run);
    expect(store.latestRun(caseUuid, environment)?.stale).toBe(false);

    // Restoring v2 as v5 makes the old result stale.
    store.restoreRevision(caseUuid, revisions[1]!);
    expect(store.getCase(caseUuid)?.activeNumber).toBe(5);
    expect(store.latestRun(caseUuid, environment)?.stale).toBe(true);

    // The record survives a restart unchanged.
    store.close();
    store = new WorkspaceStore(file);

    const reopened = store.readRun(run.runId);
    expect(reopened).not.toBeNull();
    expect(reopened!.revisionId).toBe(v4);
    expect(reopened!.outcome).toBe("failed");
    expect(reopened!.reason).toContain("observed Dashboard");
    expect(reopened!.stale).toBe(true);
    // The original instructions and the failing step are intact.
    expect(reopened!.steps.map((step) => step.instruction)).toEqual([
      "Open /login.",
      "Check that the heading “Dashboard” is visible.",
    ]);
    const failure = reopened!.steps.find((step) => step.stepId === "heading");
    expect(failure?.status).toBe("failed");
    expect(failure?.expected).toBe("Dashboards");
  });

  it("lists runs newest first and reports the latest", () => {
    const saved = store.saveSnapshot(caseUuid, definitionFor(caseUuid, "v1"), {
      expectedActiveRevisionId: null,
    });
    store.recordRun(runFor(saved.revisionId, "failed", "2026-12-16T10:00:00.000Z"));
    store.recordRun(runFor(saved.revisionId, "passed", "2026-12-16T11:00:00.000Z"));

    const runs = store.listRuns(caseUuid);
    expect(runs).toHaveLength(2);
    expect(runs[0]?.outcome).toBe("passed");
    expect(store.latestRun(caseUuid, environment)?.outcome).toBe("passed");
    expect(runs.every((entry) => entry.stale === false)).toBe(true);
  });

  it("a later save does not rewrite a past run", () => {
    const first = store.saveSnapshot(caseUuid, definitionFor(caseUuid, "v1"), {
      expectedActiveRevisionId: null,
    });
    const run = runFor(first.revisionId, "passed", "2026-12-16T10:00:00.000Z");
    store.recordRun(run);

    store.saveSnapshot(caseUuid, definitionFor(caseUuid, "v2"), {
      expectedActiveRevisionId: first.revisionId,
    });

    const reopened = store.readRun(run.runId)!;
    expect(reopened.revisionId).toBe(first.revisionId);
    expect(reopened.caseName).toBe("Successful login");
    expect(reopened.stale).toBe(true);
  });

  it("groups the rows of the latest batch and leaves out other cases and earlier runs", () => {
    const { revisionId } = store.saveSnapshot(caseUuid, definitionFor(caseUuid, "v1"), { expectedActiveRevisionId: null });
    const other = store.createCase(workspace, "OTHER", "Other");
    store.recordRun(runFor(revisionId, "passed", "2026-12-16T09:00:00.000Z"));
    const row = (id: string, outcome: RunRecord["outcome"], minute: number, uuid = caseUuid) => ({
      ...runFor(revisionId, outcome, `2026-12-16T10:0${minute}:00.000Z`),
      caseUuid: uuid,
      datasetRowId: id,
    });
    const runs = [row("first", "failed", 1), row("second", "passed", 2), row("elsewhere", "passed", 3, other)];
    store.createBatch({
      batchId: "batch",
      workspaceId: workspace,
      environmentId: environment,
      startedAt: "2026-12-16T10:00:00.000Z",
      ownerPid: process.pid,
      frozen: "{}",
      rows: runs.map((planned) => ({ planned, groupName: "Ungrouped" })),
    });
    store.completeBatchRow("batch", 0, runs[0]!);
    expect(store.latestRunRows(caseUuid, environment).map((run) => run.datasetRowId)).toEqual(["first"]);
    store.completeBatchRow("batch", 1, runs[1]!);
    store.completeBatchRow("batch", 2, runs[2]!);
    expect(store.latestRunRows(caseUuid, environment).map((run) => run.datasetRowId)).toEqual(["first", "second"]);

    store.recordRun(runFor(revisionId, "passed", "2026-12-16T11:00:00.000Z"));
    expect(store.latestRunRows(caseUuid, environment)).toHaveLength(1);
  });

  it("returns nothing for an unknown run", () => {
    expect(store.readRun(newUuid())).toBeNull();
    expect(store.latestRunRows(caseUuid, environment)).toEqual([]);
    expect(store.latestRun(caseUuid, environment)).toBeNull();
  });
});

describe("finding earlier results (REPORT-02, ST-17.2)", () => {
  function record(over: Partial<StoredRun> & { caseUuid: string; revisionId: string }): void {
    store.recordRun({
      runId: newUuid(),
      tcid: "CUST-001",
      caseName: "Customer search",
      environmentId: environment,
      environmentLabel: "Practice",
      baseUrl: "http://127.0.0.1:5174",
      startedAt: "2026-12-10T10:00:00.000Z",
      durationMs: 100,
      outcome: "passed",
      reason: null,
      datasetRowId: null,
      profile: "desktop",
      blockPins: [],
      steps: [],
      ...over,
    });
  }

  function seedTwoRevisions(): { caseUuid: string; first: string; second: string } {
    const caseUuid = store.createCase(workspace, "CUST-001", "Customer search");
    const first = store.saveSnapshot(caseUuid, definitionFor(caseUuid, "CUST-001")).revisionId;
    const second = store.saveSnapshot(
      caseUuid,
      { ...definitionFor(caseUuid, "CUST-001"), name: "Customer search v2" },
      { expectedActiveRevisionId: first },
    ).revisionId;
    return { caseUuid, first, second };
  }

  it("filters by revision, so an older run stays findable after the active one moves", () => {
    const { caseUuid, first, second } = seedTwoRevisions();
    record({ caseUuid, revisionId: first, outcome: "failed" });
    record({ caseUuid, revisionId: second, outcome: "passed" });

    const older = store.findRuns(workspace, { revisionId: first });
    expect(older).toHaveLength(1);
    expect(older[0]?.outcome).toBe("failed");
    // LIB-01: a result for an older revision is still marked stale.
    expect(older[0]?.stale).toBe(true);
    expect(store.findRuns(workspace, { revisionId: second })[0]?.stale).toBe(false);
  });

  it("filters by outcome and by date, and combines them", () => {
    const { caseUuid, first, second } = seedTwoRevisions();
    record({ caseUuid, revisionId: first, outcome: "failed", startedAt: "2026-12-01T09:00:00.000Z" });
    record({ caseUuid, revisionId: second, outcome: "failed", startedAt: "2026-12-20T09:00:00.000Z" });
    record({ caseUuid, revisionId: second, outcome: "passed", startedAt: "2026-12-20T10:00:00.000Z" });

    expect(store.findRuns(workspace, { outcome: "failed" })).toHaveLength(2);
    expect(store.findRuns(workspace, { from: "2026-12-15T00:00:00.000Z" })).toHaveLength(2);
    expect(
      store.findRuns(workspace, { outcome: "failed", from: "2026-12-15T00:00:00.000Z" }),
    ).toHaveLength(1);
    // A bare date on the upper bound covers the whole day.
    expect(store.findRuns(workspace, { to: "2026-12-20" })).toHaveLength(3);
    expect(store.findRuns(workspace, { to: "2026-12-01" })).toHaveLength(1);
  });

  it("filters by dataset row", () => {
    const { caseUuid, second } = seedTwoRevisions();
    record({ caseUuid, revisionId: second, datasetRowId: "ada" });
    record({ caseUuid, revisionId: second, datasetRowId: "bruno" });
    expect(store.findRuns(workspace, { datasetRowId: "bruno" })).toHaveLength(1);
  });

  it("keeps the executed snapshot reachable from an old failure", () => {
    const { caseUuid, first, second } = seedTwoRevisions();
    record({ caseUuid, revisionId: first, outcome: "failed" });

    const failure = store.findRuns(workspace, { outcome: "failed" })[0]!;
    // The run names the revision it executed, and that revision still reads.
    expect(failure.revisionId).toBe(first);
    expect(store.readRevision(failure.revisionId)?.name).toBe("CUST-001");
    expect(store.readActive(caseUuid)?.name).toBe("Customer search v2");
    expect(second).not.toBe(first);
  });

  it("keeps the profile and row of an old run available", () => {
    const { caseUuid, second } = seedTwoRevisions();
    record({ caseUuid, revisionId: second, datasetRowId: "ada", profile: "desktop-dark" });
    const found = store.findRuns(workspace, { datasetRowId: "ada" })[0]!;
    expect(found.profile).toBe("desktop-dark");
    expect(found.datasetRowId).toBe("ada");
  });

  it("sees nothing from another workspace", () => {
    const { caseUuid, second } = seedTwoRevisions();
    record({ caseUuid, revisionId: second });
    const other = store.createWorkspace("Other").id;
    expect(store.findRuns(other)).toEqual([]);
    expect(store.findRuns(workspace)).toHaveLength(1);
  });
});

describe("interrupted batches (ST-14.2, MVP-15)", () => {
  const exitedPid = (): number => spawnSync(process.execPath, ["-e", ""]).pid!;

  function startBatch(ownerPid: number): string {
    const batchId = newUuid();
    const revisionId = newUuid();
    const planned = () => ({ ...runFor(revisionId, "not-executed", "2026-12-20T09:00:00.000Z") });
    store.createBatch({
      batchId,
      workspaceId: workspace,
      environmentId: environment,
      startedAt: "2026-12-20T09:00:00.000Z",
      ownerPid,
      frozen: "{}",
      rows: [planned(), planned(), planned()].map((row) => ({ groupName: "Smoke", planned: row })),
    });
    store.completeBatchRow(batchId, 0, { ...store.listBatches(workspace, environment)[0]!.rows[0]!.planned, outcome: "passed" });
    store.activateBatchRow(batchId, 1);
    return batchId;
  }

  it("removes a deleted case's runs and a batch that held nothing else", () => {
    startBatch(exitedPid());
    store.deleteCase(caseUuid);
    expect(store.listRuns(caseUuid)).toHaveLength(0);
    expect(store.listBatches(workspace, environment)).toHaveLength(0);
  });

  it("keeps completed rows and explains the unfinished ones after a restart", () => {
    startBatch(exitedPid());
    store.close();
    store = new WorkspaceStore(file);

    expect(store.recoverInterruptedBatches(isBatchAlive)).toBe(1);

    const [batch] = store.listBatches(workspace, environment);
    expect(batch!.status).toBe("interrupted");
    expect(batch!.rows.map((row) => row.run?.outcome)).toEqual(["passed", "blocked", "not-executed"]);
    expect(batch!.rows[1]!.run!.reason).toContain("Start a new run");
    expect(store.recoverInterruptedBatches(isBatchAlive)).toBe(0);
    expect(store.listRuns(caseUuid)).toHaveLength(3);
  });

  it("leaves a batch another live process owns alone", () => {
    startBatch(process.ppid);
    expect(store.recoverInterruptedBatches(isBatchAlive)).toBe(0);
    expect(store.listBatches(workspace, environment)[0]!.status).toBe("running");
  });
});
