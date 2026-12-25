import { describe, expect, it } from "vitest";
import {
  blockRevisionDiff,
  blockUses,
  type BlockBinding,
  remapPins,
  setBlockPolicy,
  detachOccurrence,
  expandCase,
  extractBlock,
  previewBlock,
  swapOccurrence,
  upgradeOccurrences,
  validateBinding,
  validateBlock,
  ExpansionError,
  MAX_BLOCK_DEPTH,
  MAX_EXPANDED_STEPS,
  type BlockDefinition,
  type BlockResolver,
  followsLatest,
  occurrenceOutline,
  stageBlock,
  unlockedInputs,
} from "./blocks.js";
import { freezePlan } from "./run-plan.js";
import { validateDefinition, type CaseDefinition } from "./definition.js";
import { resolveInstructions } from "./instructions.js";
import { definitionToDraft, draftErrors, type Step } from "./case-draft.js";

const LOGIN: BlockDefinition = {
  schemaVersion: 1,
  kind: "block",
  uuid: "block-login",
  id: "BLK-LOGIN",
  name: "Sign in",
  revisionId: "block-rev-1",
  inputs: [
    { name: "username", type: "credential", required: true },
    { name: "password", type: "credential", required: true },
    { name: "landing", type: "choice", required: false, allowed: ["Dashboard", "Customers"], default: "Dashboard" },
  ],
  steps: [
    { id: "open", kind: "action", enabled: true, action: "goto", value: "/login" },
    {
      id: "user",
      kind: "action",
      enabled: true,
      action: "fill",
      target: { role: "textbox", name: "Email" },
      value: "{input: username}",
    },
    {
      id: "pass",
      kind: "action",
      enabled: true,
      action: "fill",
      target: { role: "textbox", name: "Password" },
      value: "{input: password}",
    },
    {
      id: "landed",
      kind: "assert",
      enabled: true,
      operator: "visible",
      target: { role: "heading", name: "{input: landing}" },
    },
  ],
};

function reference(occurrenceId: string, bindings: Record<string, string>): Step {
  return {
    id: occurrenceId,
    kind: "block",
    enabled: true,
    occurrenceId,
    blockRef: { uuid: LOGIN.uuid, revisionId: LOGIN.revisionId, id: LOGIN.id, name: LOGIN.name },
    bindings,
  };
}

const CREDENTIALS = {
  username: "{credential: qa.username}",
  password: "{credential: qa.password}",
};

function caseWith(steps: readonly Step[]): CaseDefinition {
  return {
    schemaVersion: 1,
    kind: "case",
    uuid: "case-1",
    id: "CUST-001",
    name: "Customer journey",
    revisionId: "case-rev-1",
    sections: [{ id: "main", name: "Main", steps: [...steps] }],
  };
}

const resolve = (binding: { uuid: string; revisionId: string }): BlockDefinition | null =>
  binding.uuid === LOGIN.uuid && binding.revisionId === LOGIN.revisionId ? LOGIN : null;

describe("a block declares what it needs (BLK-01)", () => {
  it("accepts a well-formed block", () => {
    expect(validateBlock(LOGIN)).toEqual([]);
  });

  it("rejects a step that references an input the block does not declare", () => {
    const errors = validateBlock({
      ...LOGIN,
      steps: [{ id: "x", kind: "action", enabled: true, action: "press", value: "{input: missing}" }],
    });
    expect(errors.map((error) => error.reason)).toContain("unknown input missing");
  });

  it("rejects a choice input with no allowed values, and a default outside them", () => {
    const noValues = validateBlock({
      ...LOGIN,
      inputs: [{ name: "landing", type: "choice", required: false }],
      steps: [{ id: "x", kind: "manual", enabled: true, description: "by hand" }],
    });
    expect(noValues.map((error) => error.field)).toContain("allowed");

    const badDefault = validateBlock({
      ...LOGIN,
      inputs: [{ name: "landing", type: "choice", required: false, allowed: ["A"], default: "B" }],
      steps: [{ id: "x", kind: "manual", enabled: true, description: "by hand" }],
    });
    expect(badDefault.map((error) => error.reason)).toContain("default B is not allowed");
  });

  it("refuses a default on a credential input (DATA-03)", () => {
    const errors = validateBlock({
      ...LOGIN,
      inputs: [{ name: "password", type: "credential", required: true, default: "hunter2" }],
      steps: [{ id: "x", kind: "manual", enabled: true, description: "by hand" }],
    });
    expect(errors.map((error) => error.reason)).toContain(
      "a credential input must not carry a default value",
    );
  });

  it("accepts a block that contains another block", () => {
    expect(validateBlock({ ...LOGIN, steps: [...LOGIN.steps, reference("inner", CREDENTIALS)] })).toEqual([]);
  });

  it("refuses a nested reference with no pinned revision", () => {
    const errors = validateBlock({
      ...LOGIN,
      steps: [{ id: "inner", kind: "block", enabled: true, occurrenceId: "inner" }],
    });
    expect(errors.map((error) => error.reason)).toContain("a block step must pin a revision");
  });

  it("refuses two steps that share one id (DATA-04)", () => {
    const errors = validateBlock({
      ...LOGIN,
      steps: [LOGIN.steps[0]!, { ...LOGIN.steps[1]!, id: "open" }],
    });
    expect(errors.map((error) => error.reason)).toContain("duplicate step id open");
  });
});

