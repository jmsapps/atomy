import { combineRevisions, type Combination } from "./combine.js";
import type { DatasetDefinition } from "./datasets.js";
import type { CaseDefinition } from "./definition.js";
import type { NewStep, Step } from "./case-draft.js";
import { describe, expect, it } from "vitest";
import {
  addSection,
  allSteps,
  createDraft,
  definitionToDraft,
  dependentSteps,
  dropProvisionalStart,
  draftToDefinition,
  moveSection,
  moveStepToSection,
  removeSection,
  replaceRange,
  selectStep,
  selfStarting,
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
  duplicateInstruction,
  generatedInstructionText,
  groupIntoInstruction,
  instructionText,
  isInstructionStale,
  isOverrideStale,
  setWording,
  moveInstruction,
  moveInstructionToSection,
  numberedSteps,
  findNumberedStep,
  instructionOf,
  instructionDependents,
  removeInstruction,
  updateInstruction,
  type CaseDraft,
} from "./case-draft.js";
import { resolveInstructions } from "./instructions.js";
import { SCHEMA_VERSION, validateDefinition } from "./definition.js";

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

describe("instruction boundaries", () => {
  function recordedStep(): { draft: CaseDraft; ids: readonly string[] } {
    let draft = createDraft("Sign in");
    const goto = insertStep(draft, "steps", { kind: "action", action: "goto", value: "/login" });
    draft = goto.draft;
    const check = insertStep(draft, "steps", {
      kind: "assert",
      target: { role: "heading", name: "Dashboard" },
      property: "visibility",
      operator: "visible",
    });
    draft = check.draft;
    const shot = insertStep(draft, "steps", { kind: "screenshot", caption: "Dashboard" });
    draft = updateStep(shot.draft, shot.stepId, { after: check.stepId });
    return { draft, ids: [goto.stepId, check.stepId, shot.stepId] };
  }

  const identity = {
    uuid: "11111111-1111-4111-8111-111111111111",
    id: "TC-001",
    revisionId: "22222222-2222-4222-8222-222222222222",
  };

  it("reads a section written without instructions as one instruction per operation", () => {
    const { draft, ids } = recordedStep();
    const section = { ...draft.sections[0]!, instructions: undefined };
    const resolved = resolveInstructions(section);

    expect(resolved).toHaveLength(3);
    expect(resolved.map((instruction) => instruction.operationIds)).toEqual(ids.map((id) => [id]));
    expect(resolved.every((instruction) => !ids.includes(instruction.id))).toBe(true);
  });

  it("round-trips a navigation, a check and a checkpoint as one instruction", () => {
    const { draft, ids } = recordedStep();
    const grouped = groupIntoInstruction(draft, "steps", ids, {
      text: "Sign in with an administrator account.",
      expectedResult: "The heading reads “Dashboard”.",
    });
    expect(grouped.instructionId).not.toBeNull();

    const definition = draftToDefinition(grouped.draft, identity);
    expect(definition.schemaVersion).toBe(SCHEMA_VERSION);
    expect(validateDefinition(definition as never)).toEqual([]);

    const reopened = definitionToDraft(definition);
    const instructions = resolveInstructions(reopened.sections[0]!);

    expect(instructions).toHaveLength(1);
    expect(instructions[0]!.id).toBe(grouped.instructionId);
    expect(instructions[0]!.operationIds).toEqual(ids);
    expect(instructions[0]!.text).toBe("Sign in with an administrator account.");
    expect(instructions[0]!.expectedResult).toBe("The heading reads “Dashboard”.");
    expect(allSteps(reopened)).toEqual(allSteps(grouped.draft));
  });

  it("keeps an executable expectation separate from the wording an analyst edits", () => {
    const { draft, ids } = recordedStep();
    const grouped = groupIntoInstruction(draft, "steps", ids, { text: "Sign in." });
    const before = allSteps(grouped.draft);

    const edited = updateInstruction(grouped.draft, grouped.instructionId!, {
      text: "Sign in as an administrator.",
      expectedResult: "The dashboard opens.",
    });
    const instruction = resolveInstructions(edited.sections[0]!)[0]!;

    expect(allSteps(edited)).toEqual(before);
    expect(instructionText(instruction, before)).toBe("Sign in as an administrator.");
    expect(isInstructionStale(instruction, allSteps(edited))).toBe(false);

    const moved = updateStep(edited, ids[1]!, { target: { role: "heading", name: "Reports" } });
    expect(isInstructionStale(instruction, allSteps(moved))).toBe(true);
  });

  it("falls back to the generated wording until an analyst writes one", () => {
    const { draft, ids } = recordedStep();
    const grouped = groupIntoInstruction(draft, "steps", ids);
    const instruction = resolveInstructions(grouped.draft.sections[0]!)[0]!;
    const operations = allSteps(grouped.draft);

    expect(instruction.text).toBeUndefined();
    expect(instructionText(instruction, operations)).toBe(generatedInstructionText(operations));
    expect(isInstructionStale(instruction, operations)).toBe(false);
  });

  it("refuses to group operations that are not next to each other", () => {
    const { draft, ids } = recordedStep();
    const grouped = groupIntoInstruction(draft, "steps", [ids[0]!, ids[2]!]);

    expect(grouped.instructionId).toBeNull();
    expect(grouped.draft).toBe(draft);
  });

  it("moves a whole instruction without changing any operation identity", () => {
    const { draft, ids } = recordedStep();
    const first = groupIntoInstruction(draft, "steps", [ids[0]!]);
    const rest = groupIntoInstruction(first.draft, "steps", [ids[1]!, ids[2]!]);

    const moved = moveInstruction(rest.draft, rest.instructionId!, -1);
    const instructions = resolveInstructions(moved.sections[0]!);

    expect(instructions.map((instruction) => instruction.id)).toEqual([
      rest.instructionId,
      first.instructionId,
    ]);
    expect(allSteps(moved).map((step) => step.id)).toEqual([ids[1], ids[2], ids[0]]);
    expect(new Set(allSteps(moved).map((step) => step.id))).toEqual(new Set(ids));
  });

  it("moves an operation into the instruction it lands in", () => {
    const { draft, ids } = recordedStep();
    const first = groupIntoInstruction(draft, "steps", [ids[0]!]);
    const rest = groupIntoInstruction(first.draft, "steps", [ids[1]!, ids[2]!]);

    const moved = moveStep(rest.draft, ids[0]!, 1);
    const instructions = resolveInstructions(moved.sections[0]!);

    expect(allSteps(moved).map((step) => step.id)).toEqual([ids[1], ids[0], ids[2]]);
    expect(instructions).toHaveLength(1);
    expect(instructions[0]!.id).toBe(rest.instructionId);
    expect(instructions[0]!.operationIds).toEqual([ids[1], ids[0], ids[2]]);
  });

  it("gives a duplicated instruction fresh operation ids and relinks its evidence", () => {
    const { draft, ids } = recordedStep();
    const grouped = groupIntoInstruction(draft, "steps", ids, { text: "Sign in." });

    const copied = duplicateInstruction(grouped.draft, grouped.instructionId!);
    const instructions = resolveInstructions(copied.draft.sections[0]!);

    expect(instructions).toHaveLength(2);
    expect(instructions[1]!.id).toBe(copied.instructionId);
    expect(instructions[1]!.text).toBe("Sign in.");

    const copies = instructions[1]!.operationIds;
    expect(copies.some((id) => ids.includes(id))).toBe(false);
    expect(allSteps(copied.draft).map((step) => step.id)).toEqual([...ids, ...copies]);

    const copiedShot = findStep(copied.draft, copies[2]!)!;
    expect(copiedShot.after).toBe(copies[1]);
    expect(findStep(copied.draft, ids[2]!)!.after).toBe(ids[1]);

    const definition = draftToDefinition(copied.draft, identity);
    expect(validateDefinition(definition as never)).toEqual([]);
  });

  it("keeps a replacement inside the instruction it replaced part of", () => {
    const { draft, ids } = recordedStep();
    const grouped = groupIntoInstruction(draft, "steps", ids, { text: "Sign in." });

    const replaced = replaceRange(grouped.draft, [ids[0]!], [
      { kind: "action", action: "goto", value: "/sign-in" },
    ]);
    const instructions = resolveInstructions(replaced.draft.sections[0]!);

    expect(instructions).toHaveLength(1);
    expect(instructions[0]!.id).toBe(grouped.instructionId);
    expect(instructions[0]!.text).toBe("Sign in.");
    expect(instructions[0]!.operationIds).toEqual([replaced.insertedIds[0], ids[1], ids[2]]);
  });

  it("drops an instruction when its last operation is removed", () => {
    const { draft, ids } = recordedStep();
    const first = groupIntoInstruction(draft, "steps", [ids[0]!]);
    const rest = groupIntoInstruction(first.draft, "steps", [ids[1]!, ids[2]!]);

    const removed = removeStep(rest.draft, ids[0]!);
    const instructions = resolveInstructions(removed.sections[0]!);

    expect(instructions).toHaveLength(1);
    expect(instructions[0]!.id).toBe(rest.instructionId);
    expect(validateDefinition(draftToDefinition(removed, identity) as never)).toEqual([]);
  });

  it("reports an instruction naming an operation the section does not run", () => {
    const { draft, ids } = recordedStep();
    const grouped = groupIntoInstruction(draft, "steps", ids, { text: "Sign in." });
    const definition = draftToDefinition(grouped.draft, identity);
    const broken = {
      ...definition,
      sections: [
        {
          ...definition.sections[0]!,
          instructions: [
            { ...resolveInstructions(definition.sections[0]!)[0]!, operationIds: ["gone"] },
          ],
        },
      ],
    };

    const errors = validateDefinition(broken as never);
    expect(errors.map((error) => error.path)).toEqual(["sections[0].instructions[0]"]);
    expect(errors[0]?.field).toBe("operationIds");
    expect(errors[0]?.reason).toContain("no operation gone");
  });

  it("reads an operation no instruction groups as its own instruction", () => {
    const { draft, ids } = recordedStep();
    const grouped = groupIntoInstruction(draft, "steps", [ids[0]!, ids[1]!], { text: "Sign in." });
    const partial = {
      ...grouped.draft.sections[0]!,
      instructions: resolveInstructions(grouped.draft.sections[0]!).slice(0, 1),
    };

    expect(resolveInstructions(partial).map((instruction) => instruction.operationIds)).toEqual([
      [ids[0], ids[1]],
      [ids[2]],
    ]);
  });
});

