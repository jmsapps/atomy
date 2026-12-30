import { expect, test, type Page } from "@playwright/test";
import { WorkspaceStore } from "@atomy/backend";
import { newUuid, type Step } from "@atomy/core";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startEditor, type RunningEditor } from "../support/editor.js";
import {
  chooseFromMenu,
  editCase,
  expectOutcome,
  goBack,
  insertStep,
  openBrowserAt,
  openProject,
  runCase,
  saveCase,
  seedCase,
  showCollection,
  stepAction,
  stepRows,
  visibleStep,
} from "../support/manager.js";
import { VITE_URL } from "../support/practice.js";

let editor: RunningEditor;
let root: string;
let store: WorkspaceStore;
let recovery: string;
let caseUuid: string;

const OPEN: Omit<Step, "enabled"> = { id: "open", kind: "action", action: "goto", value: `${VITE_URL}/login` };

function seedBlock(id: string, name: string, steps: readonly Step[]): string {
  const uuid = store.createBlock(editor.workspaceId, id, name);
  store.saveBlock(uuid, { schemaVersion: 2, kind: "block", uuid, id, name, revisionId: newUuid(), inputs: [], steps });
  return uuid;
}

function using(blockUuid: string): Step {
  const { revisionId, id, name } = store.readActiveBlock(blockUuid)!;
  return { id: "use", kind: "block", enabled: true, occurrenceId: "use", blockRef: { uuid: blockUuid, revisionId, id, name, follow: "latest" } };
}

const row = (page: Page, name: string) => page.locator("[data-block]").filter({ has: page.getByText(name, { exact: true }) });
const blockNames = () => store.listCases(editor.workspaceId, { kind: "block" }).map(({ name }) => name);

async function openBlockMenu(page: Page, name: string): Promise<void> {
  await page.getByRole("button", { name: `More for ${name}`, exact: true }).click();
}

test.beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "atomy-manage-blocks-"));
  store = new WorkspaceStore(join(root, "workspace.sqlite"));
  editor = await startEditor({ store });
  recovery = seedBlock("BLK-1", "Recovery options", [
    { enabled: true, ...visibleStep("title", "Sign in") },
    { enabled: true, ...visibleStep("title-again", "Sign in") },
  ]);
  caseUuid = seedCase(editor, { tcid: "SIGN-1", name: "Recover an account", steps: [OPEN, using(recovery)] });
});

test.afterEach(async () => {
  await editor.stop();
  store.close();
  rmSync(root, { recursive: true, force: true });
});