describe("binding a block (BLK-03)", () => {
  it("reports a required input that was never bound", () => {
    const problems = validateBinding(LOGIN, reference("login-1", { username: CREDENTIALS.username }));
    expect(problems.map((problem) => problem.reason)).toEqual(["password is required"]);
  });

  it("rejects a value the input does not allow", () => {
    const problems = validateBinding(LOGIN, reference("login-1", { ...CREDENTIALS, landing: "Invoices" }));
    expect(problems[0]?.reason).toBe("Invoices is not one of Dashboard, Customers");
  });

  it("rejects a literal where a credential belongs (DATA-03)", () => {
    const problems = validateBinding(
      LOGIN,
      reference("login-1", { ...CREDENTIALS, password: "hunter2" }),
    );
    expect(problems[0]?.reason).toBe("password must bind a session credential, not a value");
  });

  it("rejects an input the block does not have", () => {
    const problems = validateBinding(LOGIN, reference("login-1", { ...CREDENTIALS, colour: "red" }));
    expect(problems.map((problem) => problem.input)).toEqual(["colour"]);
  });

  it("accepts a binding that leans on a default", () => {
    expect(validateBinding(LOGIN, reference("login-1", CREDENTIALS))).toEqual([]);
  });
});

describe("expanding references (DATA-04)", () => {
  it("gives two bindings of one block distinct occurrence paths (AT-05)", () => {
    const expanded = expandCase(
      caseWith([
        reference("login-1", CREDENTIALS),
        reference("login-2", { ...CREDENTIALS, landing: "Customers" }),
      ]),
      resolve,
    );

    expect(expanded).toHaveLength(8);
    expect(expanded[0]?.occurrence).toBe("case-1/main/login-1/open");
    expect(expanded[4]?.occurrence).toBe("case-1/main/login-2/open");
    expect(new Set(expanded.map((entry) => entry.occurrence)).size).toBe(8);
  });

  it("fills each occurrence with its own bound values", () => {
    const expanded = expandCase(
      caseWith([
        reference("login-1", CREDENTIALS),
        reference("login-2", { ...CREDENTIALS, landing: "Customers" }),
      ]),
      resolve,
    );
    expect(expanded[3]?.step.target?.name).toBe("Dashboard");
    expect(expanded[7]?.step.target?.name).toBe("Customers");
  });

  it("marks expanded steps read-only and keeps case steps editable (BLK-02)", () => {
    const own: Step = { id: "own", kind: "manual", enabled: true, description: "by hand" };
    const expanded = expandCase(caseWith([reference("login-1", CREDENTIALS), own]), resolve);
    expect(expanded[0]?.readOnly).toBe(true);
    expect(expanded.at(-1)?.readOnly).toBe(false);
    expect(expanded.at(-1)?.occurrence).toBe("case-1/main/own");
  });

  it("names the dependency path when the pinned revision is missing", () => {
    const missing = caseWith([
      {
        ...reference("login-1", CREDENTIALS),
        blockRef: { uuid: LOGIN.uuid, revisionId: "gone", id: LOGIN.id },
      },
    ]);
    expect(() => expandCase(missing, resolve)).toThrow(ExpansionError);
    try {
      expandCase(missing, resolve);
    } catch (cause) {
      expect((cause as ExpansionError).path).toBe("CUST-001 → main → BLK-LOGIN[login-1]");
      expect((cause as ExpansionError).message).toContain("revision gone is not available");
    }
  });

  it("refuses to expand a binding that is not valid", () => {
    expect(() => expandCase(caseWith([reference("login-1", {})]), resolve)).toThrow(
      /username is required; password is required/,
    );
  });

  it("drops a step the block itself disabled", () => {
    const partial: BlockDefinition = {
      ...LOGIN,
      steps: LOGIN.steps.map((step) => (step.id === "landed" ? { ...step, enabled: false } : step)),
    };
    const expanded = expandCase(caseWith([reference("login-1", CREDENTIALS)]), () => partial);
    expect(expanded.map((entry) => entry.step.id)).toEqual(["open", "user", "pass"]);
  });
});

describe("running a case that references a block", () => {
  it("freezes the expanded steps, with the credentials the block needs", () => {
    const plan = freezePlan(caseWith([reference("login-1", CREDENTIALS)]), {
      baseUrl: "http://127.0.0.1:5174",
      resolveBlock: resolve,
    });
    expect(plan.steps.map((planned) => planned.occurrence)).toEqual([
      "case-1/main/login-1/open",
      "case-1/main/login-1/user",
      "case-1/main/login-1/pass",
      "case-1/main/login-1/landed",
    ]);
    expect(plan.requiredCredentials).toEqual(["qa.password", "qa.username"]);
  });

  it("keeps the instruction free of any value (FORM-05)", () => {
    const plan = freezePlan(caseWith([reference("login-1", CREDENTIALS)]), {
      baseUrl: "http://127.0.0.1:5174",
      resolveBlock: resolve,
    });
    const text = plan.steps.map((planned) => planned.instruction).join("\n");
    expect(text).toContain("the session username");
    expect(text).not.toContain("{credential:");
    expect(text).not.toContain("{input:");
  });
});

describe("a case holding a reference (BLK-02)", () => {
  it("is only valid when the reference pins a revision", () => {
    const unpinned = caseWith([
      { id: "login-1", kind: "block", enabled: true, occurrenceId: "login-1" },
    ]);
    expect(validateDefinition(unpinned).map((error) => error.reason)).toContain(
      "a block step must pin a revision",
    );
  });

  it("rejects two insertions that share one occurrence (BLK-03)", () => {
    const clashing = caseWith([
      reference("login-1", CREDENTIALS),
      { ...reference("login-1", CREDENTIALS), id: "second" },
    ]);
    expect(validateDefinition(clashing).map((error) => error.reason)).toContain(
      "duplicate occurrence login-1",
    );
  });
});

