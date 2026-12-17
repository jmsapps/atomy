import { expect, test, type Page } from "@playwright/test";
import { WorkspaceStore } from "@atomy/backend";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startEditor, type RunningEditor } from "../support/editor.js";
import { PRACTICE_SHEETS, writeWorkbook, type SheetSpec } from "../support/workbooks.js";

let editor: RunningEditor;
let root: string;
let store: WorkspaceStore;

async function openLibrary(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Library", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Library" })).toBeVisible();
}

async function upload(page: Page, sheets: readonly SheetSpec[], name: string): Promise<void> {
  const file = await writeWorkbook(join(root, name), sheets);
  await page.getByLabel("Workbook (.xlsx)").setInputFiles(file);
}

test.beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "atomy-import-e2e-"));
  store = new WorkspaceStore(join(root, "workspace.sqlite"));
  editor = await startEditor({ store });
});

test.afterEach(async () => {
  await editor?.stop();
  store.close();
  rmSync(root, { recursive: true, force: true });
});

test.describe("workbook intake through the editor (ST-10.3, AT-01)", () => {
  test("previews both tabs, then commits only the new cases", async ({ page }) => {
    await page.goto(editor.url);
    await openLibrary(page);
    await upload(page, PRACTICE_SHEETS, "book.xlsx");

    await expect(page.locator("#import-counts")).toContainText("3 new, 0 unchanged, 0 conflicts");
    const sheetRows = page.getByRole("table", { name: "Worksheets" }).getByRole("row");
    await expect(sheetRows).toHaveCount(3);
    await expect(sheetRows.nth(1)).toContainText("E2E");
    await expect(sheetRows.nth(2)).toContainText("Login");

    // Nothing is written until it is confirmed.
    expect(store.listCases(editor.workspaceId)).toEqual([]);

    await page.getByRole("button", { name: "Import the new cases" }).click();
    await expect(page.locator("#import-preview")).toHaveCount(0);
    await expect(page.getByRole("cell", { name: "LOGIN-001", exact: true })).toBeVisible();
    expect(store.listCases(editor.workspaceId).map((row) => row.tcid)).toEqual([
      "0007",
      "0008",
      "LOGIN-001",
    ]);
  });

  test("cancelling the preview writes nothing", async ({ page }) => {
    await page.goto(editor.url);
    await openLibrary(page);
    await upload(page, PRACTICE_SHEETS, "book.xlsx");
    await expect(page.locator("#import-preview")).toBeVisible();

    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(page.locator("#import-preview")).toHaveCount(0);
    expect(store.listCases(editor.workspaceId)).toEqual([]);
  });

  test("shows cell diagnostics and refuses to import an invalid workbook", async ({ page }) => {
    const broken: SheetSpec[] = [
      {
        name: "Login",
        rows: [["LOGIN-001", "DRS-1", "Successful login", "", "", "Sign in.", "", ""]],
      },
    ];
    await page.goto(editor.url);
    await openLibrary(page);
    await upload(page, broken, "broken.xlsx");

    const problems = page.getByRole("table", { name: "Workbook problems" });
    await expect(problems).toBeVisible();
    await expect(problems).toContainText("Expected is required");
    await expect(problems.getByRole("row").nth(1)).toContainText("Login");
    await expect(page.getByRole("button", { name: "Import the new cases" })).toBeDisabled();
    expect(store.listCases(editor.workspaceId)).toEqual([]);
  });

  test("a reimport that changes only Actual Result adds no revision (AT-01)", async ({ page }) => {
    await page.goto(editor.url);
    await openLibrary(page);
    await upload(page, PRACTICE_SHEETS, "first.xlsx");
    await page.getByRole("button", { name: "Import the new cases" }).click();
    await expect(page.getByRole("cell", { name: "LOGIN-001", exact: true })).toBeVisible();

    const login = store.findByTcid(editor.workspaceId, "LOGIN-001")!;
    const before = store.history(login.uuid);
    expect(before).toHaveLength(1);

    // A local automation edit on top of the imported case.
    await page.getByRole("button", { name: "Open LOGIN-001" }).click();
    await page.getByRole("button", { name: "Add action" }).click();
    await page.getByLabel("Target element").fill("Sign in");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByText("Unsaved changes")).toHaveCount(0);
    const afterAutomation = store.history(login.uuid);
    expect(afterAutomation).toHaveLength(2);

    // Reimport with only Actual Result changed.
    const withResults = PRACTICE_SHEETS.map((sheet) => ({
      ...sheet,
      rows: sheet.rows.map((row) => [...row.slice(0, 7), "Passed on this build"]),
    }));
    await openLibrary(page);
    await upload(page, withResults, "second.xlsx");

    await expect(page.locator("#import-counts")).toContainText("0 new, 3 unchanged, 0 conflicts");
    await expect(page.getByRole("button", { name: "Import the new cases" })).toBeDisabled();

    // Zero new revisions, and both the imported prose and the automation survive.
    expect(store.history(login.uuid)).toEqual(afterAutomation);
    const steps = store.readActive(login.uuid)!.sections.flatMap((section) => section.steps);
    expect(steps.filter((step) => step.kind === "manual")).toHaveLength(1);
    expect(steps.filter((step) => step.kind === "action")).toHaveLength(1);
  });

  test("changed business wording appears as a conflict and changes nothing", async ({ page }) => {
    await page.goto(editor.url);
    await openLibrary(page);
    await upload(page, PRACTICE_SHEETS, "first.xlsx");
    await page.getByRole("button", { name: "Import the new cases" }).click();
    await expect(page.getByRole("cell", { name: "LOGIN-001", exact: true })).toBeVisible();

    const login = store.findByTcid(editor.workspaceId, "LOGIN-001")!;
    const before = store.history(login.uuid);

    const edited = PRACTICE_SHEETS.map((sheet) => ({
      ...sheet,
      rows: sheet.rows.map((row) => [...row.slice(0, 6), `${row[6]} Amended.`, ""]),
    }));
    await upload(page, edited, "second.xlsx");

    await expect(page.locator("#import-counts")).toContainText("0 new, 0 unchanged, 3 conflicts");
    const rows = page.getByRole("table", { name: "Rows to import" });
    await expect(rows).toContainText("has changed in the workbook");
    await expect(page.getByRole("button", { name: "Import the new cases" })).toBeDisabled();
    expect(store.history(login.uuid)).toEqual(before);
  });

  test("rejects a file that is not a workbook", async ({ page }) => {
    await page.goto(editor.url);
    await openLibrary(page);

    await page.getByLabel("Workbook (.xlsx)").setInputFiles({
      name: "notes.xlsx",
      mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      buffer: Buffer.from("this is not a workbook"),
    });

    await expect(page.locator("#import-error")).toBeVisible();
    await expect(page.locator("#import-preview")).toHaveCount(0);
    expect(store.listCases(editor.workspaceId)).toEqual([]);
  });
});