describe("the provisional opening navigation (NAV-01, ST-5.2)", () => {
  function draftOpeningAt(url: string): CaseDraft {
    const draft = createDraft("Insert a block first");
    const opened = insertStep(draft, "steps", {
      kind: "action",
      action: "goto",
      value: url,
      provisional: true,
    });
    return opened.draft;
  }

  it("recognises a sequence that opens its own absolute page", () => {
    expect(
      selfStarting([
        { id: "a", kind: "action", enabled: true, action: "goto", value: "https://app.test/login" },
      ]),
    ).toBe(true);
    expect(
      selfStarting([{ id: "a", kind: "action", enabled: true, action: "goto", value: "/login" }]),
    ).toBe(false);
    expect(
      selfStarting([
        { id: "a", kind: "action", enabled: true, action: "click", target: { name: "Sign in" } },
      ]),
    ).toBe(false);
    expect(selfStarting([])).toBe(false);
  });

  it("gives way to the start a self-starting block supplies", () => {
    const draft = draftOpeningAt("http://127.0.0.1:5174/login");
    const after = dropProvisionalStart(draft);

    expect(after.sections[0]?.steps).toEqual([]);
    expect(after.sections[0]?.instructions).toEqual([]);
  });

  it("leaves a start the analyst actually recorded alone", () => {
    const draft = createDraft("Recorded");
    const recorded = insertStep(draft, "steps", {
      kind: "action",
      action: "goto",
      value: "http://127.0.0.1:5174/login",
    });

    expect(dropProvisionalStart(recorded.draft)).toBe(recorded.draft);
  });

  it("keeps the suggestion once a real operation sits in front of it", () => {
    const draft = draftOpeningAt("http://127.0.0.1:5174/login");
    const withClick = insertStep(draft, "steps", {
      kind: "action",
      action: "click",
      target: { name: "Sign in" },
    });
    const reordered: CaseDraft = {
      ...withClick.draft,
      sections: withClick.draft.sections.map((section) => ({
        ...section,
        steps: [...section.steps].reverse(),
      })),
    };

    expect(dropProvisionalStart(reordered)).toBe(reordered);
  });

  it("never carries the suggestion into a published definition", () => {
    const draft = draftOpeningAt("http://127.0.0.1:5174/login");
    const definition = draftToDefinition(draft, {
      uuid: "11111111-2222-3333-4444-555555555555",
      id: "NAV-010",
      revisionId: "66666666-7777-8888-9999-000000000000",
    });

    expect(JSON.stringify(definition)).not.toContain("provisional");
  });
});