test("renaming a block shows the new name in the case, which still runs", async ({ page }) => {
  seedBlock("BLK-2", "Sign out", [{ enabled: true, ...visibleStep("heading", "Sign in") }]);
  await openProject(page, editor);
  await showCollection(page, "Blocks");
  await openBlockMenu(page, "Recovery options");
  await page.getByRole("menuitem", { name: "Rename" }).click();
  const dialog = page.getByRole("dialog", { name: "Rename block" });
  await dialog.getByLabel("Block name").fill("sign out");
  await dialog.getByRole("button", { name: "Rename" }).click();
  await expect(dialog.getByRole("alert")).toHaveText("A block already has that name.");
  await dialog.getByLabel("Block name").fill("Account recovery");
  await dialog.getByRole("button", { name: "Rename" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(row(page, "Account recovery")).toContainText("2 steps · Used by 1 case");
  await expect(page.getByText("Recovery options", { exact: true })).toHaveCount(0);

  await showCollection(page, "Cases");
  await editCase(page, "SIGN-1");
  await expect(stepRows(page).nth(1)).toContainText("Run the block “Account recovery”.");
  await stepRows(page).nth(1).click();
  await expect(page.locator("#block-reference")).toHaveText("Account recovery");
  await expect(page.locator("#step-instruction")).toHaveValue("Run the block “Account recovery”.");
  await expect(page.locator("#discard-changes")).toHaveCount(0);
  await goBack(page);
  await runCase(page, "SIGN-1");
  await expectOutcome(page, "Passed");
});

test("a block can be deleted once nothing uses it, and an old case version brings it back", async ({ page }) => {
  const nested = seedBlock("BLK-2", "Recovery journey", [using(recovery)]);
  const [using1] = store.history(caseUuid);
  await openProject(page, editor);
  await showCollection(page, "Blocks");
  await expect(row(page, "Recovery options")).toContainText("Used by 1 case, 1 block");
  await openBlockMenu(page, "Recovery options");
  const remove = page.getByRole("menuitem", { name: "Delete" });
  await expect(remove).toBeDisabled();
  await expect(remove).toContainText("In use");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Details for Recovery options" }).click();
  await expect(row(page, "Recovery options").locator(".members li")).toHaveText([/SIGN-1\s*Recover an account/, /Recovery journey\s*Block/]);

  await openBlockMenu(page, "Recovery journey");
  await expect(remove).toHaveCSS("color", "rgb(171, 50, 52)");
  await remove.click();
  const dialog = page.getByRole("dialog", { name: "Delete block?" });
  await expect(dialog).toContainText("Nothing uses “Recovery journey”.");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  expect(blockNames()).toHaveLength(2);
  await openBlockMenu(page, "Recovery journey");
  await remove.click();
  await dialog.getByRole("button", { name: "Delete block" }).click();
  await expect(row(page, "Recovery journey")).toHaveCount(0);
  await expect(row(page, "Recovery options")).toContainText("Used by 1 case");
  expect(store.readActiveBlock(nested)).not.toBeNull();

  await showCollection(page, "Cases");
  await editCase(page, "SIGN-1");
  await stepRows(page).nth(1).click();
  await stepAction(page, "Delete step");
  await saveCase(page);
  await goBack(page);
  await showCollection(page, "Blocks");
  await openBlockMenu(page, "Recovery options");
  await remove.click();
  await dialog.getByRole("button", { name: "Delete block" }).click();
  await expect(page.locator("#blocks-empty")).toBeVisible();

  await showCollection(page, "Cases");
  await editCase(page, "SIGN-1");
  await insertStep(page, "Add after");
  await expect(page.getByLabel("Insert block")).toHaveCount(0);
  await page.locator("#new-step").getByRole("button", { name: "Cancel" }).click();
  await goBack(page);
  store.restoreRevision(caseUuid, using1!.revisionId);
  await page.reload();
  await showCollection(page, "Blocks");
  await expect(row(page, "Recovery options")).toContainText("Used by 1 case");
  await showCollection(page, "Cases");
  await runCase(page, "SIGN-1");
  await expectOutcome(page, "Passed");
});

test("unsaved changes that use a block keep it, and so does a recording", async ({ page }) => {
  const spare = seedBlock("BLK-2", "Spare", [{ enabled: true, ...visibleStep("heading", "Sign in") }]);
  await openProject(page, editor);
  await editCase(page, "SIGN-1");
  await insertStep(page, "Add after");
  await page.getByLabel("Insert block").selectOption({ label: "Spare" });
  await page.getByRole("button", { name: "Save Step" }).click();
  await goBack(page);
  await showCollection(page, "Blocks");
  await expect(row(page, "Spare")).toContainText("Used by unsaved changes in 1 case");
  await openBlockMenu(page, "Spare");
  await expect(page.getByRole("menuitem", { name: "Delete" })).toBeDisabled();
  await page.keyboard.press("Escape");

  store.discardDraft(caseUuid);
  await page.reload();
  await openBrowserAt(page, editor, `${VITE_URL}/login`);
  await editor.panel.press("Record");
  await expect.poll(() => editor.recorder.mode).toBe("recording");
  await showCollection(page, "Blocks");
  await chooseFromMenu(page, "More for Spare", "Delete");
  const dialog = page.getByRole("dialog", { name: "Delete block?" });
  await dialog.getByRole("button", { name: "Delete block" }).click();
  await expect(dialog.getByRole("alert")).toHaveText("Finish or cancel the recording before deleting a block.");
  expect(store.getCase(spare)!.archived).toBe(false);
});
