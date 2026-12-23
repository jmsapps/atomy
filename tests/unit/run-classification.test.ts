import { describe, expect, it } from "vitest";
import { classifyRun, type RunStepRecord } from "@atomy/backend";
import { freezePlan, type CaseDefinition, type Step } from "@atomy/core";

function caseWith(steps: readonly Step[]): CaseDefinition {
  return {
    schemaVersion: 1,
    kind: "case",
    uuid: "9a7b3c21-3a65-4e51-8c82-16307b60b721",
    id: "LOGIN-001",
    name: "Successful login",
    revisionId: "b8605fad-e6f3-4f82-a379-03c3a0dc880d",
    sections: [{ id: "only", name: "Only", steps }],
  };
}

const ACTION: Step = { id: "click", kind: "action", enabled: true, action: "click", target: { name: "Sign in" } };
const CHECK: Step = {
  id: "heading",
  kind: "assert",
  enabled: true,
  target: { role: "heading", name: "Dashboard" },
  operator: "visible",
};
const MANUAL: Step = { id: "by-hand", kind: "manual", enabled: true, description: "Check the inbox." };

function record(stepId: string, status: RunStepRecord["status"], extra: Partial<RunStepRecord> = {}): RunStepRecord {
  return { occurrence: `o/${stepId}`, stepId, instruction: stepId, status, durationMs: 1, ...extra };
}

describe("RUN-05 outcome matrix (ST-7.3)", () => {
  const plan = freezePlan(caseWith([ACTION, CHECK]), { baseUrl: "http://127.0.0.1:5174" });

  it("passes only when every step succeeded and a check passed", () => {
    expect(classifyRun(plan, [record("click", "passed"), record("heading", "passed")])).toEqual({
      outcome: "passed",
      reason: null,
    });
  });

  it("fails on a failed step and names it", () => {
    const outcome = classifyRun(plan, [
      record("click", "passed"),
      record("heading", "failed", { reason: "expected Dashboard, observed Sign in" }),
    ]);
    expect(outcome.outcome).toBe("failed");
    expect(outcome.reason).toContain("observed Sign in");
  });

  it("is incomplete when a step never ran", () => {
    const outcome = classifyRun(plan, [
      record("click", "passed"),
      record("heading", "unexecuted", { reason: "did not run" }),
    ]);
    expect(outcome.outcome).toBe("incomplete");
    expect(outcome.reason).toContain("heading");
  });

  it("cannot pass on actions alone, with no behavioural check", () => {
    const actionsOnly = freezePlan(caseWith([ACTION]), { baseUrl: "http://127.0.0.1:5174" });
    const outcome = classifyRun(actionsOnly, [record("click", "passed")]);
    expect(outcome.outcome).toBe("incomplete");
    expect(outcome.reason).toBe("no behavioural check was executed");
  });

  it("cannot pass while a manual gap remains", () => {
    const withGap = freezePlan(caseWith([ACTION, MANUAL, CHECK]), { baseUrl: "http://127.0.0.1:5174" });
    const outcome = classifyRun(withGap, [
      record("click", "passed"),
      record("by-hand", "manual-gap"),
      record("heading", "passed"),
    ]);
    expect(outcome.outcome).toBe("incomplete");
    expect(outcome.reason).toContain("manual");
  });

  it("cannot pass when the only check was disabled out of the plan", () => {
    const disabledCheck = freezePlan(caseWith([ACTION, { ...CHECK, enabled: false }]), {
      baseUrl: "http://127.0.0.1:5174",
    });
    expect(disabledCheck.steps.map((planned) => planned.stepId)).toEqual(["click"]);
    expect(classifyRun(disabledCheck, [record("click", "passed")]).outcome).toBe("incomplete");
  });

  it("reports cancellation ahead of any other reading", () => {
    const outcome = classifyRun(plan, [
      record("click", "passed"),
      record("heading", "unexecuted", { errorCategory: "cancelled", reason: "the run was cancelled" }),
    ]);
    expect(outcome.outcome).toBe("cancelled");
  });

  it("prefers a real failure over an incomplete reading", () => {
    const outcome = classifyRun(plan, [
      record("click", "failed", { reason: "control not found" }),
      record("heading", "unexecuted", { reason: "did not run" }),
    ]);
    expect(outcome.outcome).toBe("failed");
  });

  it("treats a skipped step as not a pass", () => {
    const outcome = classifyRun(plan, [record("click", "skipped"), record("heading", "passed")]);
    expect(outcome.outcome).not.toBe("passed");
  });
});

describe("RUN-03 precedence for one row", () => {
  const baseUrl = "http://127.0.0.1:5174";

  it("keeps an observed failure ahead of a cancellation", () => {
    const plan = freezePlan(caseWith([ACTION, CHECK]), { baseUrl });
    expect(
      classifyRun(plan, [
        record("click", "failed"),
        record("heading", "unexecuted", { errorCategory: "cancelled" }),
      ]).outcome,
    ).toBe("failed");
  });

  it("is incomplete when a required check is disabled", () => {
    const plan = freezePlan(caseWith([CHECK, { ...CHECK, id: "other", enabled: false }]), { baseUrl });
    expect(classifyRun(plan, [record("heading", "passed")])).toEqual({
      outcome: "incomplete",
      reason: "a required check is disabled",
    });
  });
});
