import { expect, test, type Page } from "@playwright/test";
import { WorkspaceStore } from "@atomy/backend";
import ExcelJS from "exceljs";
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startEditor, type RunningEditor, stopRecording } from "../support/editor.js";
import {
  editCase,
  expandStep,
  goBack,
  insertStep,
  openExchange,
  openProject,
  runCase,
  saveCase,
  startPreparedRecording,
  stepAction,
  stepRows,
} from "../support/manager.js";
import { PRACTICE_ACCOUNT, VITE_URL } from "../support/practice.js";
import { PRACTICE_SHEETS, seedPracticeCases, writeWorkbook } from "../support/workbooks.js";

const TARGETS = [
  { name: "Vite React", url: VITE_URL },
] as const;

let editor: RunningEditor;
let root: string;
let store: WorkspaceStore;

function filesUnder(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? filesUnder(join(directory, entry.name))
      : [join(directory, entry.name)],
  );
}

test.beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "atomy-report-e2e-"));
  store = new WorkspaceStore(join(root, "workspace.sqlite"));
  editor = await startEditor({ store, reportsRoot: join(root, "reports") });
  editor.recorder.setArtifactsRoot(join(root, "previews"));
});

test.afterEach(async () => {
  await editor?.stop();
  store.close();
  rmSync(root, { recursive: true, force: true });
});

async function automateLoginCase(page: Page, targetUrl: string): Promise<void> {
  await seedPracticeCases(store, editor.workspaceId, await writeWorkbook(join(root, "book.xlsx"), PRACTICE_SHEETS));
  editor.recorder.setCredentials({ username: PRACTICE_ACCOUNT.email, password: PRACTICE_ACCOUNT.password });
  await editor.controller.openTarget(`${targetUrl}/login`);

  await openProject(page, editor);
  await editCase(page, "LOGIN-001");
  await stepRows(page).first().click();
  await stepAction(page, "Record over");
  await startPreparedRecording(page, editor);

  const targetPage = editor.controller.page!;
  await editor.recorder.fillConfirmed(targetPage, [
    { selector: "#email", credential: "qa.username" },
    { selector: "#password", credential: "qa.password" },
  ]);
  await targetPage.getByRole("button", { name: "Sign in" }).click();
  await targetPage.getByRole("heading", { name: "Dashboard" }).waitFor();
  await editor.panel.press("Stop");
  await page.locator("#accept-replacement").click();

  await stepRows(page).last().click();
  await insertStep(page, "Add after");
  await page.getByRole("button", { name: "Add check" }).click();
  await page.getByLabel("Element", { exact: true }).fill("Dashboard");
  await page.getByRole("button", { name: "Save Step" }).click();
  await saveCase(page);
}

async function recordAfterLastStep(page: Page): Promise<void> {
  await stepRows(page).last().click();
  await insertStep(page, "Record after");
  await startPreparedRecording(page, editor);
}

async function openFraming(page: Page): Promise<void> {
  await stepRows(page).filter({ hasText: "Capture" }).click();
  await page.locator("#landmark-review summary").click();
  await expect(page.locator("#checkpoint-preview")).toBeVisible();
}

async function runLogin(page: Page): Promise<void> {
  await goBack(page);
  await runCase(page, "LOGIN-001");
  await expect(page.locator("#run-outcome")).toContainText(/Passed|Failed|Incomplete/, { timeout: 90_000 });
}

async function exportCases(page: Page, tcids: readonly string[]): Promise<string> {
  await openExchange(page, editor);
  await expect(page.getByRole("heading", { name: "Reports" })).toBeVisible();
  for (const tcid of tcids) await page.getByRole("checkbox", { name: `Include ${tcid}` }).check();
  await page.getByRole("button", { name: "Export the report folder" }).click();
  await expect(page.locator("#export-result")).toBeVisible({ timeout: 60_000 });
  return (await page.locator("#export-folder").textContent())!.trim();
}

