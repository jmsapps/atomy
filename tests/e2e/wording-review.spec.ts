import { expect, test, type Page } from "@playwright/test";
import { WorkspaceStore } from "@atomy/backend";
import type { CaseDefinition } from "@atomy/core";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startEditor, type RunningEditor } from "../support/editor.js";

let editor: RunningEditor;
let root: string;
let store: WorkspaceStore;

function steps(page: Page) {
  return page.getByRole("listbox", { name: "Case steps" }).getByRole("option");
}

function importedCase(uuid: string): CaseDefinition {
  return {
    schemaVersion: 1,
    kind: "case",
    uuid,
    id: "LOGIN-001",
    name: "Successful login",
    revisionId: "00000000-0000-4000-8000-000000000001",
    preconditions: ["An active test account is available."],
    sections: [
      {
        id: "imported",
        name: "Imported steps",
        steps: [
          {
            id: "fill-email",
            kind: "action",
            enabled: true,
            action: "fill",
            target: { label: "Email" },
            value: "qa@example.test",
          },
          {
            id: "heading",
            kind: "assert",
            enabled: true,
            target: { role: "heading", name: "Dashboard" },
            property: "visibility",
            operator: "visible",
          },
          { id: "shot", kind: "screenshot", enabled: true, caption: "the dashboard", after: "heading" },
        ],
      },
    ],
  };
}

async function openCase(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Library", exact: true }).click();
  await page.getByRole("button", { name: "Open LOGIN-001" }).click();
  await expect(steps(page)).toHaveCount(3);
}

test.beforeEach(async ({ page }) => {
  root = mkdtempSync(join(tmpdir(), "atomy-wording-"));
  store = new WorkspaceStore(join(root, "workspace.sqlite"));
  editor = await startEditor({ store });
  const workspace = store.listWorkspaces()[0]!;
  const uuid = store.createCase(workspace.id, "LOGIN-001", "Successful login");
  store.saveSnapshot(uuid, importedCase(uuid), { expectedActiveRevisionId: null });
  await page.goto(editor.url);
});

test.afterEach(async () => {
  await editor?.stop();
  store.close();
  rmSync(root, { recursive: true, force: true });
});

test.describe("reviewed instruction wording (ST-10.5)", () => {
  test("warns when a bound field changes under an override, and resets in one click", async ({
    page,
  }) => {
    await openCase(page);
    await steps(page).first().click();

    // Write an override; it is not stale yet.
    const instruction = page.getByRole("textbox", { name: "Instruction", exact: true });
    await instruction.fill("Enter the practice account");
    await expect(page.locator("#stale-override")).toHaveCount(0);
    await expect(steps(page).first()).toContainText("Enter the practice account");

    // Change the bound value underneath it.
    await page.getByLabel("Value", { exact: true }).fill("someone.else@example.test");
    await expect(page.locator("#stale-override")).toBeVisible();
    // The override still stands until it is reviewed.
    await expect(steps(page).first()).toContainText("Enter the practice account");

    await page.getByRole("button", { name: "Reset wording" }).click();
    await expect(page.locator("#stale-override")).toHaveCount(0);
    await expect(instruction).toHaveValue("");
    await expect(steps(page).first()).toContainText("someone.else@example.test");
  });

  test("regenerates the preview immediately as properties change", async ({ page }) => {
    await openCase(page);
    await steps(page).first().click();
    await page.getByRole("tab", { name: "Instructions" }).click();
    await expect(page.getByRole("tabpanel")).toContainText("qa@example.test");

    await steps(page).first().click();
    await page.getByLabel("Value", { exact: true }).fill("changed@example.test");
    await page.getByRole("tab", { name: "Instructions" }).click();
    await expect(page.getByRole("tabpanel")).toContainText("changed@example.test");
  });

  test("the preview carries preconditions, evidence links and disabled state", async ({ page }) => {
    await openCase(page);
    await page.getByRole("tab", { name: "Instructions" }).click();

    await expect(page.getByRole("list", { name: "Preconditions" })).toContainText(
      "An active test account is available.",
    );

    // The checkpoint's evidence is shown against the check it follows.
    const rows = page.getByRole("tabpanel").getByRole("row");
    const checkRow = rows.filter({ hasText: "Check that the heading" });
    await expect(checkRow).toContainText("the dashboard");

    // A disabled step is marked rather than dropped.
    await steps(page).first().click();
    await page.getByRole("button", { name: "Disable step" }).click();
    await page.getByRole("tab", { name: "Instructions" }).click();
    await expect(page.getByRole("tabpanel").getByRole("row").nth(1)).toContainText("(disabled)");
  });

  test("a reviewed override survives saving, reopening and a restart", async ({ page }) => {
    await openCase(page);
    await steps(page).first().click();
    await page
      .getByRole("textbox", { name: "Instruction", exact: true })
      .fill("Enter the practice account");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByText("Unsaved changes")).toHaveCount(0);

    await editor.stop();
    editor = await startEditor({ store });
    await page.goto(editor.url);
    await openCase(page);

    await expect(steps(page).first()).toContainText("Enter the practice account");
    await steps(page).first().click();
    await expect(page.getByRole("textbox", { name: "Instruction", exact: true })).toHaveValue(
      "Enter the practice account",
    );
  });

  test("the imported source snapshot is independent of the reviewed wording", async ({ page }) => {
    await openCase(page);
    const uuid = store.listCases(editor.workspaceId)[0]!.uuid;
    store.setSourceSnapshot(
      uuid,
      JSON.stringify({ sheet: "Login", sheetIndex: 1, row: 2, values: ["LOGIN-001"] }),
    );

    await steps(page).first().click();
    await page
      .getByRole("textbox", { name: "Instruction", exact: true })
      .fill("Completely different wording");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByText("Unsaved changes")).toHaveCount(0);

    // The override changed the case, not where it came from.
    const snapshot = JSON.parse(store.findByTcid(editor.workspaceId, "LOGIN-001")!.sourceSnapshot!);
    expect(snapshot.sheet).toBe("Login");
    expect(snapshot.row).toBe(2);
  });
});
