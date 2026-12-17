import { describe, expect, it } from "vitest";
import {
  addSection,
  allSteps,
  createDraft,
  definitionToDraft,
  dependentSteps,
  draftToDefinition,
  moveSection,
  moveStepToSection,
  removeSection,
  replaceRange,
  selectStep,
  updateSection,
  draftErrors,
  duplicateStep,
  findStep,
  generatedInstruction,
  insertStep,
  instructionFor,
  moveStep,
  removeStep,
  updateStep,
  validateStep,
  type CaseDraft,
} from "./case-draft.js";

function withThreeSteps(): CaseDraft {
  let draft = createDraft("Login");
  draft = insertStep(draft, "steps", { kind: "action", action: "goto", value: "/login" }).draft;
  draft = insertStep(draft, "steps", {
    kind: "action",
    action: "fill",
    target: { label: "Email" },
    value: "qa@example.test",
  }).draft;
  draft = insertStep(draft, "steps", {
    kind: "assert",
    target: { role: "heading", name: "Dashboard" },
    property: "visibility",
    operator: "visible",
  }).draft;
  return draft;
}

describe("case draft", () => {
  it("starts empty and not dirty", () => {
    const draft = createDraft();
    expect(allSteps(draft)).toEqual([]);
    expect(draft.selectedStepId).toBeNull();
    expect(draft.dirty).toBe(false);
  });

  it("gives every step a stable unique id and selects the new one", () => {
    const draft = withThreeSteps();
    const ids = allSteps(draft).map((step) => step.id);
    expect(new Set(ids).size).toBe(3);
    expect(draft.selectedStepId).toBe(ids[2]);
  });

  it("disambiguates ids when two steps would collide", () => {
    let draft = createDraft();
    draft = insertStep(draft, "steps", { kind: "action", action: "click", target: { name: "Save" } }).draft;
    draft = insertStep(draft, "steps", { kind: "action", action: "click", target: { name: "Save" } }).draft;
    const ids = allSteps(draft).map((step) => step.id);
    expect(ids).toEqual(["click-save", "click-save-2"]);
  });

  it("inserts at an explicit insertion point", () => {
    let draft = withThreeSteps();
    const before = allSteps(draft).map((step) => step.id);
    draft = insertStep(draft, "steps", { kind: "manual", description: "Wait for the email." }, 1).draft;
    const after = allSteps(draft).map((step) => step.id);
    expect(after[1]).toBe("manual-step");
    expect([after[0], after[2], after[3]]).toEqual(before);
  });

  it("keeps a step's identity across edits and moves", () => {
    let draft = withThreeSteps();
    const target = allSteps(draft)[1]!;
    draft = updateStep(draft, target.id, { value: "someone@example.test" });
    draft = moveStep(draft, target.id, -1);
    const moved = findStep(draft, target.id);
    expect(moved?.id).toBe(target.id);
    expect(moved?.value).toBe("someone@example.test");
    expect(allSteps(draft)[0]?.id).toBe(target.id);
  });

  it("refuses to let an edit change a step id", () => {
    let draft = withThreeSteps();
    const target = allSteps(draft)[0]!;
    draft = updateStep(draft, target.id, { id: "hijacked" } as never);
    expect(findStep(draft, target.id)).toBeDefined();
    expect(findStep(draft, "hijacked")).toBeUndefined();
  });

  it("edits only the named step", () => {
    let draft = withThreeSteps();
    const [first, second, third] = allSteps(draft);
    draft = updateStep(draft, second!.id, { value: "changed" });
    expect(findStep(draft, first!.id)).toEqual(first);
    expect(findStep(draft, third!.id)).toEqual(third);
  });

  it("gives a duplicate a new id and leaves the source alone", () => {
    const draft = withThreeSteps();
    const source = allSteps(draft)[1]!;
    const result = duplicateStep(draft, source.id);
    expect(result.stepId).not.toBe(source.id);
    expect(findStep(result.draft, source.id)).toEqual(source);
    expect(findStep(result.draft, result.stepId!)).toMatchObject({ value: source.value });
    expect(allSteps(result.draft)[2]?.id).toBe(result.stepId);
  });

  it("clamps a move at both ends", () => {
    const draft = withThreeSteps();
    const first = allSteps(draft)[0]!;
    expect(allSteps(moveStep(draft, first.id, -5))[0]?.id).toBe(first.id);
    expect(allSteps(moveStep(draft, first.id, 99)).at(-1)?.id).toBe(first.id);
  });

  it("moves the selection off a removed step", () => {
    const draft = withThreeSteps();
    const selected = draft.selectedStepId!;
    const after = removeStep(draft, selected);
    expect(findStep(after, selected)).toBeUndefined();
    expect(after.selectedStepId).not.toBe(selected);
    expect(allSteps(after)).toHaveLength(2);
  });

  it("generates an instruction for every step kind", () => {
    expect(generatedInstruction({ id: "a", kind: "action", enabled: true, action: "goto", value: "/login" })).toBe(
      "Open /login.",
    );
    expect(
      generatedInstruction({
        id: "b",
        kind: "action",
        enabled: true,
        action: "fill",
        target: { label: "Email" },
        value: "qa@example.test",
      }),
    ).toBe("Enter “qa@example.test” in “Email”.");
    expect(
      generatedInstruction({
        id: "c",
        kind: "assert",
        enabled: true,
        target: { role: "heading", name: "Dashboard" },
        operator: "visible",
      }),
    ).toBe("Check that the heading “Dashboard” is visible.");
    expect(generatedInstruction({ id: "d", kind: "screenshot", enabled: true, caption: "the dashboard" })).toBe(
      "Capture the dashboard.",
    );
  });

  it("prefers an override and falls back to the generated wording", () => {
    const step = { id: "a", kind: "action", enabled: true, action: "click", target: { name: "Sign in" } } as const;
    expect(instructionFor(step)).toBe("Select “Sign in”.");
    expect(instructionFor({ ...step, description: "Submit the form." })).toBe("Submit the form.");
    expect(instructionFor({ ...step, description: "" })).toBe("Select “Sign in”.");
  });

  it("reports validation errors against the field that owns them", () => {
    expect(validateStep({ id: "a", kind: "action", enabled: true, action: "goto" })).toEqual([
      { field: "value", message: "Enter the path to open." },
    ]);
    expect(validateStep({ id: "b", kind: "action", enabled: true, action: "click" })).toEqual([
      { field: "target", message: "Choose the element this step acts on." },
    ]);
    expect(
      validateStep({
        id: "c",
        kind: "assert",
        enabled: true,
        target: { name: "Total" },
        property: "text",
        operator: "equals",
      }),
    ).toEqual([{ field: "expected", message: "Enter the expected value." }]);
    expect(validateStep({ id: "d", kind: "manual", enabled: true })).toEqual([
      { field: "description", message: "Describe what to do by hand." },
    ]);
  });

  it("ignores disabled steps when collecting draft errors", () => {
    let draft = createDraft();
    draft = insertStep(draft, "steps", { kind: "action", action: "click" }).draft;
    expect(draftErrors(draft).size).toBe(1);
    draft = updateStep(draft, draft.selectedStepId!, { enabled: false });
    expect(draftErrors(draft).size).toBe(0);
  });
});

