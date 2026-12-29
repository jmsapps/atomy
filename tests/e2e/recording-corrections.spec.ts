import { expect, test } from "@playwright/test";
import { saveStep, startEditor, type RunningEditor } from "../support/editor.js";
import { VITE_URL } from "../support/practice.js";

test.use({ trace: "off", screenshot: "off", video: "off" });

let editor: RunningEditor;

test.beforeEach(async () => {
  editor = await startEditor();
  await editor.controller.openTarget(`${VITE_URL}/login`);
  await editor.panel.press("Record");
});

test.afterEach(async () => {
  await editor.stop();
});

const target = () => editor.controller.page!;
const recorded = () =>
  editor.recorder
    .operations("pending")
    .filter(({ key }) => key !== 0)
    .map(({ step }) => step.action ?? step.property ?? step.kind);

async function takeScreenshot(): Promise<void> {
  const lastKey = () => editor.recorder.operations("pending").at(-1)?.key;
  const before = lastKey();
  await editor.panel.press("Take Screenshot");
  await target().getByRole("heading", { name: "Sign in" }).click();
  await expect.poll(lastKey).not.toBe(before);
}

async function showRecoveryOptions(): Promise<void> {
  await target().getByRole("button", { name: "Show recovery options" }).click();
}

test("retaking a check after cancelling Save Step replaces the first one", async () => {
  const { panel } = editor;
  await takeScreenshot();
  for (let attempt = 0; attempt < 2; attempt += 1) {
    await panel.press("Save Step");
    await panel.waitForScreen("step");
    await panel.click("Cancel");
    await takeScreenshot();
    await expect.poll(recorded).toEqual(["visibility"]);
  }
  await showRecoveryOptions();
  await takeScreenshot();
  await expect.poll(recorded).toEqual(["visibility", "click", "visibility"]);
});

test("what is recorded after discarding a step is kept", async () => {
  const { panel } = editor;
  await takeScreenshot();
  await saveStep(editor, { instruction: "Open the sign-in page." });
  await takeScreenshot();
  await showRecoveryOptions();
  await expect.poll(recorded).toEqual(["visibility", "click"]);
  await panel.press("Expand recorder");
  await panel.click("Discard Select Show recovery options.");
  await panel.press("Stop");
  await panel.click("Discard these operations");
  await panel.waitForTitle("Review and save");
  await panel.click("Resume");
  await expect.poll(() => editor.recorder.mode).toBe("recording");
  expect(recorded()).toEqual([]);

  await takeScreenshot();
  await showRecoveryOptions();
  await expect.poll(recorded).toEqual(["visibility", "click"]);
});

test("using the page while a step is reviewed leaves a visible gap", async () => {
  const { panel } = editor;
  await takeScreenshot();
  await panel.press("Save Step");
  await panel.waitForScreen("step");
  await showRecoveryOptions();
  await expect.poll(() => editor.recorder.snapshot().gapFlagged).toBe(true);
  await panel.click("Cancel");
  await expect.poll(recorded).toEqual(["visibility", "manual"]);

  await panel.press("Save Step");
  await panel.waitForScreen("step");
  await panel.click("Cancel");
  expect(recorded()).toEqual(["visibility", "manual"]);
});

test("an area without a name says what to pick instead", async () => {
  const { panel } = editor;
  await panel.press("Take Screenshot");
  await target().locator("body").click({ position: { x: 5, y: 400 } });
  await panel.waitForScreen("check");
  await panel.waitForText("This area has no name Atomy can find it by.");
  expect((await panel.read()).buttons.find(({ name }) => name === "Add check")?.disabled).toBe(true);
  await panel.click("Cancel");
  expect(recorded()).toEqual([]);
});
