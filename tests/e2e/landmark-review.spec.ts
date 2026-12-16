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

test.beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "atomy-landmarks-"));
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
  test.describe(`${target.name} reviewing landmarks (ST-9.3)`, () => {
    async function capturedOnDashboard(page: Page): Promise<void> {
      await page.goto(editor.url);
      await openLibrary(page);
      await page.getByLabel("Case ID").fill("SHOT-001");
      await page.getByLabel("Title").fill("Dashboard evidence");
      await page.getByRole("button", { name: "Create case" }).click();
      await page.getByRole("button", { name: "Open SHOT-001" }).click();

      await page.getByLabel("Username / Email").fill(PRACTICE_ACCOUNT.email);
      await page.getByLabel("Password", { exact: true }).fill(PRACTICE_ACCOUNT.password);
      await page.getByRole("button", { name: "Use these credentials" }).click();
      await page.getByLabel("Target URL").fill(`${target.url}/login`);
      await page.getByRole("button", { name: "Open target" }).click();
      await expect(page.getByText("Target open", { exact: true })).toBeVisible();

      const targetPage = editor.controller.page!;
      await targetPage.getByLabel("Email", { exact: true }).fill(PRACTICE_ACCOUNT.email);
      await targetPage.getByLabel("Password", { exact: true }).fill(PRACTICE_ACCOUNT.password);
      await targetPage.getByRole("button", { name: "Sign in" }).click();
      await targetPage.getByRole("heading", { name: "Recent activity" }).waitFor();

      await page.getByRole("button", { name: "Screenshot", exact: true }).click();
      await expect(page.locator("#landmark-review")).toBeVisible();
    }

    test("lists unique landmarks with a preview and lets QA require or remove them", async ({
      page,
    }) => {
      await capturedOnDashboard(page);

      // The preview is served to the authenticated editor only.
      const preview = page.locator("#checkpoint-preview");
      await expect(preview).toBeVisible();
      const source = await preview.getAttribute("src");
      expect(source).toContain("/preview/");
      const unauthorized = await page.request.get(
        new URL(source!.split("?")[0]!, editor.url).toString(),
      );
      expect(unauthorized.status()).toBe(401);

      const rows = page.getByRole("table", { name: "Detected landmarks" }).getByRole("row");
      const count = (await rows.count()) - 1;
      expect(count).toBeGreaterThan(2);
      expect(count).toBeLessThanOrEqual(20);

      // Every candidate is named once.
      const names = await rows.evaluateAll((all) =>
        all.slice(1).map((row) => row.querySelectorAll("td")[0]?.textContent ?? ""),
      );
      expect(new Set(names).size).toBe(names.length);

      await page.getByRole("checkbox", { name: "Require Recent activity" }).check();
      await page.getByRole("checkbox", { name: "Remove Overview" }).check();
      await expect(page.getByRole("checkbox", { name: "Require Recent activity" })).toBeChecked();
      await expect(page.getByRole("checkbox", { name: "Remove Overview" })).toBeChecked();
    });

    test("saved requirements survive a save, a restart and reopening", async ({ page }) => {
      await capturedOnDashboard(page);
      await page.getByRole("checkbox", { name: "Require Recent activity" }).check();
      await page.getByRole("checkbox", { name: "Remove Overview" }).check();

      await page.getByRole("button", { name: "Save", exact: true }).click();
      await expect(page.getByText("Unsaved changes")).toHaveCount(0);

      await editor.stop();
      editor = await startEditor({ store });
      await page.goto(editor.url);
      await openLibrary(page);
      await page.getByRole("button", { name: "Open SHOT-001" }).click();

      const steps = page.getByRole("listbox", { name: "Case steps" }).getByRole("option");
      await steps.filter({ hasText: "Capture" }).click();

      await expect(page.getByRole("checkbox", { name: "Require Recent activity" })).toBeChecked();
      await expect(page.getByRole("checkbox", { name: "Remove Overview" })).toBeChecked();
    });

    test("a recapture keeps the checkpoint id and the analyst's choices", async ({ page }) => {
      await capturedOnDashboard(page);
      await page.getByRole("checkbox", { name: "Require Recent activity" }).check();

      const caseUuid = (() => {
        const rows = store.listCases(editor.workspaceId);
        return rows[0]?.uuid ?? "";
      })();
      expect(caseUuid).not.toBe("");

      await page.getByRole("button", { name: "Save", exact: true }).click();
      const before = JSON.parse(JSON.stringify(store.readActive(caseUuid))) as {
        sections: { steps: { checkpoint?: { id: string } }[] }[];
      };
      const originalId = before.sections
        .flatMap((section) => section.steps)
        .find((step) => step.checkpoint !== undefined)?.checkpoint?.id;
      expect(originalId).toBeDefined();

      await page.getByRole("button", { name: "Recapture" }).click();
      await expect(page.locator("#landmark-count")).toBeVisible();
      await expect(page.getByRole("checkbox", { name: "Require Recent activity" })).toBeChecked();

      await page.getByRole("button", { name: "Save", exact: true }).click();
      const after = JSON.parse(JSON.stringify(store.readActive(caseUuid))) as {
        sections: { steps: { checkpoint?: { id: string } }[] }[];
      };
      const sameId = after.sections
        .flatMap((section) => section.steps)
        .find((step) => step.checkpoint !== undefined)?.checkpoint?.id;
      expect(sameId).toBe(originalId);
    });

    test("a failed recapture leaves the previous preview and metadata intact", async ({ page }) => {
      await capturedOnDashboard(page);
      await page.getByRole("checkbox", { name: "Require Recent activity" }).check();
      const countBefore = await page.locator("#landmark-count").textContent();

      // Close the target so the recapture cannot run.
      await page.getByRole("button", { name: "Close target" }).click();
      await expect(page.getByText("No target open", { exact: true })).toBeVisible();

      await page.getByRole("button", { name: "Recapture" }).click();
      await expect(page.getByRole("alert").first()).toContainText("No target is open");

      // The earlier capture survives untouched.
      await expect(page.locator("#landmark-count")).toHaveText(countBefore ?? "");
      await expect(page.getByRole("checkbox", { name: "Require Recent activity" })).toBeChecked();
      await expect(page.locator("#checkpoint-preview")).toBeVisible();
    });
  });
}
