import { expect, test, type Page } from "@playwright/test";
import { WorkspaceStore } from "@atomy/backend";
import ExcelJS from "exceljs";
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startEditor, type RunningEditor, stopRecording } from "../support/editor.js";
import {
  editCase,
  expectOutcome,
  goBack,
  insertStep,
  openExchange,
  openProject,
  runCase,
  saveCase,
  seedCase,
  startPreparedRecording,
  stepAction,
  stepRows,
  visibleStep,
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
      await editor.panel.press("Take Screenshot");
      await editor.controller.page!.getByRole("heading", { name: "Overview" }).click();
      await editor.panel.waitForText("Check with screenshot added", "toast");
      await stopRecording(editor, page, "Check the overview.");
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

      expect(filesUnder(join(moved, "login/login-001")).filter((path) => path.endsWith(".png"))).toHaveLength(1);

      // AT-18: neither session value appears anywhere in the folder.
      for (const path of filesUnder(moved)) {
        const bytes = readFileSync(path);
        expect(bytes.includes(Buffer.from(PRACTICE_ACCOUNT.password))).toBe(false);
        expect(bytes.includes(Buffer.from(PRACTICE_ACCOUNT.email))).toBe(false);
      }
    });

    test("the reason a screenshot is missing is the same in Atomy and the report (AT-23)", async ({ page }) => {
      await automateLoginCase(page, target.url);
      const uuid = store.findByTcid(editor.workspaceId, "LOGIN-001")!.uuid;
      const saved = store.readActive(uuid)!;
      store.saveSnapshot(uuid, {
        ...saved,
        sections: saved.sections.map((section, index) =>
          index < saved.sections.length - 1
            ? section
            : {
                ...section,
                steps: [
                  ...section.steps,
                  { id: "echo", kind: "action", enabled: true, action: "goto", value: "/dashboard?splitAccountEcho=yes" },
                  {
                    id: "overview",
                    kind: "assert",
                    enabled: true,
                    property: "visibility",
                    operator: "visible",
                    target: { role: "heading", name: "Overview" },
                    screenshot: { area: "viewport" },
                  },
                ],
              },
        ),
      });
      await openProject(page, editor);
      await runCase(page, "LOGIN-001");
      await expect(page.locator("#run-outcome")).toContainText("Failed", { timeout: 90_000 });

      const reason =
        "The check passed, but the screenshot could not be taken: a saved value shown on this page could not be hidden from the picture.";
      await expect(page.getByRole("table", { name: "Run results" })).toContainText(reason);

      const folder = await exportCases(page, ["LOGIN-001"]);
      expect(readFileSync(join(folder, "login/login-001", "Results.md"), "utf8")).toContain(reason);
      const workbook = new ExcelJS.Workbook();
      await workbook.xlsx.readFile(join(folder, "Test-Results.xlsx"));
      expect(workbook.getWorksheet("Login")!.getRow(2).getCell(8).text).toContain(reason);
      expect(filesUnder(join(folder, "login/login-001")).some((path) => path.endsWith(".png"))).toBe(false);
    });
  });
}

test("opens the exported folder from the run page, and explains when it is gone", async ({ page }) => {
  await editor.stop();
  const opened: string[] = [];
  editor = await startEditor({
    store,
    reportsRoot: join(root, "reports"),
    openFolder: async (folder) => void opened.push(folder),
  });
  seedCase(editor, {
    tcid: "OPEN-1",
    name: "Sign-in page",
    steps: [
      { id: "open", kind: "action", action: "goto", value: `${VITE_URL}/login` },
      visibleStep("heading", "Sign in"),
    ],
  });
  await openProject(page, editor);
  await runCase(page, "OPEN-1");
  await expectOutcome(page, "Passed");
  const openFolder = page.getByRole("button", { name: "Open folder" });
  await expect(openFolder).toHaveCount(0);

  await page.getByRole("button", { name: "Export this run" }).click();
  await openFolder.click();
  const folder = (await page.locator("#export-folder").textContent())!.trim();
  await expect.poll(() => opened).toEqual([folder]);
  await page.setViewportSize({ width: 1280, height: 620 });
  await page.screenshot({ path: test.info().outputPath("open-folder.png") });

  rmSync(folder, { recursive: true });
  await openFolder.click();
  await expect(page.locator("#editor-error")).toContainText("This report folder was moved or deleted.");
  expect(opened).toEqual([folder]);
});