describe("extracting a block from a case (BLK-01)", () => {
  const source = caseWith([
    { id: "open", kind: "action", enabled: true, action: "goto", value: "/login" },
    {
      id: "user",
      kind: "action",
      enabled: true,
      action: "fill",
      target: { role: "textbox", name: "Email" },
      value: "{credential: qa.username}",
    },
    { id: "after", kind: "manual", enabled: true, description: "Carry on by hand." },
  ]);

  const extracted = extractBlock(source, ["open", "user"], {
    uuid: "block-new",
    id: "BLK-LOGIN",
    name: "Sign in",
    revisionId: "block-rev-1",
  });

  it("locks the saved value to the block by its reference", () => {
    expect(extracted.block.inputs).toEqual([]);
    expect(extracted.block.steps[1]?.value).toBe("{credential: qa.username}");
    expect(extracted.definition.sections[0]!.steps[0]?.bindings).toEqual({});
  });

  it("leaves one reference where the steps were, and keeps the rest", () => {
    const steps = extracted.definition.sections[0]!.steps;
    expect(steps.map((step) => step.id)).toEqual(["BLK-LOGIN-1", "after"]);
    expect(steps[0]?.blockRef?.revisionId).toBe("block-rev-1");
  });

  it("produces a block and a case that both validate, and expand back", () => {
    expect(validateBlock(extracted.block)).toEqual([]);
    expect(validateDefinition(extracted.definition)).toEqual([]);

    const expanded = expandCase(extracted.definition, () => extracted.block);
    expect(expanded.map((entry) => entry.occurrence)).toEqual([
      "case-1/main/BLK-LOGIN-1/open",
      "case-1/main/BLK-LOGIN-1/user",
      "case-1/main/after",
    ]);
    expect(expanded[1]?.step.value).toBe("{credential: qa.username}");
  });
});

describe("previewing a block before binding it (BLK-01)", () => {
  it("shows concrete instructions for the values that are bound", () => {
    const preview = previewBlock(LOGIN, { ...CREDENTIALS, landing: "Customers" });
    expect(preview[3]?.target?.name).toBe("Customers");
    expect(preview[1]?.value).toBe("{credential: qa.username}");
  });

  it("leaves an unbound reference visible rather than guessing", () => {
    const preview = previewBlock(LOGIN, {});
    expect(preview[1]?.value).toBe("{input: username}");
    expect(preview[3]?.target?.name).toBe("Dashboard");
  });
});

describe("detaching one occurrence (BLK-02)", () => {
  const twice = caseWith([
    reference("login-1", CREDENTIALS),
    reference("login-2", { ...CREDENTIALS, landing: "Customers" }),
  ]);

  it("replaces the chosen occurrence with independent steps and leaves the other", () => {
    const detached = detachOccurrence(twice, "login-1", resolve);
    const steps = detached.sections[0]!.steps;

    expect(steps.map((step) => step.id)).toEqual([
      "login-1-1",
      "login-1-2",
      "login-1-3",
      "login-1-4",
      "login-2",
    ]);
    expect(steps.at(-1)?.kind).toBe("block");
    expect(steps.at(-1)?.blockRef?.revisionId).toBe(LOGIN.revisionId);
  });

  it("keeps the values the occurrence was bound with, not the references", () => {
    const detached = detachOccurrence(twice, "login-1", resolve);
    const steps = detached.sections[0]!.steps;
    expect(steps[1]?.value).toBe("{credential: qa.username}");
    expect(steps[3]?.target?.name).toBe("Dashboard");
    expect(JSON.stringify(steps.slice(0, 4))).not.toContain("{input:");
  });

  it("records where the copy came from (BLK-02 provenance)", () => {
    const detached = detachOccurrence(twice, "login-1", resolve);
    expect(detached.sections[0]!.steps[0]?.detachedFrom).toEqual({
      uuid: LOGIN.uuid,
      revisionId: LOGIN.revisionId,
      id: LOGIN.id,
    });
  });

  it("leaves a case a detached copy can be saved and run from", () => {
    const detached = detachOccurrence(twice, "login-1", resolve);
    expect(validateDefinition(detached)).toEqual([]);
    const expanded = expandCase(detached, resolve);
    expect(expanded).toHaveLength(8);
    expect(expanded[0]?.readOnly).toBe(false);
    expect(expanded[4]?.readOnly).toBe(true);
  });
});

describe("a detached copy keeps the links inside it (ST-12.1, PROJ-05)", () => {
  /** A block whose evidence follows the check in the same block. */
  const EVIDENCED: BlockDefinition = {
    ...LOGIN,
    uuid: "block-evidenced",
    id: "BLK-EVIDENCED",
    revisionId: "evidenced-rev-1",
    inputs: [],
    steps: [
      { id: "check", kind: "assert", enabled: true, operator: "visible", target: { name: "Total" } },
      { id: "shot", kind: "screenshot", enabled: true, caption: "the total", after: "check" },
    ],
  };

  const resolveEvidenced: BlockResolver = (binding) =>
    binding.uuid === EVIDENCED.uuid ? EVIDENCED : null;

  function used(occurrenceId: string): Step {
    return {
      id: occurrenceId,
      kind: "block",
      enabled: true,
      occurrenceId,
      blockRef: { uuid: EVIDENCED.uuid, revisionId: EVIDENCED.revisionId, id: EVIDENCED.id },
    };
  }

  it("points the copied evidence at the copied check, not the block's own step", () => {
    const detached = detachOccurrence(caseWith([used("totals-1")]), "totals-1", resolveEvidenced);
    const steps = detached.sections[0]!.steps;

    expect(steps.map((step) => step.id)).toEqual(["totals-1-1", "totals-1-2"]);
    expect(steps[1]?.after).toBe("totals-1-1");
    // The link resolves inside the case, so the copy needs no repair before saving.
    expect(validateDefinition(detached)).toEqual([]);
    expect([...draftErrors(definitionToDraft(detached)).keys()]).toEqual([]);
  });

  it("keeps each use's links inside that use when the same block is detached twice", () => {
    const twiceOver = caseWith([used("totals-1"), used("totals-2")]);
    const once = detachOccurrence(twiceOver, "totals-1", resolveEvidenced);
    const steps = detachOccurrence(once, "totals-2", resolveEvidenced).sections[0]!.steps;

    expect(steps.map((step) => step.after)).toEqual([undefined, "totals-1-1", undefined, "totals-2-1"]);
  });

  it("leaves a link that pointed outside the copy for review rather than dropping it", () => {
    const outward: BlockDefinition = {
      ...EVIDENCED,
      revisionId: "evidenced-rev-2",
      steps: [{ id: "shot", kind: "screenshot", enabled: true, caption: "the total", after: "elsewhere" }],
    };
    const detached = detachOccurrence(
      caseWith([{ ...used("totals-1"), blockRef: { uuid: outward.uuid, revisionId: outward.revisionId } }]),
      "totals-1",
      (binding) => (binding.revisionId === outward.revisionId ? outward : null),
    );
    expect(detached.sections[0]!.steps[0]?.after).toBe("elsewhere");
  });
});

