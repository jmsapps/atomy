import { expect, test, type Page } from "@playwright/test";
import { WorkspaceStore } from "@atomy/backend";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startEditor, type RunningEditor } from "../support/editor.js";
import { PRACTICE_ACCOUNT, PYSX_URL, VITE_URL } from "../support/practice.js";

const TARGETS = [
  { name: "PYSX", url: PYSX_URL },
  { name: "Vite React", url: VITE_URL },
] as const;

let editor: RunningEditor;
let root: string;
let store: WorkspaceStore;

async function openLibrary(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Library", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Library" })).toBeVisible();
}

async function backToCase(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Case", exact: true }).click();
  await expect(page.getByLabel("Case title")).toBeVisible();
}

test.beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "atomy-author-"));
  store = new WorkspaceStore(join(root, "workspace.sqlite"));
  editor = await startEditor({ store });
});

test.afterEach(async () => {
  await editor?.stop();
  store.close();
  rmSync(root, { recursive: true, force: true });
});

for (const target of TARGETS) {
  test.describe(`${target.name} author, preview and run (ST-7.5)`, () => {
    test("records, checks, saves, previews and runs a case from blank", async ({ page }) => {
      await page.goto(editor.url);

      // --- a blank case in the library ---------------------------------------
      await openLibrary(page);
      await page.getByLabel("Case ID").fill("LOGIN-001");
      await page.getByLabel("Title").fill("Successful login");
      await page.getByRole("button", { name: "Create case" }).click();
      await page.getByRole("button", { name: "Open LOGIN-001" }).click();

      // --- credentials and target --------------------------------------------
      await page.getByLabel("Username / Email").fill(PRACTICE_ACCOUNT.email);
      await page.getByLabel("Password", { exact: true }).fill(PRACTICE_ACCOUNT.password);
      await page.getByRole("button", { name: "Use these credentials" }).click();
      await page.getByLabel("Target URL").fill(`${target.url}/login`);
      await page.getByRole("button", { name: "Open target" }).click();
      await expect(page.getByText("Target open", { exact: true })).toBeVisible();

      // --- record a login ------------------------------------------------------
      await page.getByRole("button", { name: "Record" }).click();
      await page.getByRole("button", { name: "Find form fields" }).click();
      await page.getByRole("checkbox", { name: "Confirm Email" }).check();
      await page.getByRole("checkbox", { name: "Confirm Password" }).check();
      await page.getByRole("button", { name: "Fill selected fields" }).click();

      const targetPage = editor.controller.page!;
      await expect(targetPage.getByLabel("Email", { exact: true })).toHaveValue(
        PRACTICE_ACCOUNT.email,
      );
      await targetPage.getByRole("button", { name: "Sign in" }).click();
      await targetPage.getByRole("heading", { name: "Dashboard" }).waitFor();

      await page.getByRole("button", { name: "Finish" }).click();
      await page.getByRole("button", { name: "Insert recorded steps" }).click();

      // --- author a check, deliberately wrong ---------------------------------
      await page.getByRole("button", { name: "Add check" }).click();
      await page.getByLabel("Target element").fill("Dashboard");
      await page.getByLabel("Property").selectOption("text");
      await page.getByLabel("Check", { exact: true }).selectOption("equals");
      await page.getByLabel("Expected value").fill("Dashboards");

      // --- preview shows the friendly credential label, not the reference -----
      await page.getByRole("tab", { name: "Instructions" }).click();
      const preview = page.getByRole("tabpanel");
      await expect(preview).toContainText("the session username");
      await expect(preview).toContainText("the session password");
      await expect(preview).not.toContainText(PRACTICE_ACCOUNT.password);
      await expect(preview).not.toContainText("{credential:");

      // --- save, reopen ---------------------------------------------------------
      await page.getByRole("button", { name: "Save", exact: true }).click();
      await expect(page.getByText("Unsaved changes")).toHaveCount(0);
      await openLibrary(page);
      await page.getByRole("button", { name: "Open LOGIN-001" }).click();
      await expect(page.getByLabel("Case title")).toHaveValue("Successful login");

      // --- run: the wrong expectation fails at its own step --------------------
      await page.getByRole("button", { name: "Run", exact: true }).click();
      await expect(page.locator("#run-outcome")).toContainText("Failed", { timeout: 60_000 });

      const results = page.getByRole("table", { name: "Run results" });
      const failedRow = results.getByRole("row").filter({ hasText: "failed" });
      await expect(failedRow).toContainText("Dashboards");
      await expect(failedRow).toContainText("Dashboard");

      // --- follow the failure to its step, fix it ------------------------------
      await page.getByRole("button", { name: /^Go to failing step/ }).click();
      await expect(page.getByLabel("Expected value")).toHaveValue("Dashboards");
      await page.getByLabel("Expected value").fill("Dashboard");
      await page.getByRole("button", { name: "Save", exact: true }).click();
      await expect(page.getByText("Unsaved changes")).toHaveCount(0);

      // --- rerun: it passes -----------------------------------------------------
      await page.getByRole("button", { name: "Run", exact: true }).click();
      await expect(page.locator("#run-outcome")).toContainText("Passed", { timeout: 60_000 });

      // --- the preview order matches the executed order ------------------------
      await backToCase(page);
      await page.getByRole("tab", { name: "Instructions" }).click();
      const previewOrder = await page
        .getByRole("tabpanel")
        .getByRole("row")
        .evaluateAll((rows) =>
          rows.slice(1).map((row) => row.querySelectorAll("td")[1]?.textContent?.trim() ?? ""),
        );

      const caseUuid = store.listCases(editor.workspaceId)[0]!.uuid;
      const runs = store.listRuns(caseUuid);
      expect(runs).toHaveLength(2);
      const latest = store.readRun(runs[0]!.runId)!;
      expect(latest.outcome).toBe("passed");
      expect(latest.steps.map((step) => step.instruction)).toEqual(previewOrder);

      // The older run kept its own failure.
      const earlier = store.readRun(runs[1]!.runId)!;
      expect(earlier.outcome).toBe("failed");
      expect(earlier.stale).toBe(true);
    });
  });
}
