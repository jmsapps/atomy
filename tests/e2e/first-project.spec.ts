import { expect, test } from "@playwright/test";
import { startEditor, type RunningEditor } from "../support/editor.js";
import { openTool } from "../support/manager.js";
import { VITE_URL } from "../support/practice.js";

let editor: RunningEditor;

test.beforeEach(async () => {
  editor = await startEditor({ noProject: true });
});

test.afterEach(async () => editor.stop());

test("a new library leads from New project to the project's own page in the browser", async ({ page }) => {
  await page.goto(editor.url);
  await expect(page.getByRole("list", { name: "Projects" })).toHaveCount(0);

  await page.getByRole("button", { name: "New project" }).click();
  await page.getByLabel("Project name").fill("Customer Portal");
  await page.getByRole("button", { name: "Create project" }).click();
  await expect(page.getByRole("heading", { name: "Customer Portal", level: 1 })).toBeVisible();

  await openTool(page, "Project details");
  await page.getByLabel("Project URL").fill(`${VITE_URL}/login`);
  await page.getByRole("button", { name: "Save details" }).click();
  await expect(page.getByText("Saved.", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Back to cases" }).click();

  await page.getByRole("button", { name: "Open browser", exact: true }).click();
  await expect.poll(() => editor.controller.page?.url() ?? "").toBe(`${VITE_URL}/login`);
});