describe("where a detached copy is numbered (ST-12.1, PROJ-05)", () => {
  const twice = caseWith([
    reference("login-1", CREDENTIALS),
    reference("login-2", { ...CREDENTIALS, landing: "Customers" }),
  ]);

  function numbered(definition: CaseDefinition): readonly (readonly string[])[] {
    return definition.sections.flatMap((section) =>
      resolveInstructions(section).map((instruction) => instruction.operationIds),
    );
  }

  it("turns a whole block row into one numbered step per copied step", () => {
    const grouped: CaseDefinition = {
      ...twice,
      sections: twice.sections.map((section) => ({
        ...section,
        instructions: [
          { id: "step-login-1", text: "Sign in.", operationIds: ["login-1"] },
          { id: "step-login-2", text: "Sign in again.", operationIds: ["login-2"] },
        ],
      })),
    };

    const detached = detachOccurrence(grouped, "login-1", resolve);
    expect(numbered(detached)).toEqual([
      ["login-1-1"],
      ["login-1-2"],
      ["login-1-3"],
      ["login-1-4"],
      ["login-2"],
    ]);
  });

  it("keeps a reference inside a larger step in that step, with its neighbours", () => {
    const inside: CaseDefinition = {
      ...twice,
      sections: twice.sections.map((section) => ({
        ...section,
        steps: [
          ...section.steps,
          { id: "note", kind: "manual" as const, enabled: true, description: "Check the banner." },
        ],
        instructions: [
          { id: "step-login-1", text: "Sign in.", operationIds: ["login-1"] },
          { id: "step-both", text: "Sign in again and look.", operationIds: ["login-2", "note"] },
        ],
      })),
    };

    const detached = detachOccurrence(inside, "login-2", resolve);
    expect(numbered(detached)).toEqual([
      ["login-1"],
      ["login-2-1", "login-2-2", "login-2-3", "login-2-4", "note"],
    ]);
  });
});

describe("numbering an expansion in place (ST-12.1, PROJ-05)", () => {
  it("numbers the children of step 2 as 2.1 and 2.2", () => {
    const outline = occurrenceOutline(
      ["case-1/main/login-1/open", "case-1/main/login-1/user"],
      2,
    );
    expect(outline.map((entry) => entry.number)).toEqual(["2.1", "2.2"]);
    expect(outline.map((entry) => entry.depth)).toEqual([1, 1]);
  });

  it("carries a nested block on from the number of the reference inside it", () => {
    const outline = occurrenceOutline(
      [
        "case-1/main/flow-1/open",
        "case-1/main/flow-1/credentials/user",
        "case-1/main/flow-1/credentials/pass",
        "case-1/main/flow-1/submit",
      ],
      3,
    );
    expect(outline.map((entry) => entry.number)).toEqual(["3.1", "3.2.1", "3.2.2", "3.3"]);
    expect(outline.map((entry) => entry.depth)).toEqual([1, 2, 2, 1]);
  });

  it("has nothing to number for a reference that expands to nothing", () => {
    expect(occurrenceOutline([], 1)).toEqual([]);
  });
});

describe("what an upgrade would change (BLK-04)", () => {
  const next: BlockDefinition = {
    ...LOGIN,
    revisionId: "block-rev-2",
    inputs: [...LOGIN.inputs, { name: "remember", type: "choice", required: false, allowed: ["yes", "no"] }],
    steps: [
      ...LOGIN.steps.filter((step) => step.id !== "open"),
      { id: "consent", kind: "action", enabled: true, action: "click", target: { name: "Accept cookies" } },
    ],
  };

  it("reads as the steps and inputs that moved", () => {
    const diff = blockRevisionDiff(LOGIN, next);
    expect(diff).toContainEqual({ kind: "step-removed", detail: "Open /login." });
    expect(diff).toContainEqual({ kind: "step-added", detail: "Select “Accept cookies”." });
    expect(diff).toContainEqual({ kind: "input-added", detail: "remember" });
  });

  it("names a changed step by what it did and what it does now", () => {
    const reworded: BlockDefinition = {
      ...LOGIN,
      revisionId: "block-rev-3",
      steps: LOGIN.steps.map((step) =>
        step.id === "open" ? { ...step, value: "/sign-in" } : step,
      ),
    };
    expect(blockRevisionDiff(LOGIN, reworded)).toEqual([
      { kind: "step-changed", detail: "Open /login. → Open /sign-in." },
    ]);
  });

  it("is empty between a revision and itself", () => {
    expect(blockRevisionDiff(LOGIN, LOGIN)).toEqual([]);
  });
});

