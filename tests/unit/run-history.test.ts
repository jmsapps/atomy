import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WorkspaceStore, type RunRecord } from "@atomy/backend";
import { newUuid, type CaseDefinition } from "@atomy/core";

let root: string;
let file: string;
let store: WorkspaceStore;
let workspace: string;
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
    expect(store.latestRun(caseUuid)?.stale).toBe(false);

    // Restoring v2 as v5 makes the old result stale.
    store.restoreRevision(caseUuid, revisions[1]!);
    expect(store.getCase(caseUuid)?.activeNumber).toBe(5);
    expect(store.latestRun(caseUuid)?.stale).toBe(true);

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
    expect(store.latestRun(caseUuid)?.outcome).toBe("passed");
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

  it("returns nothing for an unknown run", () => {
    expect(store.readRun(newUuid())).toBeNull();
    expect(store.latestRun(caseUuid)).toBeNull();
  });
});
