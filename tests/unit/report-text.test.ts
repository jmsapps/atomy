import { describe, expect, it } from "vitest";
import { actualResultFor, actualResultForRows, caseFolder, relativeCasePath } from "@atomy/backend";
import type { StoredRun, StoredRunStep } from "@atomy/backend";

function step(over: Partial<StoredRunStep>): StoredRunStep {
  return {
    occurrence: "case/section/step",
    stepId: "step",
    instruction: "Do it.",
    status: "passed",
    durationMs: 10,
    ...over,
  };
}

function run(over: Partial<StoredRun>): StoredRun {
  return {
    runId: "run-1",
    caseUuid: "case-1",
    revisionId: "rev-1",
    tcid: "LOGIN-001",
    caseName: "Successful login",
    environmentLabel: "Practice",
    baseUrl: "http://127.0.0.1:5174",
    startedAt: "2026-12-17T10:00:00.000Z",
    durationMs: 1200,
    outcome: "passed",
    reason: null,
    stale: false,
    steps: [],
    ...over,
  };
}

describe("Actual Result text (REPORT-03, ST-11.1)", () => {
  it("summarises a pass by what actually ran", () => {
    const text = actualResultFor(
      run({
        outcome: "passed",
        steps: [
          step({ stepId: "open" }),
          step({ stepId: "heading", expected: "visible", observed: "visible" }),
        ],
      }),
    );
    expect(text).toBe("Passed — 2 steps ran, 1 check satisfied");
  });

  it("reports a measured mismatch with expected and observed", () => {
    const text = actualResultFor(
      run({
        outcome: "failed",
        reason: "expected 3 items, observed 2",
        steps: [
          step({ stepId: "open" }),
          step({
            stepId: "count",
            status: "failed",
            expected: "3 matches",
            observed: "2",
            reason: "expected 3 matches, observed 2",
          }),
          step({ stepId: "later", status: "unexecuted", reason: "did not run" }),
        ],
      }),
    );
    expect(text).toContain("Failed");
    expect(text).toContain("expected 3 matches, observed 2");
    expect(text).toContain("at step count");
    expect(text).toContain("1 later step did not run");
  });

  it("gives the reason for a blocked run", () => {
    const text = actualResultFor(
      run({ outcome: "blocked", reason: "qa.username is required but not set" }),
    );
    expect(text).toBe("Blocked — qa.username is required but not set");
  });

  it("gives the reason for a cancelled run", () => {
    const text = actualResultFor(
      run({
        outcome: "cancelled",
        reason: "the run was cancelled",
        steps: [step({ stepId: "open" }), step({ stepId: "later", status: "unexecuted" })],
      }),
    );
    expect(text).toContain("Cancelled");
    expect(text).toContain("the run was cancelled");
  });

  it("gives the reason for an incomplete run rather than implying a pass", () => {
    const text = actualResultFor(
      run({ outcome: "incomplete", reason: "no behavioural check was executed" }),
    );
    expect(text).toBe("Incomplete — no behavioural check was executed");
    expect(text).not.toContain("Passed");
  });

  it("carries a framing warning into the observation", () => {
    const text = actualResultFor(
      run({
        outcome: "passed",
        steps: [
          step({ stepId: "heading", expected: "visible", observed: "visible" }),
          step({
            stepId: "shot",
            observed: "1 of 4 in frame",
            reason: "Framing changed: 1 of 4 landmarks remain (missing Two, Three, Four)",
          }),
        ],
      }),
    );
    expect(text).toContain("Framing changed: 1 of 4");
    expect(text).toContain("missing Two, Three, Four");
  });

  it("never copies Expected as proof when nothing was observed", () => {
    const text = actualResultFor(
      run({
        outcome: "incomplete",
        reason: "heading did not run",
        steps: [step({ stepId: "heading", status: "unexecuted", expected: "visible" })],
      }),
    );
    expect(text).toContain("Incomplete");
    expect(text).not.toMatch(/^Passed/);
    expect(text).toContain("did not run");
  });

  it("falls back to the outcome alone when there is nothing to add", () => {
    expect(actualResultFor(run({ outcome: "blocked", reason: null }))).toBe("Blocked");
  });
});

describe("safe case folders (REPORT-02)", () => {
  it("derives a folder from sheet and TCID", () => {
    expect(caseFolder("Login", "LOGIN-001", new Set())).toBe("login/login-001");
  });

  it("makes unsafe characters safe", () => {
    expect(caseFolder("E2E / Smoke", "../../etc/passwd", new Set())).toBe("e2e-smoke/etc-passwd");
    expect(caseFolder("Tab:1", "ID*?", new Set())).toBe("tab-1/id");
  });

  it("disambiguates similar identifiers that would collide", () => {
    const taken = new Set<string>();
    const first = caseFolder("Login", "LOGIN 001", taken);
    taken.add(first);
    const second = caseFolder("Login", "login-001", taken);
    taken.add(second);
    const third = caseFolder("Login", "LOGIN_001", taken);

    expect(first).toBe("login/login-001");
    expect(second).toBe("login/login-001-2");
    expect(third).toBe("login/login-001-3");
    expect(new Set([first, second, third]).size).toBe(3);
  });

  it("builds a relative path a reader can follow", () => {
    expect(relativeCasePath("login/login-001")).toBe("login/login-001/Results.md");
  });
});