describe("upgrading chosen occurrences only (AT-05)", () => {
  const newer: BlockDefinition = { ...LOGIN, revisionId: "block-rev-2" };
  const twice = caseWith([
    reference("login-1", CREDENTIALS),
    reference("login-2", CREDENTIALS),
  ]);

  it("moves the chosen occurrence and leaves the other pinned", () => {
    const result = upgradeOccurrences(twice, newer, ["login-2"]);
    const steps = result.definition.sections[0]!.steps;
    expect(result.upgraded).toEqual(["login-2"]);
    expect(steps[0]?.blockRef?.revisionId).toBe(LOGIN.revisionId);
    expect(steps[1]?.blockRef?.revisionId).toBe("block-rev-2");
  });

  it("refuses an upgrade the existing binding cannot satisfy", () => {
    const demanding: BlockDefinition = {
      ...newer,
      inputs: [...LOGIN.inputs, { name: "tenant", type: "text", required: true }],
    };
    const result = upgradeOccurrences(twice, demanding, ["login-1"]);
    expect(result.upgraded).toEqual([]);
    expect(result.problems.map((problem) => problem.reason)).toContain("tenant is required");
    // Nothing moved: the case is exactly as it was.
    expect(result.definition).toBe(twice);
  });

  it("ignores occurrences of other blocks", () => {
    const other: BlockDefinition = { ...LOGIN, uuid: "block-other", revisionId: "other-rev-1" };
    const result = upgradeOccurrences(twice, other, ["login-1", "login-2"]);
    expect(result.upgraded).toEqual([]);
    expect(result.definition.sections[0]!.steps[0]?.blockRef?.revisionId).toBe(LOGIN.revisionId);
  });
});

describe("swapping a block in place (BLK-03)", () => {
  const ALTERNATIVE: BlockDefinition = {
    schemaVersion: 1,
    kind: "block",
    uuid: "block-sso",
    id: "BLK-SSO",
    name: "Sign in with SSO",
    revisionId: "sso-rev-1",
    inputs: [
      { name: "username", type: "credential", required: true },
      { name: "password", type: "credential", required: true },
    ],
    steps: [
      { id: "open", kind: "action", enabled: true, action: "goto", value: "/sso" },
      {
        id: "user",
        kind: "action",
        enabled: true,
        action: "fill",
        target: { role: "textbox", name: "Email" },
        value: "{input: username}",
      },
      {
        id: "pass",
        kind: "action",
        enabled: true,
        action: "fill",
        target: { role: "textbox", name: "Password" },
        value: "{input: password}",
      },
    ],
  };

  const twice = caseWith([
    reference("login-1", CREDENTIALS),
    reference("login-2", CREDENTIALS),
  ]);

  it("carries compatible inputs over and keeps the occurrence", () => {
    const result = swapOccurrence(twice, "login-1", ALTERNATIVE);
    const steps = result.definition.sections[0]!.steps;

    expect(result.problems).toEqual([]);
    expect(steps[0]?.occurrenceId).toBe("login-1");
    expect(steps[0]?.blockRef?.id).toBe("BLK-SSO");
    expect(steps[0]?.bindings).toEqual(CREDENTIALS);
    // The other occurrence is untouched.
    expect(steps[1]?.blockRef?.id).toBe("BLK-LOGIN");
  });

  it("reports an input nothing carried over rather than guessing", () => {
    const demanding: BlockDefinition = {
      ...ALTERNATIVE,
      inputs: [...ALTERNATIVE.inputs, { name: "tenant", type: "text", required: true }],
    };
    const result = swapOccurrence(twice, "login-1", demanding);
    expect(result.unmapped).toEqual(["tenant"]);
    expect(result.definition).toBe(twice);
  });

  it("accepts a redirection for an input that was renamed", () => {
    const renamed: BlockDefinition = {
      ...ALTERNATIVE,
      inputs: [
        { name: "account", type: "credential", required: true },
        { name: "password", type: "credential", required: true },
      ],
      steps: ALTERNATIVE.steps.map((step) =>
        step.id === "user" ? { ...step, value: "{input: account}" } : step,
      ),
    };
    const result = swapOccurrence(twice, "login-1", renamed, { account: "username" });
    expect(result.problems).toEqual([]);
    expect(result.definition.sections[0]!.steps[0]?.bindings).toEqual({
      account: CREDENTIALS.username,
      password: CREDENTIALS.password,
    });
  });

  it("refuses a block that is not valid on its own", () => {
    const empty: BlockDefinition = { ...ALTERNATIVE, steps: [] };
    const result = swapOccurrence(twice, "login-1", empty);
    expect(result.problems.map((problem) => problem.reason)).toContain(
      "a block needs at least one step",
    );
    expect(result.definition).toBe(twice);
  });

  it("says so when the occurrence is not in this case", () => {
    const result = swapOccurrence(twice, "login-9", ALTERNATIVE);
    expect(result.problems[0]?.reason).toBe("no occurrence login-9 in this case");
  });
});

