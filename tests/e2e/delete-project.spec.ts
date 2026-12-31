import { expect, test, type Page } from "@playwright/test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WorkspaceStore } from "@atomy/backend";
import { openChannel } from "../support/commands.js";
import { startEditor, type RunningEditor } from "../support/editor.js";
import { chooseFromMenu, expectOutcome, openBrowserAt, openProject, runCase, seedCase, visibleStep } from "../support/manager.js";
import { VITE_URL } from "../support/practice.js";

test.use({ trace: "off", screenshot: "off", video: "off" });

let editor: RunningEditor;
let root: string;
let store: WorkspaceStore;
let other: string;

test.beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "atomy-delete-project-"));
  store = new WorkspaceStore(join(root, "workspace.sqlite"));
  editor = await startEditor({ store });
  other = store.createWorkspace("Other").id;
  seedCase(editor, {
    tcid: "SIGN-1",
    name: "Sign in",
    steps: [
      { id: "open", kind: "action", action: "goto", value: `${VITE_URL}/login` },
      { ...visibleStep("heading", "Sign in"), screenshot: { area: "viewport" } },
    ],
  });
});

test.afterEach(async () => {
  await editor.stop();
  store.close();
  rmSync(root, { recursive: true, force: true });
});

const dialog = (page: Page) => page.getByRole("dialog", { name: "Delete project?" });
const confirm = (page: Page) => dialog(page).getByRole("button", { name: "Delete project", exact: true });

test("typing delete unlocks the button, and confirming removes the project and what it stored", async ({ page }) => {
  await editor.secrets.write("doomed-value", "practice-password");
  store.project(editor.workspaceId).saveValue({ handle: "doomed-value", localName: "Password", role: "password", field: "Password" });
  await openProject(page, editor);
  await runCase(page, "SIGN-1");
  await expectOutcome(page, "Passed");
  const [run] = store.findRuns(editor.workspaceId, { environmentId: editor.environmentId });
  const screenshots = run!.steps.flatMap(({ evidencePath }) => evidencePath ?? []);
  expect(screenshots.length).toBeGreaterThan(0);
  expect(screenshots.every((path) => existsSync(path))).toBe(true);
  await openProject(page, editor);

  await page.getByRole("button", { name: "Project", exact: true }).click();
  const item = page.getByRole("menuitem").last();
  await expect(item).toHaveText("Delete project");
  await expect(item).toHaveCSS("color", "rgb(171, 50, 52)");
  await item.click();
  await expect(dialog(page)).toContainText("Practice");
  await expect(confirm(page)).toBeDisabled();
  await dialog(page).getByLabel("to confirm").fill("delet");
  await page.keyboard.press("Enter");
  await expect(confirm(page)).toBeDisabled();
  await dialog(page).getByRole("button", { name: "Cancel" }).click();
  expect(store.listWorkspaces()).toHaveLength(2);

  await chooseFromMenu(page, "Project", "Delete project");
  await expect(dialog(page).getByLabel("to confirm")).toBeFocused();
  await expect(dialog(page).getByLabel("to confirm")).toHaveValue("");
  await page.keyboard.type("delete");
  await confirm(page).click();

  await expect(page.getByRole("heading", { name: "Projects", level: 1 })).toBeVisible();
  await expect(page.getByRole("button", { name: "Open Practice" })).toHaveCount(0);
  await expect.poll(() => new URL(page.url()).pathname).toBe("/");
  await expect(page.getByRole("alert")).toHaveCount(0);
  expect(store.listWorkspaces().map(({ id }) => id)).toEqual([other]);
  expect(screenshots.some((path) => existsSync(path))).toBe(false);
  expect(editor.secrets.has("doomed-value")).toBe(false);

  await page.reload();
  await page.getByRole("button", { name: "Open Other", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Other", level: 1 })).toBeVisible();
});

test("a second window returns to Projects, and deleting the last project leaves New project", async ({ page, context }) => {
  store.deleteWorkspace(other);
  await openProject(page, editor);
  const second = await context.newPage();
  await openProject(second, editor);
  await chooseFromMenu(page, "Project", "Delete project");
  await dialog(page).getByLabel("to confirm").fill("delete");
  await page.keyboard.press("Enter");
  for (const window of [page, second]) {
    await expect(window.getByRole("heading", { name: "Projects", level: 1 })).toBeVisible();
    await expect(window.getByRole("button", { name: "New project" })).toBeVisible();
  }
  await page.getByRole("button", { name: "New project" }).click();
  await page.getByLabel("Project name").fill("Fresh");
  await page.getByRole("button", { name: "Create project" }).click();
  await expect(page.getByRole("heading", { name: "Fresh", level: 1 })).toBeVisible();
});

test("a recording keeps the project", async ({ page }) => {
  await openProject(page, editor);
  await openBrowserAt(page, editor, `${VITE_URL}/login`);
  await editor.panel.press("Record");
  await expect.poll(() => editor.recorder.mode).toBe("recording");
  await chooseFromMenu(page, "Project", "Delete project");
  await dialog(page).getByLabel("to confirm").fill("delete");
  await confirm(page).click();
  await expect(page.getByRole("alert")).toContainText("Finish or cancel the recording before deleting a project.");
  await expect(page.getByRole("heading", { name: "Practice", level: 1 })).toBeVisible();
  const channel = await openChannel(editor);
  expect((await channel.send({ type: "delete-project", projectId: other })).ok).toBe(false);
  channel.close();
  expect(store.listWorkspaces()).toHaveLength(2);
});
