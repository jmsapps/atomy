import { newUuid } from "@atomy/core";
import { expect, test, type Page } from "@playwright/test";
import { startEditor, type RunningEditor } from "../support/editor.js";
import {
  caseRow,
  editCase,
  expandCase,
  expectOutcome,
  goBack,
  openProject,
  openTool,
  runCase,
  seedCase,
  showCollection,
  stepRows,
  visibleStep,
} from "../support/manager.js";
import { VITE_URL } from "../support/practice.js";

let editor: RunningEditor;
let signIn: string;
let copy: string;

const steps = [
  { id: "open", kind: "action", action: "goto", value: `${VITE_URL}/login` },
  { ...visibleStep("heading", "Sign in"), screenshot: { area: "viewport" } },
] as const;

test.beforeEach(async () => {
  editor = await startEditor();
  signIn = seedCase(editor, { tcid: "SIGN-1", name: "Sign in", steps });
  copy = seedCase(editor, { tcid: "SIGN-1-COPY", name: "Sign in (copy)", steps });
});

test.afterEach(async () => {
  await editor.stop();
});

async function expectPath(page: Page, path: string): Promise<void> {
  await expect.poll(() => new URL(page.url()).pathname).toBe(path);
}

const tab = (page: Page, name: string) => page.getByRole("tab", { name: new RegExp(`^${name}`) });

test("reloading keeps the tab, tool or case that was open", async ({ page }) => {
  const project = `/${editor.workspaceId}`;
  await openProject(page, editor);
  await expectPath(page, `${project}/cases`);

  await showCollection(page, "Suites");
  await expectPath(page, `${project}/suites`);
  await page.reload();
  await expect(tab(page, "Suites")).toHaveAttribute("aria-selected", "true");
  await expect(page.locator(".brand")).toHaveJSProperty("complete", true);

  await openTool(page, "Datasets");
  await expectPath(page, `${project}/datasets`);
  await page.reload();
  await expect(page.getByRole("heading", { name: "Datasets", level: 1 })).toBeVisible();
  await goBack(page);

  await editCase(page, "SIGN-1");
  await expectPath(page, `${project}/cases/edit/${signIn}`);
  await page.reload();
  await expect(page.getByRole("heading", { name: "Sign in", level: 1 })).toBeVisible();
  await expect(stepRows(page)).toHaveCount(2);
  await expectPath(page, `${project}/cases/edit/${signIn}`);
  await goBack(page);

  await (await expandCase(page, "SIGN-1")).getByRole("button", { name: "Revisions" }).click();
  await page.reload();
  await expectPath(page, `${project}/cases/revisions/${signIn}`);
  await expect(page.getByText("SIGN-1 · Sign in")).toBeVisible();
});

test("reloading keeps a run result, and unsaved edits are still offered", async ({ page }) => {
  await openProject(page, editor);
  await runCase(page, "SIGN-1");
  await expectOutcome(page, "Passed");
  const [run] = editor.store.listRuns(signIn);
  await expectPath(page, `/${editor.workspaceId}/runs/result/${run!.runId}`);
  await page.reload();
  await expectOutcome(page, "Passed");
  await goBack(page);

  await editCase(page, "SIGN-1");
  await stepRows(page).first().click();
  await page.locator("#step-instruction").fill("Go to the sign-in page");
  await expect.poll(() => editor.store.readDraft(signIn)).not.toBeNull();
  await page.reload();
  await expect(page.locator("#case-editor")).toBeVisible();
  await expect(page.getByRole("button", { name: "Continue editing" })).toBeVisible();
});

test("the browser's Back and Forward move between pages", async ({ page }) => {
  await openProject(page, editor);
  await showCollection(page, "Blocks");
  await showCollection(page, "Cases");
  await editCase(page, "SIGN-1");
  await page.goBack();
  await expect(tab(page, "Cases")).toHaveAttribute("aria-selected", "true");
  await page.goBack();
  await expect(tab(page, "Blocks")).toHaveAttribute("aria-selected", "true");
  await page.goForward();
  await page.goForward();
  await expect(page.locator("#case-editor")).toBeVisible();
  for (let at = 0; at < 4; at += 1) await page.goBack();
  await expect(page.getByRole("button", { name: "Open Practice" })).toBeVisible();
  await expectPath(page, "/");
});