describe("resolving a pinned graph (ST-14.1, DATA-04, AT-06)", () => {
  const INNER: BlockDefinition = {
    schemaVersion: 1,
    kind: "block",
    uuid: "block-inner",
    id: "BLK-INNER",
    name: "Open the account menu",
    revisionId: "inner-rev-1",
    inputs: [{ name: "entry", type: "choice", required: true, allowed: ["Account menu", "Profile"] }],
    steps: [
      { id: "open-menu", kind: "action", enabled: true, action: "click", target: { name: "{input: entry}" } },
      { id: "seen", kind: "assert", enabled: true, operator: "visible", target: { name: "Sign out" } },
    ],
  };

  const OUTER: BlockDefinition = {
    schemaVersion: 1,
    kind: "block",
    uuid: "block-outer",
    id: "BLK-OUTER",
    name: "Sign in and open the menu",
    revisionId: "outer-rev-1",
    inputs: [
      { name: "username", type: "credential", required: true },
      { name: "where", type: "choice", required: false, allowed: ["Account menu", "Profile"], default: "Account menu" },
    ],
    steps: [
      { id: "open", kind: "action", enabled: true, action: "goto", value: "/login" },
      {
        id: "user",
        kind: "action",
        enabled: true,
        action: "fill",
        target: { role: "textbox", name: "Email" },
        value: "{input: username}",
      },
      {
        id: "menu",
        kind: "block",
        enabled: true,
        occurrenceId: "menu",
        blockRef: { uuid: INNER.uuid, revisionId: INNER.revisionId, id: INNER.id, name: INNER.name },
        // The inner binding is written in terms of the outer block's input.
        bindings: { entry: "{input: where}" },
      },
    ],
  };

  const graph: BlockResolver = (binding) =>
    binding.revisionId === OUTER.revisionId
      ? OUTER
      : binding.revisionId === INNER.revisionId
        ? INNER
        : null;

  function outerReference(occurrenceId: string, bindings: Record<string, string>): Step {
    return {
      id: occurrenceId,
      kind: "block",
      enabled: true,
      occurrenceId,
      blockRef: { uuid: OUTER.uuid, revisionId: OUTER.revisionId, id: OUTER.id, name: OUTER.name },
      bindings,
    };
  }

  it("keys every leaf by its whole chain of occurrences", () => {
    const expanded = expandCase(caseWith([outerReference("flow-1", { username: CREDENTIALS.username })]), graph);
    expect(expanded.map((entry) => entry.occurrence)).toEqual([
      "case-1/main/flow-1/open",
      "case-1/main/flow-1/user",
      "case-1/main/flow-1/menu/open-menu",
      "case-1/main/flow-1/menu/seen",
    ]);
  });

  it("passes an outer input through to an inner binding", () => {
    const expanded = expandCase(caseWith([outerReference("flow-1", { username: CREDENTIALS.username })]), graph);
    expect(expanded[2]?.step.target?.name).toBe("Account menu");

    const chosen = expandCase(
      caseWith([outerReference("flow-1", { username: CREDENTIALS.username, where: "Profile" })]),
      graph,
    );
    expect(chosen[2]?.step.target?.name).toBe("Profile");
  });

  it("keeps two uses of the same graph apart at every depth", () => {
    const expanded = expandCase(
      caseWith([
        outerReference("flow-1", { username: CREDENTIALS.username }),
        outerReference("flow-2", { username: CREDENTIALS.username, where: "Profile" }),
      ]),
      graph,
    );
    expect(new Set(expanded.map((entry) => entry.occurrence)).size).toBe(8);
    expect(expanded[2]?.step.target?.name).toBe("Account menu");
    expect(expanded[6]?.step.target?.name).toBe("Profile");
    expect(expanded[6]?.occurrence).toBe("case-1/main/flow-2/menu/open-menu");
  });

  it("reports a cycle by the path that closes it (AT-06)", () => {
    const looping: BlockDefinition = {
      ...INNER,
      steps: [
        ...INNER.steps,
        {
          id: "back",
          kind: "block",
          enabled: true,
          occurrenceId: "back",
          blockRef: { uuid: OUTER.uuid, revisionId: OUTER.revisionId, id: OUTER.id },
        },
      ],
    };
    const cyclic: BlockResolver = (binding) =>
      binding.revisionId === OUTER.revisionId ? OUTER : binding.revisionId === INNER.revisionId ? looping : null;

    try {
      expandCase(caseWith([outerReference("flow-1", { username: CREDENTIALS.username })]), cyclic);
      throw new Error("the cycle was not detected");
    } catch (cause) {
      expect(cause).toBeInstanceOf(ExpansionError);
      expect((cause as ExpansionError).message).toBe("block BLK-OUTER refers back to itself");
      expect((cause as ExpansionError).path).toBe(
        "CUST-001 → main → BLK-OUTER[flow-1] → BLK-INNER[menu] → BLK-OUTER[back]",
      );
    }
  });

  it("reports a wrong parameter type by its path (AT-06)", () => {
    try {
      expandCase(
        caseWith([outerReference("flow-1", { username: CREDENTIALS.username, where: "Invoices" })]),
        graph,
      );
      throw new Error("the binding was accepted");
    } catch (cause) {
      expect((cause as ExpansionError).message).toBe("Invoices is not one of Account menu, Profile");
      expect((cause as ExpansionError).path).toBe("CUST-001 → main → BLK-OUTER[flow-1]");
    }
  });

  it("reports a missing pin at the depth it is missing from", () => {
    const partial: BlockResolver = (binding) => (binding.revisionId === OUTER.revisionId ? OUTER : null);
    try {
      expandCase(caseWith([outerReference("flow-1", { username: CREDENTIALS.username })]), partial);
      throw new Error("the missing block was not reported");
    } catch (cause) {
      expect((cause as ExpansionError).message).toContain("BLK-INNER revision inner-rev-1 is not available");
      expect((cause as ExpansionError).path).toBe("CUST-001 → main → BLK-OUTER[flow-1] → BLK-INNER[menu]");
    }
  });

  it("stops at the depth limit rather than recursing forever", () => {
    // Each revision refers to the next, so the chain is as deep as it is long.
    const chain = (level: number): BlockDefinition => ({
      schemaVersion: 1,
      kind: "block",
      uuid: `block-${level}`,
      id: `BLK-${level}`,
      name: `Level ${level}`,
      revisionId: `rev-${level}`,
      inputs: [],
      steps: [
        { id: `step-${level}`, kind: "manual", enabled: true, description: `level ${level}` },
        {
          id: "next",
          kind: "block",
          enabled: true,
          occurrenceId: "next",
          blockRef: { uuid: `block-${level + 1}`, revisionId: `rev-${level + 1}`, id: `BLK-${level + 1}` },
        },
      ],
    });
    const deep: BlockResolver = (binding) => chain(Number(binding.revisionId.slice(4)));

    try {
      expandCase(
        caseWith([
          {
            id: "deep",
            kind: "block",
            enabled: true,
            occurrenceId: "deep",
            blockRef: { uuid: "block-1", revisionId: "rev-1", id: "BLK-1" },
          },
        ]),
        deep,
      );
      throw new Error("the depth limit did not apply");
    } catch (cause) {
      expect((cause as ExpansionError).message).toBe(`references nest deeper than ${MAX_BLOCK_DEPTH} blocks`);
      // The path names the reference that would have gone too deep, under the
      // sixteen that were allowed.
      const path = (cause as ExpansionError).path.split(" → ");
      expect(path).toHaveLength(2 + MAX_BLOCK_DEPTH + 1);
      expect(path.at(-1)).toBe(`BLK-${MAX_BLOCK_DEPTH + 1}[next]`);
    }
  });

  it("stops at the expanded-size limit", () => {
    const wide: BlockDefinition = {
      ...INNER,
      inputs: [],
      steps: Array.from({ length: 50 }, (_, index) => ({
        id: `step-${index}`,
        kind: "manual" as const,
        enabled: true,
        description: `step ${index}`,
      })),
    };
    const many = caseWith(
      Array.from({ length: 220 }, (_, index) => ({
        id: `use-${index}`,
        kind: "block" as const,
        enabled: true,
        occurrenceId: `use-${index}`,
        blockRef: { uuid: wide.uuid, revisionId: wide.revisionId, id: wide.id },
      })),
    );
    expect(() => expandCase(many, () => wide)).toThrow(
      new RegExp(`expands to more than ${MAX_EXPANDED_STEPS} steps`),
    );
  });

  it("drops a disabled reference together with everything under it", () => {
    const expanded = expandCase(
      caseWith([
        { ...outerReference("flow-1", { username: CREDENTIALS.username }), enabled: false },
        { id: "own", kind: "manual", enabled: true, description: "by hand" },
      ]),
      graph,
    );
    expect(expanded.map((entry) => entry.occurrence)).toEqual(["case-1/main/own"]);
  });

  it("freezes a nested graph into a plan before any browser is asked for", () => {
    const plan = freezePlan(caseWith([outerReference("flow-1", { username: CREDENTIALS.username })]), {
      baseUrl: "http://127.0.0.1:5174",
      resolveBlock: graph,
    });
    expect(plan.steps.map((planned) => planned.stepId)).toEqual([
      "flow-1/open",
      "flow-1/user",
      "menu/open-menu",
      "menu/seen",
    ]);
    expect(plan.requiredCredentials).toEqual(["qa.username"]);
  });
});