describe("numbered steps (PROJ-02, PROJ-04)", () => {
  const identity = {
    uuid: "33333333-3333-4333-8333-333333333333",
    id: "TC-010",
    revisionId: "44444444-4444-4444-8444-444444444444",
  };

  /** One grouped step of three operations, then a loose click of its own. */
  function twoNumberedSteps(): { draft: CaseDraft; grouped: string; loose: string } {
    let draft = createDraft("Check account types");
    const goto = insertStep(draft, "steps", { kind: "action", action: "goto", value: "/login" });
    draft = goto.draft;
    const check = insertStep(draft, "steps", {
      kind: "assert",
      target: { role: "heading", name: "Dashboard" },
      property: "visibility",
      operator: "visible",
    });
    draft = check.draft;
    const shot = insertStep(draft, "steps", { kind: "screenshot", caption: "Dashboard" });
    draft = updateStep(shot.draft, shot.stepId, { after: check.stepId });
    const first = groupIntoInstruction(draft, "steps", [goto.stepId, check.stepId, shot.stepId], {
      text: "Sign in with an administrator account.",
    });
    draft = first.draft;

    const click = insertStep(draft, "steps", {
      kind: "action",
      action: "click",
      target: { name: "Account settings" },
    });
    draft = click.draft;
    const second = resolveInstructions(draft.sections[0]!).find((instruction) =>
      instruction.operationIds.includes(click.stepId),
    )!;
    return { draft, grouped: first.instructionId!, loose: second.id };
  }

  it("numbers steps, not operations, and carries each step's operations", () => {
    const { draft, grouped, loose } = twoNumberedSteps();
    const steps = numberedSteps(draft);

    expect(steps.map((entry) => entry.number)).toEqual([1, 2]);
    expect(steps[0]!.instruction.id).toBe(grouped);
    expect(steps[0]!.operations).toHaveLength(3);
    expect(steps[1]!.instruction.id).toBe(loose);
    expect(steps[1]!.operations).toHaveLength(1);
    expect(allSteps(draft)).toHaveLength(4);
  });

  it("finds the numbered step an operation belongs to", () => {
    const { draft, grouped } = twoNumberedSteps();
    const operation = allSteps(draft)[1]!;

    expect(instructionOf(draft, operation.id)?.instruction.id).toBe(grouped);
    expect(instructionOf(draft, "nothing")).toBeUndefined();
    expect(findNumberedStep(draft, grouped)?.number).toBe(1);
  });

  it("moves the whole step and renumbers immediately", () => {
    const { draft, grouped, loose } = twoNumberedSteps();
    const moved = moveInstruction(draft, loose, -1);
    const steps = numberedSteps(moved);

    expect(steps.map((entry) => entry.instruction.id)).toEqual([loose, grouped]);
    expect(steps.map((entry) => entry.number)).toEqual([1, 2]);
    // Every operation came with it, in its own order.
    expect(allSteps(moved).map((step) => step.kind)).toEqual([
      "action",
      "action",
      "assert",
      "screenshot",
    ]);
    // Identity is unchanged by the move.
    expect(new Set(allSteps(moved).map((step) => step.id))).toEqual(
      new Set(allSteps(draft).map((step) => step.id)),
    );
  });

  it("will not move a step past either end", () => {
    const { draft, grouped } = twoNumberedSteps();
    expect(moveInstruction(draft, grouped, -1)).toBe(draft);
  });

  it("duplicates every operation of a step with fresh identities", () => {
    const { draft, grouped } = twoNumberedSteps();
    const copy = duplicateInstruction(draft, grouped);
    const steps = numberedSteps(copy.draft);

    expect(steps).toHaveLength(3);
    expect(steps[1]!.instruction.id).toBe(copy.instructionId);
    expect(steps[1]!.operations).toHaveLength(3);
    expect(steps[1]!.instruction.text).toBe("Sign in with an administrator account.");

    const originals = new Set(steps[0]!.operations.map((step) => step.id));
    expect(steps[1]!.operations.some((step) => originals.has(step.id))).toBe(false);
    // The copied evidence link points inside the copy, not back at the original.
    const copiedShot = steps[1]!.operations.find((step) => step.kind === "screenshot")!;
    expect(copiedShot.after).toBe(steps[1]!.operations[1]!.id);
  });

  it("deletes every operation of a step together", () => {
    const { draft, grouped, loose } = twoNumberedSteps();
    const left = removeInstruction(draft, grouped);

    expect(allSteps(left)).toHaveLength(1);
    expect(numberedSteps(left).map((entry) => entry.instruction.id)).toEqual([loose]);
    expect(removeInstruction(draft, "nothing")).toBe(draft);
  });

  it("names what a whole-step deletion would break, and nothing inside it", () => {
    const { draft, grouped } = twoNumberedSteps();
    // The screenshot links to the check, and both are inside this step.
    expect(instructionDependents(draft, grouped)).toEqual([]);

    const steps = numberedSteps(draft);
    const check = steps[0]!.operations[1]!;
    const outside = updateStep(draft, steps[1]!.operations[0]!.id, { after: check.id });
    expect(instructionDependents(outside, grouped).map((step) => step.id)).toEqual([
      steps[1]!.operations[0]!.id,
    ]);
  });

  it("moves a whole step into another section, keeping its grouping", () => {
    const { draft, grouped } = twoNumberedSteps();
    const sectioned = addSection(draft, "Verify");
    const moved = moveInstructionToSection(sectioned.draft, grouped, sectioned.sectionId);

    const steps = numberedSteps(moved);
    expect(steps.map((entry) => entry.sectionId)).toEqual(["steps", sectioned.sectionId]);
    const carried = steps.find((entry) => entry.instruction.id === grouped)!;
    expect(carried.operations).toHaveLength(3);
    expect(carried.instruction.text).toBe("Sign in with an administrator account.");
    expect(
      validateDefinition(draftToDefinition(moved, identity) as never),
    ).toEqual([]);
  });
});

