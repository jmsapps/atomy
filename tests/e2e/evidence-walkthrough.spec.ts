import { expect, test, type Page } from "@playwright/test";
import { WorkspaceStore } from "@atomy/backend";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { publishCase, saveStep, startEditor, type RunningEditor } from "../support/editor.js";
import { editCase, expandStep, goBack, openProject, openTool, runCase, saveCase, stepRows } from "../support/manager.js";
import { PRACTICE_ACCOUNT, VITE_URL, resetPractice } from "../support/practice.js";

const TARGETS = [
  { name: "Vite React", url: VITE_URL },
] as const;

let editor: RunningEditor;
let root: string;
let store: WorkspaceStore;

async function fillFromVault(targetPage: Page, label: string, value: string): Promise<void> {
  const { panel } = editor;
  await panel.pick(targetPage.getByLabel(label, { exact: true }));
  await panel.click("Create saved value");
  await panel.fill("Value", value);
  await panel.click("Save and fill");
  await expect(targetPage.getByLabel(label, { exact: true })).toHaveValue(value);
}

test.beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "atomy-walkthrough-"));
  store = new WorkspaceStore(join(root, "workspace.sqlite"));
  editor = await startEditor({ store });
  editor.recorder.setArtifactsRoot(join(root, "previews"));
});

test.afterEach(async () => {
  await editor?.stop();
  store.close();
  rmSync(root, { recursive: true, force: true });
});

for (const target of TARGETS) {
  test.describe(`${target.name} customer evidence walkthrough (ST-9.6)`, () => {
    test("follows the documented walkthrough from an empty project", async ({ page }) => {
      await resetPractice(page, target.url);
      await openProject(page, editor);
      await openTool(page, "Project details");
      await page.locator("#project-url").fill(`${target.url}/login`);
      await page.getByRole("button", { name: "Save details" }).click();
      await expect(page.getByRole("status")).toHaveText("Saved.");
      await goBack(page);
      await page.getByRole("button", { name: "Open browser", exact: true }).click();
      await expect.poll(() => editor.controller.page?.url() ?? "").toBe(`${target.url}/login`);

      const { panel } = editor;
      const targetPage = editor.controller.page!;
      await panel.press("Record");
      await fillFromVault(targetPage, "Email", PRACTICE_ACCOUNT.email);
      await fillFromVault(targetPage, "Password", PRACTICE_ACCOUNT.password);
      await targetPage.getByRole("button", { name: "Sign in" }).click();
      await targetPage.getByRole("heading", { name: "Dashboard" }).waitFor();
      await saveStep(editor, { instruction: "Sign in." });

      await targetPage.getByRole("button", { name: "Customers", exact: true }).click();
      await targetPage.getByRole("button", { name: "View Ada Fairweather" }).click();
      await targetPage.getByRole("heading", { name: "Ada Fairweather" }).waitFor();
      await targetPage.getByLabel("Full name").fill("Ada Reframed");
      await targetPage.getByLabel("Plan").focus();
      await targetPage.keyboard.type("Starter");
      await expect(targetPage.getByLabel("Plan")).toHaveValue("Starter");
      await targetPage.getByRole("button", { name: "Save changes" }).click();
      const notice = targetPage.getByRole("status");
      await expect(notice).toHaveText("Customer saved.");

      await panel.pick(notice);
      await panel.choose("Property", "Visibility");
      await panel.click("Add check");

      await panel.press("Take Screenshot");
      await saveStep(editor, { instruction: "Edit the customer." });
      await panel.press("Stop");
      await publishCase(editor, "Edit a customer", "CUST-001");

      await openProject(page, editor);
      await editCase(page, "CUST-001");
      await expandStep(page, 2);
      await stepRows(page).filter({ hasText: "Capture" }).click();
      await page.locator("#landmark-review summary").click();
      await expect(page.locator("#checkpoint-preview")).toBeVisible();
      await page.getByRole("checkbox", { name: "Require Account menu" }).check();
      await saveCase(page);

      await goBack(page);
      await runCase(page, "CUST-001");
      await expect(page.locator("#run-outcome")).toContainText(/Passed|Failed|Incomplete/, {
        timeout: 90_000,
      });

      // The evidence checkpoint reports how much of its framing survived.
      const results = page.getByRole("table", { name: "Run results" });
      const evidence = results.getByRole("row").filter({ hasText: "Capture" });
      await expect(evidence).toContainText(/\d+ of \d+ in frame/);

      const caseUuid = store.listCases(editor.workspaceId)[0]!.uuid;
      const run = store.readRun(store.listRuns(caseUuid)[0]!.runId)!;
      const shot = run.steps.find((step) => step.instruction.startsWith("Capture"));
      expect(shot).toBeDefined();
      expect(shot!.observed).toMatch(/\d+ of \d+ in frame/);
      const saved = store.readActive(caseUuid)!.sections.flatMap((section) => section.steps);
      expect(saved.filter((step) => step.action === "fill" || step.action === "select").map((step) => step.value).slice(2))
        .toEqual(["Ada Reframed", "Starter"]);
      // Neither credential reached the stored evidence record.
      expect(JSON.stringify(run)).not.toContain(PRACTICE_ACCOUNT.password);
      expect(JSON.stringify(run)).not.toContain(PRACTICE_ACCOUNT.email);
    });
  });
}