test("Back does not throw away unsaved changes to a block", async ({ page }) => {
  const { store, workspaceId } = editor;
  const uuid = store.createBlock(workspaceId, "BLK-1", "Login");
  store.saveBlock(uuid, {
    schemaVersion: 1, kind: "block", uuid, id: "BLK-1", name: "Login", revisionId: newUuid(), inputs: [],
    steps: [{ enabled: true, ...visibleStep("heading", "Sign in") }],
  });
  await openProject(page, editor);
  await showCollection(page, "Blocks");
  await page.getByRole("button", { name: "Details for Login" }).click();
  await page.getByRole("button", { name: /^Edit/ }).first().click();
  await expectPath(page, `/${workspaceId}/blocks/edit/${uuid}`);
  await page.reload();
  await expect(stepRows(page)).toHaveCount(1);
  await stepRows(page).first().click();
  await page.locator("#step-instruction").fill("Changed here");
  await page.goBack();
  await expect(page.locator("#editor-error")).toContainText("Save or discard your changes to this block");
  await expect(page.locator("#step-instruction")).toHaveValue("Changed here");
  await expectPath(page, `/${workspaceId}/blocks/edit/${uuid}`);
});

test("an address opens its own project, and says when its item is gone", async ({ page }) => {
  const other = editor.store.createWorkspace("Second").id;
  const token = new URL(editor.url).search;
  const origin = new URL(editor.url).origin;
  await page.goto(`${origin}/${other}/suites${token}`);
  await expect(page.getByRole("heading", { name: "Second", level: 1 })).toBeVisible();
  await expect(tab(page, "Suites")).toHaveAttribute("aria-selected", "true");

  await page.goto(`${origin}/${editor.workspaceId}/cases/edit/gone${token}`);
  await expect(page.locator("#editor-error")).toContainText("no longer in this project");
  await expectPath(page, `/${editor.workspaceId}/cases`);
  await expect(caseRow(page, "SIGN-1")).toBeVisible();

  await page.goto(`${origin}/no-such-project/cases${token}`);
  await expect(page.getByRole("button", { name: "Open Practice" })).toBeVisible();
});

test("saving a suite updates its count without a reload", async ({ page }) => {
  await openProject(page, editor);
  await page.getByLabel("Select SIGN-1", { exact: true }).check();
  await page.getByRole("button", { name: "Save as suite" }).click();
  await page.getByLabel("Suite name").fill("Run basic login");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(tab(page, "Suites")).toHaveText(/Suites\s*1/);
});

test("deletes a case only after confirming, and takes it out of its suites", async ({ page }) => {
  const { store, workspaceId } = editor;
  store.saveSelectionSuite(workspaceId, { name: "Both", caseUuids: [signIn, copy] });
  store.saveSelectionSuite(workspaceId, { name: "Only the copy", caseUuids: [copy] });
  await openProject(page, editor);
  await expect(tab(page, "Suites")).toHaveText(/Suites\s*2/);
  await runCase(page, "SIGN-1-COPY");
  await expectOutcome(page, "Passed");
  await goBack(page);

  await (await expandCase(page, "SIGN-1-COPY")).getByRole("button", { name: "Delete" }).click();
  const dialog = page.getByRole("dialog", { name: "Delete SIGN-1-COPY?" });
  await expect(dialog).toContainText("It will be removed from “Both”.");
  await expect(dialog).toContainText("“Only the copy” has no other cases, so that suite will be deleted too.");
  await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
  await page.screenshot({ path: test.info().outputPath("delete.png") });
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(caseRow(page, "SIGN-1-COPY")).toBeVisible();

  await caseRow(page, "SIGN-1-COPY").getByRole("button", { name: "Delete" }).click();
  await dialog.getByRole("button", { name: "Delete case" }).click();
  await expect(caseRow(page, "SIGN-1-COPY")).toHaveCount(0);
  await expect(tab(page, "Cases")).toHaveText(/Cases\s*1/);
  await expect(tab(page, "Suites")).toHaveText(/Suites\s*1/);
  await expect(caseRow(page, "SIGN-1")).toBeVisible();
  expect(store.getCase(copy)).toBeNull();
  expect(store.listRuns(copy)).toHaveLength(0);

  await showCollection(page, "Suites");
  await expect(page.getByRole("list", { name: "Suites" })).toContainText("1 case");
  await page.getByRole("button", { name: "Run Both" }).click();
  await expect.poll(() => store.listRuns(signIn).length, { timeout: 30_000 }).toBe(1);
});