describe("friendly credential labels (DOC-01)", () => {
  it("names the session credential rather than printing its reference", () => {
    expect(
      generatedInstruction({
        id: "a",
        kind: "action",
        enabled: true,
        action: "fill",
        target: { label: "Email" },
        value: "{credential: qa.username}",
      }),
    ).toBe("Enter the session username in “Email”.");

    expect(
      generatedInstruction({
        id: "b",
        kind: "action",
        enabled: true,
        action: "fill",
        target: { label: "Password" },
        value: "{credential: qa.password}",
      }),
    ).toBe("Enter the session password in “Password”.");
  });

  it("still quotes an ordinary test value", () => {
    expect(
      generatedInstruction({
        id: "c",
        kind: "action",
        enabled: true,
        action: "fill",
        target: { label: "City" },
        value: "Toronto",
      }),
    ).toBe("Enter “Toronto” in “City”.");
  });

  it("never prints a credential value, only its alias", () => {
    const instruction = generatedInstruction({
      id: "d",
      kind: "action",
      enabled: true,
      action: "fill",
      target: { label: "Password" },
      value: "{credential: qa.password}",
    });
    expect(instruction).not.toContain("credential:");
    expect(instruction).not.toContain("qa.password");
  });
});

describe("sections and cross-section moves (ST-10.2)", () => {
  function twoSections(): CaseDraft {
    let draft = createDraft("Login");
    draft = insertStep(draft, "steps", { kind: "action", action: "goto", value: "/login" }).draft;
    draft = insertStep(draft, "steps", {
      kind: "action",
      action: "click",
      target: { role: "button", name: "Sign in" },
    }).draft;
    const added = addSection(draft, "Verify");
    draft = added.draft;
    draft = insertStep(draft, added.sectionId, {
      kind: "assert",
      target: { role: "heading", name: "Dashboard" },
      property: "visibility",
      operator: "visible",
    }).draft;
    return draft;
  }

  it("adds a section with a unique id and keeps order", () => {
    const draft = twoSections();
    expect(draft.sections.map((section) => section.id)).toEqual(["steps", "verify"]);

    const again = addSection(draft, "Verify");
    expect(again.sectionId).toBe("verify-2");
    expect(again.draft.sections).toHaveLength(3);
  });

  it("renames, collapses and disables a section without touching its steps", () => {
    const draft = twoSections();
    const before = draft.sections[1]!.steps;

    const renamed = updateSection(draft, "verify", { name: "Sign in and verify" });
    expect(renamed.sections[1]?.name).toBe("Sign in and verify");
    expect(renamed.sections[1]?.steps).toEqual(before);

    const collapsed = updateSection(renamed, "verify", { collapsed: true });
    expect(collapsed.sections[1]?.collapsed).toBe(true);

    const disabled = updateSection(collapsed, "verify", { enabled: false });
    expect(disabled.sections[1]?.enabled).toBe(false);
    expect(disabled.sections[1]?.steps).toEqual(before);
  });

  it("reorders sections and clamps at both ends", () => {
    const draft = twoSections();
    expect(moveSection(draft, "verify", -1).sections.map((s) => s.id)).toEqual(["verify", "steps"]);
    expect(moveSection(draft, "steps", -5).sections.map((s) => s.id)).toEqual(["steps", "verify"]);
    expect(moveSection(draft, "verify", 9).sections.map((s) => s.id)).toEqual(["steps", "verify"]);
  });

  it("moves a step to another section keeping its identity", () => {
    const draft = twoSections();
    const moving = draft.sections[0]!.steps[1]!;

    const after = moveStepToSection(draft, moving.id, "verify", 0);

    expect(after.sections[0]?.steps.map((step) => step.id)).toEqual(["goto-step"]);
    expect(after.sections[1]?.steps.map((step) => step.id)).toEqual([
      moving.id,
      "check-dashboard",
    ]);
    // Same object identity of content: nothing was recreated.
    expect(findStep(after, moving.id)).toEqual(moving);
  });

  it("appends when no index is given, and ignores an unknown section", () => {
    const draft = twoSections();
    const moving = draft.sections[0]!.steps[0]!;

    const appended = moveStepToSection(draft, moving.id, "verify");
    expect(appended.sections[1]?.steps.at(-1)?.id).toBe(moving.id);

    expect(moveStepToSection(draft, moving.id, "nowhere")).toEqual(draft);
  });

  it("removes a section and clears a selection that went with it", () => {
    let draft = twoSections();
    draft = selectStep(draft, "check-dashboard");

    const after = removeSection(draft, "verify");
    expect(after.sections.map((section) => section.id)).toEqual(["steps"]);
    expect(after.selectedStepId).toBeNull();
  });

  it("keeps a selection that survives the removal", () => {
    let draft = twoSections();
    draft = selectStep(draft, "goto-step");
    expect(removeSection(draft, "verify").selectedStepId).toBe("goto-step");
  });

  it("reports what would break before a deletion", () => {
    let draft = twoSections();
    draft = insertStep(draft, "verify", {
      kind: "screenshot",
      caption: "the dashboard",
      after: "check-dashboard",
    }).draft;

    const dependents = dependentSteps(draft, "check-dashboard");
    expect(dependents.map((step) => step.id)).toEqual(["shot-the-dashboard"]);
    expect(dependentSteps(draft, "goto-step")).toEqual([]);
  });
});

