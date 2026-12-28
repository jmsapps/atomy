import { expect, test, type Page } from "@playwright/test";
import { reviewStep, saveStep, startEditor, type RunningEditor } from "../support/editor.js";
import { PRACTICE_ACCOUNT, VITE_URL, signIn } from "../support/practice.js";

let editor: RunningEditor;

test.afterEach(async () => {
  await editor?.stop();
});

async function recordOnLogin(): Promise<Page> {
  editor = await startEditor();
  await editor.controller.openTarget(`${VITE_URL}/login`);
  await editor.panel.press("Record");
  expect(editor.recorder.mode).toBe("recording");
  return editor.controller.page!;
}

async function type(target: Page, label: string, value: string): Promise<void> {
  const control = target.getByLabel(label, { exact: true });
  await control.click();
  await control.fill(value);
}

const steps = () => editor.recorder.steps().map((entry) => entry.step);

test.describe("reviewing a step before it is saved (ST-23.3, REC-03)", () => {
  test("suggests wording for every action, pauses capture, and keeps everything on Cancel", async () => {
    const target = await recordOnLogin();
    const { panel } = editor;
    await type(target, "Email", PRACTICE_ACCOUNT.email);
    await target.getByRole("button", { name: "Sign in" }).click();
    await expect.poll(() => editor.recorder.pendingOperations).toBeGreaterThan(1);

    await panel.press("Save Step");
    await panel.waitForTitle("Save Step 1");
    expect(editor.recorder.mode).toBe("paused");
    expect(await panel.value("Action 1 instruction")).toBe("Open the login page.");
    expect(await panel.value("Action 2 instruction")).toBe("Fill the Email field.");
    expect(await panel.value("Action 3 instruction")).toBe("Select Sign in.");
    const pending = editor.recorder.pendingOperations;

    await panel.click("Cancel");
    expect(editor.recorder.mode).toBe("recording");
    expect(editor.recorder.boundaries).toEqual([]);
    expect(editor.recorder.pendingOperations).toBe(pending);
    expect(editor.controller.desk!.panelOpen).toBe(false);

    await saveStep(editor, {
      instruction: "Sign in with an administrator account.",
      expected: "The heading reads “Dashboard”.",
    });
    expect(editor.recorder.boundaries).toHaveLength(1);
    expect(editor.recorder.boundaries[0]).toMatchObject({
      text: "Sign in with an administrator account.",
      expectedResult: "The heading reads “Dashboard”.",
    });
    expect(editor.recorder.mode).toBe("recording");
    expect(editor.recorder.pendingOperations).toBe(0);
  });

  test("shows typed test data without asking about it, and drops a removed edit", async () => {
    const target = await recordOnLogin();
    const { panel } = editor;
    await type(target, "Email", "confirmed@example.test");
    await target.getByRole("button", { name: "Show recovery options" }).click();
    await type(target, "Recovery email", "discarded@example.test");
    await target.getByRole("button", { name: "Sign in" }).click();

    await panel.click("Expand recorder", "strip");
    await panel.waitForText("Test data · discarded@example.test");
    await panel.click("Discard Fill the Recovery email field.");
    await panel.click("Save Step");
    await panel.waitForTitle("Save Step 1");
    await panel.waitForText("Test data · confirmed@example.test");
    await reviewStep(editor, { instruction: "Enter the account details." });

    const fills = steps().filter((step) => step.action === "fill");
    expect(fills.map((step) => step.value)).toEqual(["confirmed@example.test"]);
    expect(fills[0]?.unresolved).not.toBe(true);
    expect(JSON.stringify(editor.recorder.confirmedCheckpoint())).not.toContain("discarded@example.test");
  });

  test("flushes an edit that was still open when the step was saved", async () => {
    const target = await recordOnLogin();
    await type(target, "Email", "still-focused@example.test");
    await saveStep(editor, { instruction: "Enter the email address." });

    const fills = steps().filter((step) => step.action === "fill");
    expect(fills.map((step) => step.value)).toEqual(["still-focused@example.test"]);
  });

  test("keeps the wording and screenshot caption confirmed, and what each action does", async () => {
    const target = await recordOnLogin();
    const { panel } = editor;
    await target.getByRole("button", { name: "Show recovery options" }).click();
    await panel.press("Take Screenshot");
    await target.getByLabel("Recovery email", { exact: true }).click();
    await panel.waitForText("Check with screenshot added", "toast");
    await panel.press("Save Step");
    await panel.waitForTitle("Save Step 1");

    await panel.fill("Action 1 instruction", "Go to the sign-in page.");
    await panel.fill("Action 2 instruction", "Reveal the recovery form.");
    await panel.fill("Screenshot caption", "The form before submitting");
    await panel.click("Save Step");

    const [opening, click, check] = steps();
    expect(opening).toMatchObject({ action: "goto", value: `${VITE_URL}/login`, description: "Go to the sign-in page." });
    expect(click).toMatchObject({
      action: "click",
      target: { role: "button", name: "Show recovery options" },
      description: "Reveal the recovery form.",
    });
    expect(check).toMatchObject({
      kind: "assert",
      property: "visibility",
      operator: "visible",
      screenshot: { area: "viewport", caption: "The form before submitting" },
    });
  });

  test("continues with exactly one new action and no Resume", async () => {
    const target = await recordOnLogin();
    const { panel } = editor;
    let resumes = 0;
    editor.recorder.onChange((snapshot) => {
      if (snapshot.mode === "idle") resumes += 1;
    });
    await type(target, "Email", PRACTICE_ACCOUNT.email);
    await saveStep(editor, { instruction: "Enter the email address." });

    expect((await panel.read("strip")).buttons.map((button) => button.name)).not.toContain("Resume");
    await type(target, "Password", PRACTICE_ACCOUNT.password);
    await panel.press("Save Step");
    await panel.waitForTitle("Save Step 2");

    const actions = (await panel.read()).controls.filter((control) => control.name.startsWith("Action "));
    expect(actions.map((control) => control.value)).toEqual(["Fill the Password field."]);
    expect(resumes).toBe(0);
  });

  test("a repeated confirmation saves the step once", async () => {
    const target = await recordOnLogin();
    const { panel } = editor;
    await target.getByRole("button", { name: "Show recovery options" }).click();
    await panel.press("Save Step");
    await panel.waitForTitle("Save Step 1");
    await editor.controller.desk!.host!.evaluate(
      "panel",
      `(() => { const node = document.querySelector("footer .primary"); node.click(); node.click(); node.click(); })()`,
    );
    await expect.poll(() => editor.recorder.boundaries.length).toBe(1);
    await editor.controller.desk!.settled();
    expect(editor.recorder.boundaries).toHaveLength(1);
    expect(editor.recorder.mode).toBe("recording");
  });

  test("collapsing mid-review keeps the unfinished wording", async () => {
    const target = await recordOnLogin();
    const { panel } = editor;
    await target.getByRole("button", { name: "Show recovery options" }).click();
    await panel.press("Save Step");
    await panel.waitForTitle("Save Step 1");
    await panel.fill("Instruction", "A half-written instruc");
    await panel.click("Collapse panel");

    expect(editor.controller.desk!.panelOpen).toBe(false);
    expect((await panel.read("strip")).buttons.map((button) => button.name)).toEqual(["Save Step 1"]);
    expect(editor.recorder.boundaries).toEqual([]);

    await panel.press("Save Step 1");
    await panel.waitForTitle("Save Step 1");
    expect(await panel.value("Instruction")).toBe("A half-written instruc");
  });
});

test.describe("prose and executable checks stay separate (ST-23.3, REC-02)", () => {
  test("editing the wording never changes what a check does", async () => {
    const target = await recordOnLogin();
    const { panel } = editor;
    await signIn(target, VITE_URL);
    await target.getByRole("heading", { name: "Dashboard" }).click({ modifiers: ["Control"] });
    await panel.waitForTitle("Add a check");
    await panel.choose("Property", "Text");
    expect(await panel.value("Expected text")).toBe("Dashboard");
    await panel.click("Add check");

    await saveStep(editor, {
      instruction: "Confirm the dashboard is reached.",
      expected: "Something entirely different.",
    });
    expect(steps().find((step) => step.kind === "assert")).toMatchObject({
      property: "text",
      operator: "equals",
      expected: "Dashboard",
      target: { role: "heading", name: "Dashboard" },
    });
  });
});
