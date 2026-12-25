import { expect, test, type Page } from "@playwright/test";
import { WorkspaceStore } from "@atomy/backend";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { publishCase, saveStep, startEditor, type RunningEditor } from "../support/editor.js";
import { editCase, openProject, saveCase, stepRows } from "../support/manager.js";
import { VITE_URL, signIn } from "../support/practice.js";

const TARGETS = [
  { name: "Vite React", url: VITE_URL },
] as const;

let editor: RunningEditor;
let root: string;
let store: WorkspaceStore;

async function openFraming(page: Page): Promise<void> {
  await openProject(page, editor);
  await editCase(page, "SHOT-001");
  await stepRows(page).filter({ hasText: "Capture" }).click();
  await page.locator("#landmark-review summary").click();
  await expect(page.getByRole("table", { name: "Detected landmarks" })).toBeVisible();
}

function savedCheckpointId(): string | undefined {
  const [row] = store.listCases(editor.workspaceId);
  return store
    .readActive(row!.uuid)!
    .sections.flatMap((section) => section.steps)
    .find((step) => step.checkpoint !== undefined)?.checkpoint?.id;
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
      await editor.controller.openTarget(`${target.url}/login`);
      const targetPage = editor.controller.page!;
      await signIn(targetPage, target.url);
      await targetPage.getByRole("heading", { name: "Recent activity" }).waitFor();

      await editor.panel.press("Record");
      await editor.panel.press("Take Screenshot");
      await saveStep(editor, { instruction: "Show the dashboard." });
      await editor.panel.press("Stop");
      await publishCase(editor, "Dashboard evidence", "SHOT-001");
      await openFraming(page);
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

      await saveCase(page);

      await editor.stop();
      editor = await startEditor({ store });
      await openFraming(page);

      await expect(page.getByRole("checkbox", { name: "Require Recent activity" })).toBeChecked();
      await expect(page.getByRole("checkbox", { name: "Remove Overview" })).toBeChecked();
    });

    test("a recapture keeps the checkpoint id and the analyst's choices", async ({ page }) => {
      await capturedOnDashboard(page);
      await page.getByRole("checkbox", { name: "Require Recent activity" }).check();

      await saveCase(page);
      const originalId = savedCheckpointId();
      expect(originalId).toBeDefined();

      const preview = page.locator("#checkpoint-preview");
      const served = async () => (await page.request.get(new URL((await preview.getAttribute("src"))!, editor.url).toString())).body();
      const shownBefore = await preview.screenshot();
      const servedBefore = await served();
      const targetPage = editor.controller.page!;
      await targetPage.getByRole("button", { name: "Account menu" }).click();
      await targetPage.getByRole("menu").waitFor();
      await page.getByRole("button", { name: "Take it again" }).click();
      await expect(page.locator("#unsaved-state")).toBeVisible();
      await expect(page.getByRole("checkbox", { name: "Require Recent activity" })).toBeChecked();
      expect((await served()).equals(servedBefore)).toBe(false);
      await expect.poll(async () => (await preview.screenshot()).equals(shownBefore)).toBe(false);

      await saveCase(page);
      expect(savedCheckpointId()).toBe(originalId);
    });

    test("a failed recapture leaves the previous preview and metadata intact", async ({ page }) => {
      await capturedOnDashboard(page);
      await page.getByRole("checkbox", { name: "Require Recent activity" }).check();
      const countBefore = await page.locator("#landmark-count").textContent();

      editor.recorder.setArtifactsRoot("/dev/null/not-a-directory");
      const retake = page.getByRole("button", { name: "Take it again" });
      await retake.click();
      await expect(page.locator("#editor-error")).toBeVisible();

      await editor.controller.page!.close();
      await expect(retake).toBeDisabled();
      await expect(retake).toHaveAttribute("title", "Open the browser at this page first.");

      // The earlier capture survives untouched.
      await expect(page.locator("#landmark-count")).toHaveText(countBefore ?? "");
      await expect(page.getByRole("checkbox", { name: "Require Recent activity" })).toBeChecked();
      await expect(page.locator("#checkpoint-preview")).toBeVisible();
    });
  });
}
