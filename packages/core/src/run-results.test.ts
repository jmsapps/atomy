import { describe, expect, it } from "vitest";
import { createDraft, insertStep, updateStep, type CaseDraft } from "./case-draft.js";
import { firstFailure, instructionRows, summarize, type RunResult } from "./run-results.js";

function loginDraft(): CaseDraft {
  let draft = createDraft("Login");
  draft = insertStep(draft, "steps", { kind: "action", action: "goto", value: "/login" }).draft;
  draft = insertStep(draft, "steps", {
    kind: "assert",
    target: { role: "heading", name: "Dashboard" },
    operator: "visible",
  }).draft;
  draft = insertStep(draft, "steps", { kind: "screenshot", caption: "the dashboard" }).draft;
  return draft;
}

describe("instruction rows", () => {
  it("numbers every step in runner order and carries expectations and evidence", () => {
    const rows = instructionRows(loginDraft());
    expect(rows.map((row) => row.number)).toEqual([1, 2, 3]);
    expect(rows[0]?.instruction).toBe("Open /login.");
    expect(rows[1]?.expected).toBe("The element is visible.");
    expect(rows[2]?.evidence).toBe("the dashboard");
    expect(rows.every((row) => row.enabled)).toBe(true);
  });

  it("marks a disabled step rather than dropping it", () => {
    const draft = loginDraft();
    const rows = instructionRows(updateStep(draft, "goto-step", { enabled: false }));
    expect(rows).toHaveLength(3);
    expect(rows[0]?.enabled).toBe(false);
  });
});

describe("run summary (RUN-05)", () => {
  const draft = loginDraft();
  const ids = draft.sections[0]!.steps.map((step) => step.id);

  const run = (outcomes: readonly string[], state: RunResult["state"] = "passed"): RunResult => ({
    state,
    steps: ids.map((stepId, index) => ({
      stepId,
      outcome: (outcomes[index] ?? "unexecuted") as never,
    })),
  });

  it("passes only when every step succeeded and a behavioural check ran", () => {
    expect(summarize(draft, run(["passed", "passed", "passed"]))).toBe("passed");
  });

  it("fails when any step failed", () => {
    expect(summarize(draft, run(["passed", "failed", "passed"]))).toBe("failed");
  });

  it("fails when a step never executed", () => {
    expect(summarize(draft, run(["passed", "passed", "unexecuted"]))).toBe("failed");
    expect(summarize(draft, run(["passed", "skipped", "passed"]))).toBe("failed");
  });

  it("cannot pass on evidence alone, without a behavioural check", () => {
    let evidenceOnly = createDraft("Evidence");
    evidenceOnly = insertStep(evidenceOnly, "steps", { kind: "action", action: "goto", value: "/" }).draft;
    evidenceOnly = insertStep(evidenceOnly, "steps", { kind: "screenshot", caption: "the page" }).draft;
    const outcome = summarize(evidenceOnly, {
      state: "passed",
      steps: evidenceOnly.sections[0]!.steps.map((step) => ({ stepId: step.id, outcome: "passed" as const })),
    });
    expect(outcome).toBe("failed");
  });

  it("passes idle, running and cancelled through unchanged", () => {
    expect(summarize(draft, { state: "idle", steps: [] })).toBe("idle");
    expect(summarize(draft, { state: "running", steps: [] })).toBe("running");
    expect(summarize(draft, { state: "cancelled", steps: [] })).toBe("cancelled");
  });

  it("finds the first failing step", () => {
    const result = run(["passed", "failed", "failed"]);
    expect(firstFailure(result)?.stepId).toBe(ids[1]);
    expect(firstFailure({ state: "passed", steps: [] })).toBeUndefined();
  });
});