describe("replacing a range with a recording (ST-10.4)", () => {
  function imported(): CaseDraft {
    let draft = createDraft("Imported login");
    draft = insertStep(draft, "steps", {
      kind: "manual",
      description: "1. Open the sign-in page.\n2. Enter the test account.",
    }).draft;
    draft = insertStep(draft, "steps", {
      kind: "assert",
      target: { role: "heading", name: "Dashboard" },
      property: "visibility",
      operator: "visible",
    }).draft;
    draft = insertStep(draft, "steps", {
      kind: "screenshot",
      caption: "the dashboard",
      after: "check-dashboard",
    }).draft;
    return draft;
  }

  it("puts the replacement where the range was and keeps the rest", () => {
    const draft = imported();
    const result = replaceRange(draft, ["manual-step"], [
      { kind: "action", action: "goto", value: "/login" },
      { kind: "action", action: "click", target: { role: "button", name: "Sign in" } },
    ]);

    expect(allSteps(result.draft).map((step) => step.id)).toEqual([
      "goto-step",
      "click-sign-in",
      "check-dashboard",
      "shot-the-dashboard",
    ]);
    expect(result.insertedIds).toEqual(["goto-step", "click-sign-in"]);
    // Untouched steps keep their identity and content.
    expect(findStep(result.draft, "check-dashboard")).toEqual(findStep(draft, "check-dashboard"));
  });

  it("selects the first replacement step", () => {
    const result = replaceRange(imported(), ["manual-step"], [
      { kind: "action", action: "goto", value: "/login" },
    ]);
    expect(result.draft.selectedStepId).toBe("goto-step");
  });

  it("reports an evidence link that pointed into the replaced range", () => {
    const result = replaceRange(imported(), ["check-dashboard"], [
      { kind: "action", action: "click", target: { role: "button", name: "Sign in" } },
    ]);
    expect(result.brokenLinks.map((step) => step.id)).toEqual(["shot-the-dashboard"]);
  });

  it("does not report a link that was replaced along with its target", () => {
    const result = replaceRange(imported(), ["check-dashboard", "shot-the-dashboard"], [
      { kind: "action", action: "click", target: { role: "button", name: "Sign in" } },
    ]);
    expect(result.brokenLinks).toEqual([]);
  });

  it("replacing with nothing simply removes the range", () => {
    const result = replaceRange(imported(), ["manual-step"], []);
    expect(allSteps(result.draft).map((step) => step.id)).toEqual([
      "check-dashboard",
      "shot-the-dashboard",
    ]);
  });

  it("ignores an empty or unknown range", () => {
    const draft = imported();
    expect(replaceRange(draft, [], [{ kind: "manual", description: "x" }]).draft).toEqual(draft);
    expect(replaceRange(draft, ["nothing"], []).draft).toEqual(draft);
  });
});

