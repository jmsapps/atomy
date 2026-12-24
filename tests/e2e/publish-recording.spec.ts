import { expect, test, type Page } from "@playwright/test";
import { WorkspaceStore, replay } from "@atomy/backend";
import { followsLatest, resolveInstructions } from "@atomy/core";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { saveStep, startEditor, stopRecording, type RunningEditor } from "../support/editor.js";
import { PRACTICE_ACCOUNT, VITE_URL } from "../support/practice.js";

let editor: RunningEditor;
let root: string;
let store: WorkspaceStore;

test.beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "atomy-publish-"));
  store = new WorkspaceStore(join(root, "workspace.sqlite"));
});

test.afterEach(async () => {
  await editor?.stop();
  store.close();
  rmSync(root, { recursive: true, force: true });
});

async function record(kind: "Case" | "Block" = "Case"): Promise<Page> {
  editor = await startEditor({ store });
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

const cases = () => store.listCases(editor.workspaceId, {});
const blocks = () => store.listCases(editor.workspaceId, { kind: "block" });
const saveButton = async () => (await editor.panel.read()).buttons.find((button) => button.name === "Save");

async function reachReview(): Promise<Page> {
  const target = await record();
  await target.getByRole("button", { name: "Show recovery options" }).click();
  await saveStep(editor, { instruction: "Show the recovery options.", block: { name: "Recovery" } });
  await type(target, "Recovery email", "recover@example.test");
  await saveStep(editor, { instruction: "Enter a recovery address.", expected: "The address is accepted." });
  await editor.panel.press("Stop");
  await editor.panel.waitForTitle("Review and save");
  return target;
}

test.describe("stopping with unfinished operations (ST-23.4, REC-03)", () => {
  test("continues, saves or discards, and never invents a final step", async () => {
    const target = await record();
    const { panel } = editor;
    await type(target, "Email", PRACTICE_ACCOUNT.email);
    await saveStep(editor, { instruction: "Enter the administrator email." });
    await target.getByRole("button", { name: "Show recovery options" }).click();

    await panel.press("Stop");
    await panel.waitForTitle("Finish this step?");
    await panel.waitForText("Step 2 has 1 action. Step 1 is already in the draft.");
    expect(editor.recorder.boundaries).toHaveLength(1);

    await panel.click("Continue recording");
    expect(editor.recorder.mode).toBe("recording");
    expect(editor.recorder.pendingOperations).toBe(1);

    await panel.press("Stop");
    await panel.click("Save Step");
    await panel.waitForTitle("Save Step 2");
    await panel.click("Save Step");
    await panel.waitForTitle("Review and save");
    expect(editor.recorder.boundaries).toHaveLength(2);

    await panel.click("Resume");
    expect(editor.recorder.mode).toBe("recording");
    await target.getByRole("button", { name: "Sign in" }).click();
    await expect.poll(() => editor.recorder.pendingOperations).toBe(1);
    await panel.press("Stop");
    await panel.click("Discard these operations");
    await panel.waitForTitle("Review and save");
    expect(editor.recorder.boundaries).toHaveLength(2);
    expect(editor.recorder.pendingOperations).toBe(0);
  });

  test("an empty recording offers discard or resume, not a save", async () => {
    await record();
    await editor.panel.press("Stop");
    await editor.panel.waitForTitle("Nothing recorded");
    await editor.panel.click("Resume");
    expect(editor.recorder.mode).toBe("recording");
    await editor.panel.press("Stop");
    await editor.panel.click("Discard");
    expect(editor.recorder.mode).toBe("idle");
    expect(cases()).toEqual([]);
  });
});

test.describe("reviewing and publishing in the browser (ST-23.4, REC-03, MVP-02)", () => {
  test("saves one case, one block and one group together, then replays", async () => {
    await reachReview();
    const { panel } = editor;
    await panel.waitForText("1 · Show the recovery options.");
    await panel.waitForText("2 · Enter a recovery address.");
    await panel.waitForText("Ready to save 1 case and 1 new block");

    await panel.fill("Case name", "Recover an account");
    await panel.fill("Case ID", "Rec-0a1");
    await panel.choose("Group", "New group");
    await panel.waitForText("Name the new group.");
    expect((await saveButton())?.disabled).toBe(true);
    await panel.fill("New group", "Accounts");
    await panel.click("Save");
    await panel.waitForText("Recover an account · v1 saved", "toast");
    await panel.waitForText("Recovery · v1 saved to Blocks", "toast");

    expect(cases().map(({ tcid, name }) => ({ tcid, name }))).toEqual([
      { tcid: "Rec-0a1", name: "Recover an account" },
    ]);
    expect(blocks().map((row) => row.name)).toEqual(["Recovery"]);
    expect(store.listGroups(editor.workspaceId).map((group) => group.name)).toEqual(["Accounts"]);
    expect(store.listRecordings(editor.workspaceId)).toEqual([]);
    expect(editor.recorder.mode).toBe("idle");

    const definition = store.readActive(cases()[0]!.uuid)!;
    const section = definition.sections[0]!;
    expect(resolveInstructions(section).map((instruction) => instruction.text)).toEqual([
      "Show the recovery options.",
      "Enter a recovery address.",
    ]);
    const reference = section.steps.find((step) => step.kind === "block")!;
    expect(reference.blockRef?.uuid).toBe(blocks()[0]!.uuid);
    expect(followsLatest(reference.blockRef!)).toBe(true);

    const blockSteps = store.readActiveBlock(blocks()[0]!.uuid)!.steps;
    expect(blockSteps.map((step) => step.description)).toContain("Select Show recovery options.");
    const replayed = await replay(
      section.steps.flatMap((step) => (step.kind === "block" ? blockSteps : [step])),
      { startUrl: `${VITE_URL}/login`, headless: true },
    );
    expect(replayed.outcome, JSON.stringify(replayed.steps)).toBe("passed");
  });

  test("View in Cases reuses the open manager, and protects its unsaved changes", async ({ page }) => {
    const opened: string[] = [];
    editor = await startEditor({ store, openManager: (url) => opened.push(url) });
    await editor.controller.openTarget(`${VITE_URL}/login`);
    const { panel } = editor;
    const saveCase = async (name: string): Promise<void> => {
      await panel.press("Record");
      await panel.waitForButton("Stop", "strip");
      await editor.controller.page!.getByRole("button", { name: "Show recovery options" }).click();
      await saveStep(editor, { instruction: "Show the recovery options." });
      await panel.press("Stop");
      await panel.fill("Case name", name);
      await panel.click("Save");
      await panel.waitForText(`${name} · v1 saved`, "toast");
      await panel.click("View in Cases", "toast");
    };

    await saveCase("First case");
    await expect.poll(() => opened.length).toBe(1);

    await page.goto(opened[0]!);
    const title = page.getByLabel("Case title");
    await expect(title).toHaveValue("First case");
    await saveCase("Second case");
    await panel.waitForText("Switch to your Atomy tab to see it", "toast");
    await expect(title).toHaveValue("Second case");

    await title.fill("Edited here");
    await saveCase("Third case");
    const offer = page.locator("#offered-case");
    await expect(offer).toContainText("Third case was saved.");
    await expect(offer).toBeInViewport();
    await expect(title).toHaveValue("Edited here");
    await offer.getByRole("button", { name: "Discard changes and open" }).click();
    await expect(title).toHaveValue("Third case");
    await expect(offer).toHaveCount(0);
    expect(opened).toHaveLength(1);
  });

  test("a taken ID is explained at the field and one press repairs it", async () => {
    await reachReview();
    store.createCase(editor.workspaceId, "ACC-001", "Taken");
    const { panel } = editor;
    await panel.fill("Case ID", "ACC-001");
    await panel.waitForText("ACC-001 is in use.");
    expect((await panel.read()).text).not.toContain("Ready to save");
    expect((await saveButton())?.disabled).toBe(true);

    await panel.click("Use ACC-002");
    expect(await panel.value("Case ID")).toBe("ACC-002");
    await panel.waitForText("Ready to save");
    await panel.click("Save");
    await panel.waitForText("saved", "toast");
    expect(cases()).toHaveLength(2);
    expect(blocks()).toHaveLength(1);
  });

  test("an interrupted write publishes nothing, keeps the draft and saves on retry", async () => {
    await reachReview();
    const { panel } = editor;
    await panel.fill("Case name", "Recover an account");
    const failing = store as unknown as { publishRecording: (...args: unknown[]) => unknown };
    const original = failing.publishRecording;
    failing.publishRecording = () => {
      throw new Error("The project file is locked.");
    };
    await panel.click("Save");
    await panel.waitForText("The project file is locked.");
    expect((await panel.read()).text).not.toContain("Ready to save");
    expect(cases()).toEqual([]);
    expect(blocks()).toEqual([]);
    expect(await panel.value("Case name")).toBe("Recover an account");

    failing.publishRecording = original;
    await panel.click("Save");
    await panel.waitForText("saved", "toast");
    expect(cases()).toHaveLength(1);
    expect(blocks()).toHaveLength(1);
  });

  test("edits a step from the review, then undoes and redoes it", async () => {
    await reachReview();
    const { panel } = editor;
    await panel.click("Edit step 2");
    await panel.waitForTitle("Edit Step 2");
    await panel.fill("Instruction", "Type a recovery address.");
    await panel.click("Save changes");
    await panel.waitForText("2 · Type a recovery address.");
    await panel.click("Undo");
    await panel.waitForText("2 · Enter a recovery address.");
    await panel.click("Redo");
    await panel.waitForText("2 · Type a recovery address.");
  });

  test("discarding asks once and removes the staged block with the recording", async () => {
    await reachReview();
    await editor.panel.click("Discard");
    await editor.panel.click("Keep it");
    expect(editor.recorder.boundaries).toHaveLength(2);
    await editor.panel.click("Discard");
    await editor.panel.click("Discard recording");
    expect(cases()).toEqual([]);
    expect(blocks()).toEqual([]);
    expect(store.listRecordings(editor.workspaceId)).toEqual([]);
    expect(editor.recorder.mode).toBe("idle");
  });

  test("a standalone block publishes its steps and no case", async () => {
    const target = await record("Block");
    const { panel } = editor;
    await type(target, "Email", PRACTICE_ACCOUNT.email);
    await saveStep(editor, { instruction: "Enter the administrator email." });
    await target.getByRole("button", { name: "Show recovery options" }).click();
    await saveStep(editor, { instruction: "Show the recovery options." });
    await panel.press("Stop");
    await panel.waitForTitle("Save block");
    await panel.waitForText("2 steps");
    await panel.fill("Block name", "Start recovery");
    await panel.choose("Start", "Start on current page");
    await panel.waitForText("Ready to save 1 block");
    await panel.click("Save");
    await panel.waitForText("Start recovery · v1 saved", "toast");

    expect(blocks().map((row) => row.name)).toEqual(["Start recovery"]);
    expect(cases()).toEqual([]);
    const steps = store.readActiveBlock(blocks()[0]!.uuid)!.steps;
    expect(steps.map((step) => step.action)).toEqual(["fill", "click"]);
    expect(store.listRecordings(editor.workspaceId)).toEqual([]);
  });
});

test.describe("recording into a draft that is already open (REC-04)", () => {
  test("hands the steps back to the editor instead of publishing", async ({ page }) => {
    editor = await startEditor({ store });
    await page.goto(editor.url);
    await page.getByLabel("Target URL").fill(`${VITE_URL}/login`);
    await page.getByRole("button", { name: "Open browser" }).click();
    await expect(page.getByText("Target open", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Record", exact: true }).click();
    await expect.poll(() => editor.recorder.mode).toBe("recording");
    await editor.controller.page!.getByRole("button", { name: "Show recovery options" }).click();
    await stopRecording(editor, page, "Show the recovery options.");

    await expect.poll(() => editor.recorder.mode).toBe("stopped");
    await page.getByRole("button", { name: "Insert recorded steps" }).click();
    const drafted = page.getByRole("listbox", { name: "Case steps" }).getByRole("option");
    await expect(drafted).toHaveCount(1);
    await expect(drafted).toContainText("Show the recovery options.");
    expect(cases()).toEqual([]);

    store.createCase(editor.workspaceId, "M3-001", "Taken");
    const review = page.getByRole("region", { name: "Review and save" });
    await page.locator("#publish-title").fill("Recover an account");
    await page.locator("#publish-tcid").fill("M3-001");
    await page.locator("#publish-recording").click();
    await expect(page.locator("#publish-error")).toContainText("M3-001");
    await expect(review).not.toContainText("Ready");
    await page.locator("#publish-tcid").fill("M3-002");
    await page.locator("#publish-recording").click();
    await expect.poll(() => cases().length).toBe(2);
  });
});