describe("staging a block from a recorded step (PROJ-05, ST-8.1)", () => {
  const steps: readonly Step[] = [
    { id: "open", kind: "action", enabled: true, action: "goto", value: "https://app.test/login" },
    {
      id: "email",
      kind: "action",
      enabled: true,
      action: "fill",
      target: { label: "Email" },
      value: "{credential: qa.username}",
    },
    {
      id: "sign-in",
      kind: "action",
      enabled: true,
      action: "click",
      target: { role: "button", name: "Sign in" },
    },
  ];

  const identity = {
    uuid: "11111111-2222-3333-4444-555555555555",
    id: "login",
    name: "Login",
    revisionId: "staged",
  };

  it("keeps every chosen step, a deliberate navigation included, with its saved value locked in", () => {
    const staged = stageBlock(steps, ["open", "email", "sign-in"], identity);

    expect(staged.block.steps).toEqual(steps);
    expect(staged.block.inputs).toEqual([]);
  });

  it("stands one reference in place of the operations, following latest", () => {
    const staged = stageBlock(steps, ["open", "email"], identity);

    expect(staged.reference).toMatchObject({
      kind: "block",
      occurrenceId: "login-1",
      blockRef: { uuid: identity.uuid, id: "login", name: "Login", follow: "latest" },
    });
    expect(followsLatest(staged.reference.blockRef!)).toBe(true);
    expect(staged.reference.bindings).toEqual({});
  });

  it("treats a reference with no policy as pinned, as a POC one is (§8.2)", () => {
    expect(followsLatest({ uuid: "a", revisionId: "b" })).toBe(false);
    expect(followsLatest({ uuid: "a", revisionId: "b", follow: "pinned" })).toBe(false);
  });

  it("refuses to stage nothing", () => {
    expect(() => stageBlock(steps, [], identity)).toThrow("at least one operation");
  });
});

