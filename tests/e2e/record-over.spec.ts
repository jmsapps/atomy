import { expect, test, type Page } from "@playwright/test";
import { freezePlan, type CaseDefinition } from "@atomy/core";
import { runCase, WorkspaceStore } from "@atomy/backend";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startEditor, type RunningEditor } from "../support/editor.js";
import { PRACTICE_ACCOUNT, VITE_URL } from "../support/practice.js";

const TARGETS = [
  { name: "Vite React", url: VITE_URL },
] as const;

let editor: RunningEditor;
let root: string;
let store: WorkspaceStore;

function steps(page: Page) {
  return page.getByRole("listbox", { name: "Case steps" }).getByRole("option");
}

/** A case as it looks straight after a workbook import. */
function importedCase(uuid: string): CaseDefinition {
  return {
    schemaVersion: 1,
    kind: "case",
    uuid,
    id: "LOGIN-001",
    name: "Successful login",
    revisionId: "00000000-0000-4000-8000-000000000001",
    sections: [
      {
        id: "imported",
        name: "Imported steps",
        steps: [
          {
            id: "manual-1",
            kind: "manual",
            enabled: true,
            description: "1. Open the sign-in page.\n2. Enter the test account.\n3. Select Sign in.",
            expected: "The dashboard is shown.",
          },
          {
            id: "heading",
            kind: "assert",
            enabled: true,
            target: { role: "heading", name: "Dashboard" },
            property: "visibility",
            operator: "visible",
          },
        ],
      },
    ],
  };
}

test.beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "atomy-recordover-"));
  store = new WorkspaceStore(join(root, "workspace.sqlite"));
  editor = await startEditor({ store });
});

test.afterEach(async () => {
  await editor?.stop();
  store.close();
  rmSync(root, { recursive: true, force: true });
});

for (const target of TARGETS) {
  test.describe(`${target.name} replacing imported prose (ST-10.4, AT-02)`, () => {
    async function openImported(page: Page): Promise<Page> {
      const workspace = store.listWorkspaces()[0]!;
      const uuid = store.createCase(workspace.id, "LOGIN-001", "Successful login");
      store.saveSnapshot(uuid, importedCase(uuid), { expectedActiveRevisionId: null });

      await page.goto(editor.url);
      await page.getByLabel("Username / Email").fill(PRACTICE_ACCOUNT.email);
      await page.getByLabel("Password", { exact: true }).fill(PRACTICE_ACCOUNT.password);
      await page.getByRole("button", { name: "Use these credentials" }).click();
      await page.getByLabel("Target URL").fill(`${target.url}/login`);
      await page.getByRole("button", { name: "Open browser" }).click();
      await expect(page.getByText("Target open", { exact: true })).toBeVisible();

      await page.getByRole("button", { name: "Library", exact: true }).click();
      await page.getByRole("button", { name: "Open LOGIN-001" }).click();
      await expect(steps(page)).toHaveCount(2);
      return editor.controller.page!;
    }

    async function recordOverTheManualStep(page: Page, targetPage: Page): Promise<void> {
      await steps(page).first().click();
      await page.getByRole("button", { name: "Record over this step" }).click();
      await expect(page.getByText("Recording", { exact: true })).toBeVisible();

      await page.getByRole("button", { name: "Find form fields" }).click();
      await page.getByRole("checkbox", { name: "Confirm Email" }).check();
      await page.getByRole("checkbox", { name: "Confirm Password" }).check();
      await page.getByRole("button", { name: "Fill selected fields" }).click();
      await expect(targetPage.getByLabel("Email", { exact: true })).toHaveValue(
        PRACTICE_ACCOUNT.email,
      );
      await targetPage.getByRole("button", { name: "Sign in" }).click();
      await targetPage.getByRole("heading", { name: "Dashboard" }).waitFor();

      await page.getByRole("button", { name: "Finish" }).click();
      await expect(page.getByRole("heading", { name: "Replace manual-1" })).toBeVisible();
      await expect(page.getByRole("button", { name: "Insert recorded steps" })).toHaveCount(0);
    }

    test("shows the original prose beside the proposed actions", async ({ page }) => {
      const targetPage = await openImported(page);
      await recordOverTheManualStep(page, targetPage);

      await expect(page.locator("#replace-original")).toContainText("1. Open the sign-in page.");
      const proposed = page.getByRole("list", { name: "Proposed steps" });
      await expect(proposed.getByRole("listitem").first()).toContainText("goto");
      await expect(proposed).toContainText("click");
    });

    test("cancelling leaves the imported case exactly as it was (AT-02)", async ({ page }) => {
      const targetPage = await openImported(page);
      await recordOverTheManualStep(page, targetPage);

      await page.getByRole("button", { name: "Cancel", exact: true }).click();
      await expect(page.getByRole("heading", { name: "Replace manual-1" })).toHaveCount(0);

      await expect(steps(page)).toHaveCount(2);
      await expect(steps(page).first()).toContainText("1. Open the sign-in page.");
      await expect(page.getByText("Unsaved changes")).toHaveCount(0);
    });

    test("accepting replaces the range and leaves other identities alone", async ({ page }) => {
      const targetPage = await openImported(page);
      await steps(page).nth(1).click();
      const checkId = await page.locator("#selected-step-id").textContent();

      await recordOverTheManualStep(page, targetPage);
      await page.getByRole("button", { name: "Accept the replacement" }).click();

      // The prose is gone, the recorded actions are in its place, the check is untouched.
      await expect(steps(page).first()).not.toContainText("1. Open the sign-in page.");
      await expect(steps(page).last()).toContainText("Dashboard");
      await steps(page).last().click();
      expect(await page.locator("#selected-step-id").textContent()).toBe(checkId);

      // Undo brings the imported prose back.
      await page.getByRole("button", { name: "Undo" }).click();
      await expect(steps(page).first()).toContainText("1. Open the sign-in page.");
      await expect(steps(page)).toHaveCount(2);
    });

    test("the original business wording survives in the saved case", async ({ page }) => {
      const targetPage = await openImported(page);
      await recordOverTheManualStep(page, targetPage);
      await page.getByRole("button", { name: "Accept the replacement" }).click();
      await page.getByRole("button", { name: "Save", exact: true }).click();
      await expect(page.getByText("Unsaved changes")).toHaveCount(0);

      const uuid = store.listCases(editor.workspaceId)[0]!.uuid;
      // The first imported revision still holds the original prose, untouched.
      const history = store.history(uuid);
      expect(history.length).toBeGreaterThanOrEqual(2);
      const original = store.readRevision(history[0]!.revisionId)!;
      expect(original.sections[0]!.steps[0]!.description).toContain("1. Open the sign-in page.");
      expect(original.sections[0]!.steps[0]!.expected).toBe("The dashboard is shown.");
    });

    test("a manual-only case cannot pass (AT-02)", async () => {
      const workspace = store.listWorkspaces()[0]!;
      const uuid = store.createCase(workspace.id, "MANUAL-001", "Manual only");
      const definition = importedCase(uuid);
      const manualOnly: CaseDefinition = {
        ...definition,
        id: "MANUAL-001",
        sections: [
          { ...definition.sections[0]!, steps: [definition.sections[0]!.steps[0]!] },
        ],
      };
      store.saveSnapshot(uuid, manualOnly, { expectedActiveRevisionId: null });

      const record = await runCase(freezePlan(manualOnly, { baseUrl: target.url }), {
        headless: true,
      });

      expect(record.outcome).not.toBe("passed");
      expect(record.steps[0]?.status).toBe("manual-gap");
      expect(record.reason).toContain("manual");
    });
  });
}
