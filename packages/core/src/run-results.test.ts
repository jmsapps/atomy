import type { BlockDefinition } from "./blocks.js";
import { manualSteps } from "./manual.js";
import { describe, expect, it } from "vitest";
import {
  createDraft,
  generatedInstruction,
  insertStep,
  instructionFor,
  isOverrideStale,
  updateStep,
  type CaseDraft, type NewStep, type Step,
} from "./case-draft.js";
import {
  INCOMPLETE_REASONS,
  countVerdicts,
  explainOutcome,
  firstFailure,
  rollUpVerdicts,
  summarize,
  VERDICTS,
  type RunResult,
} from "./run-results.js";

function loginDraft(): CaseDraft {
  let draft = createDraft("Login");
  draft = insertStep(draft, "steps", { kind: "action", action: "goto", value: "/login" }).draft;
  draft = insertStep(draft, "steps", {
    kind: "assert",
    target: { role: "heading", name: "Dashboard" },
    operator: "visible",
  }).draft;
  draft = insertStep(draft, "steps", {
    kind: "assert",
    target: { role: "button", name: "Account menu" },
    operator: "visible",
    screenshot: { area: "viewport", caption: "The dashboard" },
  }).draft;
  return draft;
}

describe("instruction rows", () => {
  it("numbers every step in runner order and carries expectations and evidence", () => {
    const rows = manualSteps(loginDraft());
    expect(rows.map((row) => row.number)).toEqual(["1", "2", "3"]);
    expect(rows[0]?.instruction).toBe("Open /login.");
    expect(rows[1]?.expected).toEqual(["The element is visible."]);
    expect(rows[1]?.evidence).toEqual([]);
    expect(rows[2]?.evidence).toEqual(["The dashboard"]);
    expect(rows.every((row) => row.enabled)).toBe(true);
  });

  it("marks a disabled step rather than dropping it", () => {
    const draft = loginDraft();
    const rows = manualSteps(updateStep(draft, "goto-step", { enabled: false }));
    expect(rows).toHaveLength(3);
    expect(rows[0]?.enabled).toBe(false);
  });

  it("names blocks as they are called now, at every level", () => {
    const check = (id: string): Step =>
      ({ id, kind: "assert", enabled: true, operator: "visible", target: { role: "heading", name: id } });
    const use = (id: string): Step =>
      ({ id: `use-${id}`, kind: "block", enabled: true, occurrenceId: `use-${id}`, blockRef: { uuid: id, revisionId: id, name: "Old name" } });
    const block = (id: string, name: string, steps: readonly Step[]): BlockDefinition =>
      ({ schemaVersion: 2, kind: "block", uuid: id, id, name, revisionId: id, inputs: [], steps });
    const blocks = [block("inner", "Fill the form", [check("a"), check("b")]), block("outer", "Sign up", [use("inner"), check("c")])];
    const draft = insertStep(createDraft("Join"), "steps", use("outer")).draft;
    const rows = manualSteps(draft, (binding) => blocks.find(({ uuid }) => uuid === binding.uuid) ?? null);
    expect(rows.map(({ instruction }) => instruction).filter((text) => text.startsWith("Run"))).toEqual([
      "Run the block “Sign up”.",
      "Run the block “Fill the form”.",
    ]);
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

  it("cannot pass without a behavioural check", () => {
    let actionsOnly = createDraft("Actions");
    actionsOnly = insertStep(actionsOnly, "steps", { kind: "action", action: "goto", value: "/" }).draft;
    actionsOnly = insertStep(actionsOnly, "steps", { kind: "action", action: "press", value: "Enter" }).draft;
    const outcome = summarize(actionsOnly, {
      state: "passed",
      steps: actionsOnly.sections[0]!.steps.map((step) => ({ stepId: step.id, outcome: "passed" as const })),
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

describe("instruction preview details (ST-10.5)", () => {
  it("names a check's screenshot after what it shows", () => {
    const captionOf = (step: NewStep) =>
      manualSteps(insertStep(createDraft("Login"), "steps", { ...step, screenshot: { area: "viewport" } }).draft)[0]?.evidence;

    expect(captionOf({ kind: "assert", target: { role: "heading", name: "Dashboard" }, operator: "visible" })).toEqual(["Dashboard"]);
    expect(captionOf({ kind: "assert", property: "url", operator: "contains", expected: "/home" })).toEqual(["Current view"]);
    expect(captionOf({ kind: "assert", target: { name: "Error" }, operator: "hidden" })).toEqual(["Current view"]);
  });

  it("marks every step of a disabled section as disabled", () => {
    let draft = createDraft("Login");
    draft = insertStep(draft, "steps", { kind: "action", action: "goto", value: "/login" }).draft;
    const disabled: CaseDraft = {
      ...draft,
      sections: draft.sections.map((section) => ({ ...section, enabled: false })),
    };
    expect(manualSteps(disabled).every((row) => row.enabled)).toBe(false);
  });
});

describe("reviewed wording (EDIT-03)", () => {
  const base = {
    id: "fill",
    kind: "action" as const,
    enabled: true,
    action: "fill" as const,
    target: { label: "Email" },
    value: "qa@example.test",
  };

  it("is not stale with no override, or with an override just written", () => {
    expect(isOverrideStale(base)).toBe(false);
    const written = { ...base, description: "Enter the account", descriptionBasis: generatedInstruction(base) };
    expect(isOverrideStale(written)).toBe(false);
  });

  it("goes stale when the bound field changes underneath it", () => {
    const written = { ...base, description: "Enter the account", descriptionBasis: generatedInstruction(base) };
    const changed = { ...written, value: "someone.else@example.test" };
    expect(isOverrideStale(changed)).toBe(true);
    // The override still wins until it is reviewed.
    expect(instructionFor(changed)).toBe("Enter the account");
  });

  it("is no longer stale once the wording is reset", () => {
    const written = { ...base, description: "Enter the account", descriptionBasis: generatedInstruction(base) };
    const changed = { ...written, value: "someone.else@example.test" };
    const reset = { ...changed, description: "", descriptionBasis: "" };
    expect(isOverrideStale(reset)).toBe(false);
    expect(instructionFor(reset)).toBe(generatedInstruction(reset));
  });
});

describe("RUN-03 batch verdicts", () => {
  it("takes the first present verdict in the specified order", () => {
    expect(rollUpVerdicts([...VERDICTS].reverse())).toBe("failed");
    for (const [index, verdict] of VERDICTS.entries()) {
      expect(rollUpVerdicts(VERDICTS.slice(index))).toBe(verdict);
    }
    expect(rollUpVerdicts(["passed", "blocked"])).toBe("blocked");
  });

  it("passes only a nonempty selection that entirely passed", () => {
    expect(rollUpVerdicts([])).toBe("not-executed");
    expect(rollUpVerdicts(["passed", "passed"])).toBe("passed");
  });

  it("counts a cancellation that stopped dispatch between rows", () => {
    expect(rollUpVerdicts(["passed", "not-executed"], { cancelledDispatch: true })).toBe("cancelled");
    expect(countVerdicts(["passed", "passed", "failed"])).toMatchObject({ passed: 2, failed: 1, blocked: 0 });
  });
});

describe("explaining a result (RUN-03)", () => {
  const ran = (status: string, reason?: string) => ({
    status,
    instruction: "Select Sign in.",
    ...(reason === undefined ? {} : { reason }),
  });
  const incomplete = (reason: string | null, steps: ReturnType<typeof ran>[]) =>
    explainOutcome({ outcome: "incomplete", reason, steps });

  it("gives each cause of Incomplete its own explanation", () => {
    const two = [ran("passed"), ran("passed")];
    expect(incomplete(INCOMPLETE_REASONS.noChecks, two)).toContain("All 2 steps ran, but this case doesn’t check anything yet.");
    expect(incomplete(INCOMPLETE_REASONS.partialRun, two)).toContain("only some of the steps");
    expect(incomplete(INCOMPLETE_REASONS.disabledCheck, two)).toContain("turned off");
    expect(incomplete("click was skipped", [ran("passed"), ran("skipped")])).toContain("1 of 2 steps did not run");
    expect(incomplete("1 manual step must be performed by hand", [ran("manual-gap")])).toContain("1 step has to be done by hand");
  });

  it("names the failed step and why it failed", () => {
    expect(explainOutcome({ outcome: "failed", reason: "x", steps: [ran("passed"), ran("failed", "Not found.")] })).toBe(
      "Failed at step 2: Select Sign in.\nNot found.",
    );
  });

  it("leaves a pass alone", () => {
    expect(explainOutcome({ outcome: "passed", reason: null, steps: [ran("passed")] })).toBeNull();
  });
});
