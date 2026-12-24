import { draftFromRecording } from "@atomy/core";
import { expect, test, type Page } from "@playwright/test";
import { saveStep, startEditor, type RunningEditor } from "../support/editor.js";
import { PRACTICE_ACCOUNT, VITE_URL } from "../support/practice.js";

let editor: RunningEditor;

test.afterEach(async () => {
  await editor?.stop();
});

async function record(kind: "Case" | "Block" = "Case"): Promise<Page> {
  editor = await startEditor();
  await editor.controller.openTarget(`${VITE_URL}/login`);
  await editor.panel.choose("Record as", kind, "strip");
  await editor.panel.press("Record");
  return editor.controller.page!;
}

async function type(target: Page, label: string, value: string): Promise<void> {
  const control = target.getByLabel(label, { exact: true });
  await control.click();
  await control.fill(value);
}

async function signInOperations(target: Page): Promise<void> {
  await type(target, "Email", PRACTICE_ACCOUNT.email);
  await type(target, "Password", PRACTICE_ACCOUNT.password);
  await target.getByRole("button", { name: "Sign in" }).click();
  await target.getByRole("heading", { name: "Dashboard" }).waitFor();
}

test.describe("staging a block while recording a case (ST-23.3, PROJ-05)", () => {
  test("saves the sign-in as one step and one reference, with nothing published yet", async () => {
    const target = await record();
    await signInOperations(target);

    await editor.panel.press("Save Step");
    await editor.panel.waitForTitle("Save Step 1");
    const offered = (await editor.panel.read()).controls.find((control) => control.name === "Save as Block");
    expect(offered?.checked).toBe(false);
    await editor.panel.check("Save as Block");
    await editor.panel.fill("Block name", "Login");
    await editor.panel.click("Save Step");

    expect(editor.recorder.boundaries).toHaveLength(1);
    expect(editor.recorder.boundaries[0]!.block).toMatchObject({ id: "login", name: "Login" });
    expect(editor.recorder.mode).toBe("recording");
    expect(target.url()).toContain("/dashboard");
    expect(editor.store.listCases(editor.workspaceId, { kind: "block" })).toEqual([]);
  });

  test("refuses a taken name and offers one that is free", async () => {
    const target = await record();
    editor.store.createBlock(editor.workspaceId, "login", "Login");
    await signInOperations(target);

    await editor.panel.press("Save Step");
    await editor.panel.waitForTitle("Save Step 1");
    await editor.panel.check("Save as Block");
    await editor.panel.fill("Block name", "Login");
    await editor.panel.waitForText("Login is in use.");
    const save = (await editor.panel.read()).buttons.find((button) => button.name === "Save Step");
    expect(save?.disabled).toBe(true);

    await editor.panel.click("Use Login 2");
    expect(await editor.panel.value("Block name")).toBe("Login 2");
    await editor.panel.click("Save Step");
    expect(editor.recorder.boundaries[0]?.block).toMatchObject({ name: "Login 2", id: "login-2" });
  });

  test("keeps only later operations in the next step", async () => {
    const target = await record();
    await signInOperations(target);
    await saveStep(editor, { instruction: "Sign in with an administrator account.", block: { name: "Login" } });

    await target.getByRole("button", { name: "Customers", exact: true }).click();
    await editor.panel.press("Save Step");
    await editor.panel.waitForTitle("Save Step 2");
    const actions = (await editor.panel.read()).controls.filter((control) => control.name.startsWith("Action "));
    expect(actions.map((control) => control.value)).toEqual(["Select Customers."]);
    expect(target.url()).toContain("/customers");
  });
});

test.describe("what a block contains (NAV-01, PROJ-05)", () => {
  test("a second recording leaves its opening page with the case, outside the block", async () => {
    const target = await record();
    await signInOperations(target);
    await editor.controller.desk!.cancel();
    await target.goto(`${VITE_URL}/login`);

    await editor.panel.press("Record");
    await signInOperations(target);
    await saveStep(editor, { instruction: "Sign in.", block: { name: "Login" } });

    const { draft, blocks } = draftFromRecording(editor.recorder.steps(), editor.recorder.boundaries);
    expect(blocks[0]!.steps.map((step) => step.action)).toEqual(["fill", "fill", "click"]);
    expect(draft.sections[0]!.steps.map((step) => step.action ?? step.kind)).toEqual(["goto", "block"]);
  });

  test("a later step becomes a block of its own actions alone", async () => {
    const target = await record();
    await signInOperations(target);
    await saveStep(editor, { instruction: "Sign in." });
    await target.getByRole("button", { name: "Customers", exact: true }).click();
    await saveStep(editor, { instruction: "Open customers.", block: { name: "Customers" } });

    const { blocks } = draftFromRecording(editor.recorder.steps(), editor.recorder.boundaries);
    expect(blocks[0]!.steps.map((step) => step.action)).toEqual(["click"]);
  });
});

test.describe("recording a standalone block (ST-23.3, REC-03)", () => {
  test("offers no Save as Block and produces no case", async () => {
    const target = await record("Block");
    expect(editor.recorder.kind).toBe("block");
    await type(target, "Email", PRACTICE_ACCOUNT.email);
    await editor.panel.press("Save Step");
    await editor.panel.waitForTitle("Save Step 1");
    expect((await editor.panel.read()).controls.map((control) => control.name)).not.toContain("Save as Block");
    await editor.panel.click("Save Step");

    await type(target, "Password", PRACTICE_ACCOUNT.password);
    await saveStep(editor, { instruction: "Enter the administrator password." });
    expect(editor.recorder.boundaries).toHaveLength(2);
    expect(editor.recorder.boundaries.every((boundary) => boundary.block === undefined)).toBe(true);
    expect(editor.store.listCases(editor.workspaceId, {})).toEqual([]);
  });
});