describe("a report describes the run that happened (ST-11.1)", () => {
  it("is unchanged by a later edit to the case", async () => {
    const { WorkspaceStore } = await import("@atomy/backend");
    const { mkdtempSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");

    const root = mkdtempSync(join(tmpdir(), "atomy-report-"));
    const store = new WorkspaceStore(join(root, "workspace.sqlite"));
    try {
      const workspace = store.createWorkspace("Practice").id;
      const uuid = store.createCase(workspace, "LOGIN-001", "Successful login");
      const definition = {
        schemaVersion: 1,
        kind: "case" as const,
        uuid,
        id: "LOGIN-001",
        name: "Successful login",
        revisionId: "00000000-0000-4000-8000-000000000001",
        sections: [
          {
            id: "only",
            name: "Only",
            steps: [
              {
                id: "heading",
                kind: "assert" as const,
                enabled: true,
                target: { role: "heading", name: "Dashboard" },
                property: "text" as const,
                operator: "equals" as const,
                expected: "Dashboards",
              },
            ],
          },
        ],
      };
      const saved = store.saveSnapshot(uuid, definition, { expectedActiveRevisionId: null });

      store.recordRun({
        runId: "run-1",
        caseUuid: uuid,
        tcid: "LOGIN-001",
        caseName: "Successful login",
        revisionId: saved.revisionId,
        environmentLabel: "Practice",
        baseUrl: "http://127.0.0.1:5174",
        startedAt: "2026-12-17T10:00:00.000Z",
        durationMs: 900,
        outcome: "failed",
        reason: "expected Dashboards, observed Dashboard",
        steps: [
          {
            occurrence: `${uuid}/only/heading`,
            stepId: "heading",
            instruction: 'Check that the heading “Dashboard” reads “Dashboards”.',
            status: "failed",
            expected: "Dashboards",
            observed: "Dashboard",
            reason: "expected Dashboards, observed Dashboard",
            durationMs: 500,
          },
        ],
      });

      const before = actualResultFor(store.readRun("run-1")!);
      expect(before).toContain("expected Dashboards, observed Dashboard");

      // Correct the case and save a new revision on top.
      store.saveSnapshot(
        uuid,
        {
          ...definition,
          sections: [
            {
              ...definition.sections[0]!,
              steps: [{ ...definition.sections[0]!.steps[0]!, expected: "Dashboard" }],
            },
          ],
        },
        { expectedActiveRevisionId: saved.revisionId },
      );

      // The earlier report still describes the run that happened.
      const after = store.readRun("run-1")!;
      expect(actualResultFor(after)).toBe(before);
      expect(after.revisionId).toBe(saved.revisionId);
      expect(after.stale).toBe(true);
      expect(after.steps[0]?.instruction).toContain("Dashboards");
    } finally {
      store.close();
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("a case that ran over several dataset rows (REPORT-03, ST-17.1)", () => {
  const row = (id: string, outcome: string, over: Partial<StoredRun> = {}): StoredRun => ({
    ...run(),
    runId: `run-${id}`,
    datasetRowId: id,
    outcome,
    ...over,
  });

  it("reads as one row when only one ran", () => {
    expect(actualResultForRows([row("ada", "passed")])).toBe(actualResultFor(row("ada", "passed")));
  });

  it("counts the outcomes and passes only when every row passed", () => {
    const all = actualResultForRows([row("ada", "passed"), row("bruno", "passed")]);
    expect(all).toContain("Passed — 2 rows: 2 passed");
  });

  it("fails the aggregate when any row failed, and names that row", () => {
    const mixed = actualResultForRows([
      row("ada", "passed"),
      row("bruno", "failed", {
        steps: [
          {
            occurrence: "case/main/search#bruno",
            stepId: "search",
            instruction: "Search.",
            status: "failed",
            expected: "1 match",
            observed: "0 matches",
            durationMs: 10,
          },
        ],
      }),
    ]);
    expect(mixed).toContain("Failed — 2 rows: 1 failed, 1 passed");
    expect(mixed).toContain("row bruno:");
    expect(mixed).toContain("expected 1 match, observed 0 matches");
    // The row that passed is not retold.
    expect(mixed).not.toContain("row ada:");
  });

  it("a blocked row also prevents the aggregate pass", () => {
    const blocked = actualResultForRows([row("ada", "passed"), row("bruno", "blocked")]);
    expect(blocked).toContain("Blocked — 2 rows");
    expect(blocked).toContain("1 blocked");
  });

  it("says nothing happened when no row ran", () => {
    expect(actualResultForRows([])).toBe("Not executed");
  });
});