describe("wording follows what a step does (ST-25.3)", () => {
  const optionCheck: NewStep = {
    kind: "assert",
    target: { label: "Account type" },
    property: "options",
    operator: "containsExactly",
    expected: "Current\nSavings",
  };

  function groupedChecks(): { draft: CaseDraft; instructionId: string; first: string; second: string } {
    const first = insertStep(createDraft("Accounts"), "steps", optionCheck);
    const second = insertStep(first.draft, "steps", {
      kind: "assert",
      target: { role: "heading", name: "Accounts" },
      property: "visibility",
      operator: "visible",
    });
    const grouped = groupIntoInstruction(second.draft, "steps", [first.stepId, second.stepId], {
      text: "Review the account types.",
    });
    return {
      draft: grouped.draft,
      instructionId: grouped.instructionId!,
      first: first.stepId,
      second: second.stepId,
    };
  }

  it("lists the options a check expects", () => {
    const step = (changes: Partial<Step>): Step => ({ id: "check", enabled: true, ...optionCheck, ...changes }) as Step;

    expect(generatedInstruction(step({}))).toMatch(/^Check that the only available options in .*Account type.* are Current and Savings\.$/);
    expect(generatedInstruction(step({ requireOrder: true }))).toContain("Current and Savings, in that order.");
    expect(generatedInstruction(step({ expected: "Current" }))).toMatch(/option in .* is Current\.$/);
    expect(generatedInstruction(step({ expected: "" }))).toMatch(/^Check the options in /);
  });

  it("flags one operation's wording only once its expected options change", () => {
    const { draft, instructionId, first, second } = groupedChecks();
    const worded = setWording(draft, instructionId, first, "Only two account types are offered.");

    expect(findStep(worded, first)?.description).toBe("Only two account types are offered.");
    expect(findStep(worded, second)?.description).toBeUndefined();
    expect(findNumberedStep(worded, instructionId)?.instruction.text).toBe("Review the account types.");
    expect(isOverrideStale(findStep(worded, first)!)).toBe(false);

    const changed = updateStep(worded, first, { expected: "Current\nSavings\nPremium" });
    expect(isOverrideStale(findStep(changed, first)!)).toBe(true);
    expect(isOverrideStale(findStep(setWording(changed, instructionId, first, "Three types are offered."), first)!)).toBe(false);
  });

  it("changes the whole step when it holds one operation or none is chosen", () => {
    const { draft, instructionId } = groupedChecks();
    expect(findNumberedStep(setWording(draft, instructionId, null, "Check the types."), instructionId)?.instruction.text).toBe("Check the types.");

    const single = insertStep(createDraft("Accounts"), "steps", optionCheck);
    const step = numberedSteps(single.draft)[0]!;
    const worded = setWording(single.draft, step.instruction.id, null, "Two types.");
    expect(numberedSteps(worded)[0]?.instruction.text).toBe("Two types.");
    expect(findStep(worded, single.stepId)?.description).toBe("Two types.");
  });

  it("accepts wording written before option checks listed their options", () => {
    const step = {
      id: "check",
      enabled: true,
      ...optionCheck,
      description: "Only two account types are offered.",
    } as Step;
    const earlier = generatedInstruction({ ...step, operator: "other" } as unknown as Step);

    expect(isOverrideStale({ ...step, descriptionBasis: earlier } as Step)).toBe(false);
    expect(isOverrideStale({ ...step, descriptionBasis: "Check something else." } as Step)).toBe(true);
  });

  it("does not flag a screenshot when only its caption changes", () => {
    const shot = insertStep(createDraft("Accounts"), "steps", { kind: "screenshot", caption: "Accounts" });
    const step = numberedSteps(shot.draft)[0]!;
    const captioned = updateStep(setWording(shot.draft, step.instruction.id, null, "Keep evidence."), shot.stepId, { caption: "Account list" });

    expect(isOverrideStale(findStep(captioned, shot.stepId)!)).toBe(false);
    const { instruction, operations } = numberedSteps(captioned)[0]!;
    expect(isInstructionStale(instruction, operations)).toBe(false);
  });
});

