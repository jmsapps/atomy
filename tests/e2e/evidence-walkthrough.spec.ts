import { expect, test, type Page } from "@playwright/test";
import { WorkspaceStore } from "@atomy/backend";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startEditor, type RunningEditor, stopRecording } from "../support/editor.js";
import { PRACTICE_ACCOUNT, VITE_URL, resetPractice } from "../support/practice.js";

const TARGETS = [
  { name: "Vite React", url: VITE_URL },
] as const;

let editor: RunningEditor;
let root: string;
let store: WorkspaceStore;

async function openLibrary(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Library", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Library" })).toBeVisible();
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
    test("follows the documented walkthrough from a blank case", async ({ page }) => {
      await resetPractice(page, target.url);
      await page.goto(editor.url);

      // 1. a blank case
      await openLibrary(page);
      await page.getByLabel("Case ID").fill("CUST-001");
      await page.getByLabel("Title").fill("Edit a customer");
      await page.getByRole("button", { name: "Create case" }).click();
      await page.getByRole("button", { name: "Open CUST-001" }).click();

      // 2. credentials and target
      await page.getByLabel("Username / Email").fill(PRACTICE_ACCOUNT.email);
      await page.getByLabel("Password", { exact: true }).fill(PRACTICE_ACCOUNT.password);
      await page.getByRole("button", { name: "Use these credentials" }).click();
      await page.getByLabel("Target URL").fill(`${target.url}/login`);
      await page.getByRole("button", { name: "Open browser" }).click();
      await expect(page.getByText("Target open", { exact: true })).toBeVisible();

      // 3. record the sign-in
      const targetPage = editor.controller.page!;
      await page.getByRole("button", { name: "Record", exact: true }).click();
      await expect.poll(() => editor.recorder.mode).toBe("recording");
      await page.getByRole("button", { name: "Find form fields" }).click();
      await page.getByRole("checkbox", { name: "Confirm Email" }).check();
      await page.getByRole("checkbox", { name: "Confirm Password" }).check();
      await page.getByRole("button", { name: "Fill selected fields" }).click();
      await expect(targetPage.getByLabel("Email", { exact: true })).toHaveValue(
        PRACTICE_ACCOUNT.email,
      );
      await expect(targetPage.getByLabel("Password", { exact: true })).toHaveValue(
        PRACTICE_ACCOUNT.password,
      );
      await targetPage.getByRole("button", { name: "Sign in" }).click();
      await targetPage.getByRole("heading", { name: "Dashboard" }).waitFor();

      // 4. reach the customer
      await targetPage.getByRole("button", { name: "Customers", exact: true }).click();
      await targetPage.getByRole("button", { name: "View Ada Fairweather" }).click();
      await targetPage.getByRole("heading", { name: "Ada Fairweather" }).waitFor();

      // 5. edit ordinary fields through the confirmed path
      await page.getByRole("button", { name: "Find form fields" }).click();
      const ordinary = page.getByRole("table", { name: "Ordinary controls" });
      await ordinary.getByLabel("Value for Full name").fill("Ada Reframed");
      await ordinary.getByLabel("Value for Plan").selectOption("Starter");
      await page.getByRole("button", { name: "Save as test data" }).click();
      await expect(targetPage.getByLabel("Full name")).toHaveValue("Ada Reframed");

      // 6. save in the target so the notice exists, then check it
      await targetPage.getByRole("button", { name: "Save changes" }).click();
      await expect(targetPage.getByRole("status")).toHaveText("Customer saved.");

      // 7. one-click evidence
      await page.getByRole("button", { name: "Screenshot", exact: true }).click();
      await expect(page.locator("#landmark-review")).toBeVisible();
      await expect(page.locator("#checkpoint-preview")).toBeVisible();

      await stopRecording(editor, page, "Record the customer journey.");
      await page.getByRole("button", { name: "Insert recorded steps" }).click();

      await page.getByRole("button", { name: "Add check" }).click();
      await page.getByLabel("Target element").fill("Customer saved.");
      await expect(page.getByLabel("Property")).toHaveValue("visibility");

      // 8. save and run
      await page.getByRole("button", { name: "Save", exact: true }).click();
      await expect(page.getByText("Unsaved changes")).toHaveCount(0);

      await page.getByRole("button", { name: "Run", exact: true }).click();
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
      // Neither credential reached the stored evidence record.
      expect(JSON.stringify(run)).not.toContain(PRACTICE_ACCOUNT.password);
    });
  });
}