describe("business metadata survives editing (LIB-04)", () => {
  const imported = {
    uuid: "9a7b3c21-3a65-4e51-8c82-16307b60b721",
    name: "Successful login",
    reqId: "DRS-2001",
    description: "The documented practice account signs in.",
    preconditions: ["An active test account is available."],
    sections: [{ id: "only", name: "Only", steps: [] }],
  };

  it("round-trips Req ID, description and preconditions through the editor", () => {
    const draft = definitionToDraft(imported);
    expect(draft.reqId).toBe("DRS-2001");
    expect(draft.description).toBe("The documented practice account signs in.");

    const back = draftToDefinition(draft, {
      uuid: imported.uuid,
      id: "LOGIN-001",
      revisionId: "rev-2",
    });
    expect(back.reqId).toBe("DRS-2001");
    expect(back.description).toBe("The documented practice account signs in.");
    expect(back.preconditions).toEqual(["An active test account is available."]);
  });

  it("survives replacing every step with a recording", () => {
    let draft = definitionToDraft(imported);
    draft = insertStep(draft, "only", { kind: "manual", description: "Do it by hand." }).draft;
    const replaced = replaceRange(draft, ["manual-step"], [
      { kind: "action", action: "goto", value: "/login" },
    ]).draft;

    const back = draftToDefinition(replaced, {
      uuid: imported.uuid,
      id: "LOGIN-001",
      revisionId: "rev-3",
    });
    expect(back.reqId).toBe("DRS-2001");
  });

  it("omits metadata a case never had", () => {
    const blank = draftToDefinition(createDraft("New case"), {
      uuid: "u",
      id: "NEW-001",
      revisionId: "r",
    });
    expect(blank.reqId).toBeUndefined();
    expect(blank.description).toBeUndefined();
  });
});