describe("three-way combination (ST-16.1, MVP-20, MVP-21)", () => {
  const check: Step = { id: "dashboard", kind: "assert", enabled: true, operator: "visible", target: { role: "heading", name: "Dashboard" } };
  const menu: Step = { id: "menu", kind: "assert", enabled: true, operator: "visible", target: { role: "button", name: "Account menu" } };
  const shot: Step = { id: "shot", kind: "screenshot", enabled: true, caption: "Dashboard", after: "dashboard" };
  const total: Step = { id: "total", kind: "assert", enabled: true, property: "text", operator: "equals", expected: "1", target: { role: "status", name: "Total" } };

  function saved(...steps: Step[]): CaseDefinition {
    return { schemaVersion: 2, kind: "case", uuid: "u", id: "LOGIN-001", name: "Login", revisionId: "r", sections: [{ id: "main", name: "Main", steps }] };
  }
  const ids = (result: Combination): string[] => (result.definition as CaseDefinition).sections[0]!.steps.map((step) => step.id);

  it("keeps a screenshot and a check added at one position, once each, in the chosen order", () => {
    const [base, mine, theirs] = [saved(check), saved(check, shot), saved(check, menu)];
    const open = combineRevisions(base, mine, theirs);
    expect(open.unresolved).toEqual(["order:section:main:step:dashboard"]);

    const chosen = combineRevisions(base, mine, theirs, {
      "order:section:main:step:dashboard": { order: ["step:menu", "step:shot"] },
    });
    expect(chosen.unresolved).toEqual([]);
    expect(chosen.problems).toEqual([]);
    expect(ids(chosen)).toEqual(["dashboard", "menu", "shot"]);
  });

  it("shows an identical addition once and lets a change be left out", () => {
    const both = combineRevisions(saved(check), saved(check, menu), saved(check, menu));
    expect(ids(both)).toEqual(["dashboard", "menu"]);
    expect(both.changes).toEqual([expect.objectContaining({ key: "add:step:menu", side: "both" })]);
    const left = combineRevisions(saved(check), saved(check), saved(check, menu), { "add:step:menu": { include: false } });
    expect(ids(left)).toEqual(["dashboard"]);
  });

  it("requires a decision for competing values and accepts either side or an edit", () => {
    const [base, mine, theirs] = [saved(total), saved({ ...total, expected: "2" }), saved({ ...total, expected: "3" })];
    const key = "edit:step:total:expected";
    expect(combineRevisions(base, mine, theirs).unresolved).toEqual([key]);
    for (const [decision, expected] of [[{ side: "mine" }, "2"], [{ side: "theirs" }, "3"], [{ value: "4" }, "4"]] as const) {
      const result = combineRevisions(base, mine, theirs, { [key]: decision });
      expect(result.unresolved).toEqual([]);
      expect((result.definition as CaseDefinition).sections[0]!.steps[0]!.expected).toBe(expected);
    }
  });

  it("distinguishes a move from an edit and asks about removal against modification", () => {
    const moved = combineRevisions(saved(check, menu), saved(menu, check), saved(check, { ...menu, caseSensitive: true }));
    expect(moved.changes.map((change) => change.type).sort()).toEqual(["edit", "move"]);
    expect(moved.unresolved).toEqual([]);

    const removal = combineRevisions(saved(check, total), saved(check), saved(check, { ...total, expected: "9" }));
    expect(removal.unresolved).toEqual(["remove:step:total"]);
    expect(ids(combineRevisions(saved(check, total), saved(check), saved(check, { ...total, expected: "9" }), { "remove:step:total": { side: "mine" } }))).toEqual(["dashboard"]);
  });

  it("renames a colliding addition and repairs a link to a removed check", () => {
    const collide = combineRevisions(saved(check), saved(check, menu), saved(check, { ...menu, target: { role: "link", name: "Help" } }));
    expect(new Set(ids(collide)).size).toBe(3);

    const broken = combineRevisions(saved(check, shot), saved(shot), saved(check, { ...shot, caption: "Edited" }));
    expect(broken.unresolved).toContain("link:step:shot");
    const repaired = combineRevisions(saved(check, shot), saved(shot), saved(check, { ...shot, caption: "Edited" }), { "link:step:shot": { value: "" } });
    expect(repaired.unresolved).toEqual([]);
    expect((repaired.definition as CaseDefinition).sections[0]!.steps[0]!.after).toBeUndefined();
  });

  it("compares dataset cells and reports rows a case no longer has", () => {
    const table = (value: string, rows = ["ada"]): DatasetDefinition => ({
      schemaVersion: 2, kind: "dataset", uuid: "d", id: "DATA", name: "Data", revisionId: "r",
      columns: [{ name: "name", type: "text" }], rows: rows.map((id) => ({ id, values: { name: value } })),
    });
    expect(combineRevisions(table("a"), table("b"), table("c")).unresolved).toEqual(["edit:row:ada:values.name"]);
    const pinned: CaseDefinition = { ...saved(check), dataset: { uuid: "d", revisionId: "r", rows: ["ada"] } };
    const renamed = { ...pinned, name: "Renamed" };
    expect(combineRevisions(pinned, renamed, pinned, {}, { dataset: () => table("a", ["bob"]) }).problems).toContain("the table has no row ada");
  });
});