describe("latest and pinned uses (ST-12.2, PROJ-05)", () => {
  const leaf = (revisionId: string, value: string, type: "text" | "number" = "text"): BlockDefinition => ({
    schemaVersion: 1,
    kind: "block",
    uuid: "leaf",
    id: "BLK-LEAF",
    name: "Leaf",
    revisionId,
    inputs: [{ name: "who", type, required: true }],
    steps: [{ id: "typed", kind: "action", enabled: true, action: "fill", target: { label: value }, value: "{input: who}" }],
  });
  const leafUse = (occurrenceId: string, follow: "latest" | "pinned"): Step => ({
    id: occurrenceId,
    kind: "block",
    enabled: true,
    occurrenceId,
    blockRef: { uuid: "leaf", revisionId: "leaf-1", id: "BLK-LEAF", follow },
    bindings: { who: "alex" },
  });
  const wrapper: BlockDefinition = {
    ...leaf("wrap-1", "unused"),
    uuid: "wrap",
    id: "BLK-WRAP",
    inputs: [],
    steps: [leafUse("inner", "latest")],
  };
  const wrapUse = (occurrenceId: string): Step => ({
    id: occurrenceId,
    kind: "block",
    enabled: true,
    occurrenceId,
    blockRef: { uuid: "wrap", revisionId: "wrap-1", id: "BLK-WRAP" },
  });
  const twoGroups: CaseDefinition = {
    ...caseWith([]),
    sections: [
      { id: "first", name: "First", steps: [wrapUse("a")] },
      { id: "second", name: "Second", steps: [wrapUse("b"), leafUse("direct", "pinned")] },
    ],
  };
  const graph = (active: BlockDefinition) => (binding: BlockBinding): BlockDefinition | null => {
    if (binding.uuid === "wrap") return wrapper;
    if (binding.follow === "latest") return active;
    return binding.revisionId === "leaf-1" ? leaf("leaf-1", "Old") : active;
  };
  const labels = (definition: CaseDefinition, active: BlockDefinition) =>
    expandCase(definition, graph(active)).map((entry) => entry.step.target?.label);

  it("moves followers through a pinned parent and leaves a pinned use alone", () => {
    const active = leaf("leaf-2", "New");
    expect(labels(twoGroups, active)).toEqual(["New", "New", "Old"]);
    expect(expandCase(twoGroups, graph(active)).map((entry) => entry.blockRevisionIds)).toEqual([
      ["wrap-1", "leaf-2"],
      ["wrap-1", "leaf-2"],
      ["leaf-1"],
    ]);
  });

  it("indexes every use of a nested block with its policy", () => {
    expect(blockUses(twoGroups, "leaf", graph(leaf("leaf-2", "New")))).toEqual([
      { occurrenceId: "inner", path: "a → inner", direct: false, pinnedRevisionId: "leaf-2", follows: true },
      { occurrenceId: "inner", path: "b → inner", direct: false, pinnedRevisionId: "leaf-2", follows: true },
      { occurrenceId: "direct", path: "direct", direct: true, pinnedRevisionId: "leaf-1", follows: false },
    ]);
  });

  it("switches one use to a pin and back", () => {
    const active = leaf("leaf-2", "New");
    const followed = setBlockPolicy(twoGroups, "direct", active, "latest");
    expect(followed.problems).toEqual([]);
    expect(labels(followed.definition, leaf("leaf-3", "Newest"))).toEqual(["Newest", "Newest", "Newest"]);

    const pinned = setBlockPolicy(followed.definition, "direct", leaf("leaf-1", "Old"), "pinned");
    expect(labels(pinned.definition, leaf("leaf-3", "Newest"))).toEqual(["Newest", "Newest", "Old"]);
  });

  it("names the path whose binding the changed input type rejects", () => {
    const active = leaf("leaf-2", "New", "number");
    expect(() => expandCase(twoGroups, graph(active))).toThrow("alex is not a number");
    expect(setBlockPolicy(twoGroups, "direct", active, "latest").definition).toBe(twoGroups);
  });

  it("stops at a cycle introduced by a newer revision", () => {
    const loop: BlockDefinition = { ...leaf("leaf-2", "New"), steps: [wrapUse("back")] };
    expect(() => expandCase(twoGroups, graph(loop))).toThrow("refers back to itself");
    expect(blockUses(twoGroups, "leaf", graph(loop)).map((use) => use.path)).toContain("a → inner");
  });

  it("keeps the policy of a use whose block was copied on import", () => {
    const moved = remapPins(twoGroups, { uuid: "leaf", revisionId: "leaf-2" }, { uuid: "copy", revisionId: "copy-1" });
    const refs = moved.sections[1]!.steps.map((step) => step.blockRef);
    expect(refs[1]).toEqual(twoGroups.sections[1]!.steps[1]!.blockRef);
    const followed = remapPins(
      caseWith([leafUse("direct", "latest")]),
      { uuid: "leaf", revisionId: "leaf-2" },
      { uuid: "copy", revisionId: "copy-1" },
    );
    expect(followed.sections[0]!.steps[0]!.blockRef).toEqual({ uuid: "copy", revisionId: "copy-1", follow: "latest" });
  });
});

describe("saved values locked to a block (CRED-01)", () => {
  const hex = "0123456789abcdef0123456789abcdef";
  const input = { name: `cred-${hex}`, label: `cred-${hex}`, type: "credential" as const, required: true };
  const block: BlockDefinition = {
    schemaVersion: 1,
    kind: "block",
    uuid: "older",
    id: "BLK-OLDER",
    name: "Older login",
    revisionId: "older-1",
    inputs: [input],
    steps: [
      { id: "secret", kind: "action", enabled: true, action: "fill", target: { label: "Password" }, value: `{input: ${input.name}}` },
    ],
  };
  const use = (bindings: Record<string, string>): Step => ({
    id: "older-1",
    kind: "block",
    enabled: true,
    occurrenceId: "older-1",
    blockRef: { uuid: "older", revisionId: "older-1" },
    bindings,
  });

  it.each([
    ["the form an earlier version wrote", { [input.name]: `{credential: cred.${hex}}` }],
    ["no binding at all", {}],
  ])("resolves an older block from %s", (_name, bindings) => {
    const older = caseWith([use(bindings)]);
    expect(validateBinding(block, use(bindings))).toEqual([]);
    expect(expandCase(older, () => block)[0]?.step.value).toBe(`{credential: cred_${hex}}`);
  });

  it("asks only about inputs that nothing is locked to", () => {
    const open = { name: "username", type: "credential" as const, required: true };
    expect(unlockedInputs([input, open, { ...open, name: "qa-password" }])).toEqual([open]);
  });
});