for (const target of TARGETS) {
  test.describe(`${target.name} import, run and export (ST-11.4, AT-19)`, () => {
    test("exports a mixed selection that still works after it is moved (AT-18)", async ({ page }) => {
      await automateLoginCase(page, target.url);
      await recordAfterLastStep(page);
      await editor.controller.page!.getByRole("heading", { name: "Dashboard" }).waitFor();
      await editor.panel.press("Take Screenshot");
      await stopRecording(editor, page, "Capture the dashboard.");
      await openFraming(page);
      await saveCase(page);
      await runLogin(page);

      const folder = await exportCases(page, ["0007", "0008", "LOGIN-001"]);
      expect(existsSync(folder)).toBe(true);

      // --- move it somewhere else, then read it with nothing running ------------
      const moved = join(root, "moved");
      cpSync(folder, moved, { recursive: true });
      rmSync(folder, { recursive: true, force: true });

      const workbook = new ExcelJS.Workbook();
      await workbook.xlsx.readFile(join(moved, "Test-Results.xlsx"));
      const sheets = workbook.worksheets.map((sheet) => sheet.name);
      expect(sheets).toEqual(["E2E", "Login"]);

      const e2e = workbook.getWorksheet("E2E")!;
      expect(e2e.getRow(1).getCell(1).text).toBe("TCID");
      expect(e2e.getRow(1).getCell(8).text).toBe("Actual Result");
      // 0007 keeps its leading zero and reports that it never ran.
      expect(e2e.getRow(2).getCell(1).text).toBe("0007");
      expect(e2e.getRow(2).getCell(8).text).toContain("Not executed");

      const login = workbook.getWorksheet("Login")!;
      expect(login.getRow(2).getCell(1).text).toBe("LOGIN-001");
      expect(login.getRow(2).getCell(8).text).toMatch(/Passed|Failed|Incomplete/);
      expect(login.getRow(2).getCell(9).text).toContain("kind: case");

      // Every case has its documents, and every link inside resolves.
      for (const relative of ["e2e/0007", "e2e/0008", "login/login-001"]) {
        expect(existsSync(join(moved, relative, "Instructions.md"))).toBe(true);
        const results = join(moved, relative, "Results.md");
        expect(existsSync(results)).toBe(true);
        const text = readFileSync(results, "utf8");
        for (const [, link] of text.matchAll(/\]\(([^)]+)\)/g)) {
          expect(link!.startsWith("/")).toBe(false);
          expect(/^[a-z]+:\/\//.test(link!)).toBe(false);
          expect(existsSync(join(moved, relative, link!))).toBe(true);
        }
      }

      // AT-18: neither session value appears anywhere in the folder.
      for (const path of filesUnder(moved)) {
        const bytes = readFileSync(path);
        expect(bytes.includes(Buffer.from(PRACTICE_ACCOUNT.password))).toBe(false);
        expect(bytes.includes(Buffer.from(PRACTICE_ACCOUNT.email))).toBe(false);
      }
    });

    test("the framing warning a reviewer sees is the one the report carries (AT-23)", async ({
      page,
    }) => {
      await automateLoginCase(page, target.url);
      const targetPage = editor.controller.page!;

      // Record the rest of the journey: the case narrows the list before it captures.
      await recordAfterLastStep(page);
      await targetPage.getByRole("button", { name: "Customers" }).click();
      await targetPage.getByRole("button", { name: "View Ada Fairweather" }).waitFor();
      await targetPage.getByLabel("Search customers").fill("Ada");
      // The value commits when focus leaves the control.
      await targetPage.getByLabel("Search customers").press("Tab");
      await expect(targetPage.getByRole("button", { name: "View Bruno Castellan" })).toHaveCount(0);
      await editor.panel.press("Take Screenshot");
      await stopRecording(editor, page, "Find a customer.");

      await targetPage.getByLabel("Search customers").fill("");
      await targetPage.getByRole("button", { name: "View Esme Lindqvist" }).waitFor();
      await expandStep(page, 3);
      await openFraming(page);
      await page.getByRole("button", { name: "Take it again" }).click();
      await expect(page.getByRole("checkbox", { name: "Remove View Dmitri Vasquez" })).toBeVisible();

      // Keep four rows that the saved frame can be judged by. Only Ada survives the
      // search the case performs, so the run sees one of four.
      const rows = page.locator("#landmark-review table tbody tr");
      const detected = await rows.evaluateAll((nodes) =>
        nodes.map((node) => node.querySelector("td")!.textContent!.trim()),
      );
      const keep: number[] = [];
      const kept: string[] = [];
      for (const [index, label] of detected.entries()) {
        if (kept.length === 4) break;
        if (!label.startsWith("View ") || label.endsWith("(fixed)")) continue;
        keep.push(index);
        kept.push(label);
      }
      expect(kept, `four customer rows among ${detected.join(", ")}`).toEqual([
        "View Ada Fairweather",
        "View Bruno Castellan",
        "View Cleo Nakamura",
        "View Dmitri Vasquez",
      ]);
      for (const index of detected.keys()) {
        if (!keep.includes(index)) {
          await rows.nth(index).getByRole("checkbox", { name: /^Remove / }).check();
        }
      }
      const gone = kept.slice(1);

      await saveCase(page);
      await runLogin(page);

      // SHOT-04: the editor says how much of the saved framing survived.
      const results = page.getByRole("table", { name: "Run results" });
      await expect(results).toContainText("Framing changed: 1 of 4");
      const warning = (await results
        .locator("tr", { hasText: "Framing changed" })
        .first()
        .textContent())!;
      const shown = /Framing changed: [^|]*?\)/.exec(warning)![0];
      for (const name of gone) expect(shown).toContain(name);

      const moved = join(root, "framing-report");
      const folder = await exportCases(page, ["LOGIN-001"]);
      cpSync(folder, moved, { recursive: true });
      rmSync(folder, { recursive: true, force: true });

      // AT-23: the reader offline sees the same warning, word for word.
      const document_ = readFileSync(join(moved, "login/login-001", "Results.md"), "utf8");
      expect(document_).toContain(shown);

      const workbook = new ExcelJS.Workbook();
      await workbook.xlsx.readFile(join(moved, "Test-Results.xlsx"));
      expect(workbook.getWorksheet("Login")!.getRow(2).getCell(8).text).toContain(shown);

      // The image is still written: a changed frame is a warning, never a failure.
      expect(filesUnder(join(moved, "login/login-001")).some((p) => p.endsWith(".png"))).toBe(true);
    });
  });
}
