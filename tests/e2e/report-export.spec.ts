import { expect, test, type Page } from "@playwright/test";
import { WorkspaceStore } from "@atomy/backend";
import ExcelJS from "exceljs";
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startEditor, type RunningEditor, stopRecording } from "../support/editor.js";
import { PRACTICE_ACCOUNT, VITE_URL } from "../support/practice.js";
import { PRACTICE_SHEETS, seedPracticeCases, writeWorkbook } from "../support/workbooks.js";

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

/**
 * Imports the practice workbook, then automates LOGIN-001 over its imported prose,
 * finishing on the signed-in dashboard with a reviewable screenshot checkpoint.
 * The draft is left unsaved so each test can shape the checkpoint first.
 */
async function automateLoginCase(page: Page, targetUrl: string): Promise<void> {
  await page.goto(editor.url);

  await openLibrary(page);
  await seedPracticeCases(store, editor.workspaceId, await writeWorkbook(join(root, "book.xlsx"), PRACTICE_SHEETS));
  await page.reload();
  await openLibrary(page);
  await expect(page.getByRole("cell", { name: "LOGIN-001", exact: true })).toBeVisible();

  // Credentials and the target live on the case, not in the library.
  await page.getByRole("button", { name: "Case", exact: true }).click();
  await page.getByLabel("Username / Email").fill(PRACTICE_ACCOUNT.email);
  await page.getByLabel("Password", { exact: true }).fill(PRACTICE_ACCOUNT.password);
  await page.getByRole("button", { name: "Use these credentials" }).click();
  await page.getByLabel("Target URL").fill(`${targetUrl}/login`);
  await page.getByRole("button", { name: "Open browser" }).click();
  await expect(page.getByText("Target open", { exact: true })).toBeVisible();

  await openLibrary(page);
  await page.getByRole("button", { name: "Open LOGIN-001" }).click();

  const targetPage = editor.controller.page!;
  const steps = page.getByRole("listbox", { name: "Case steps" }).getByRole("option");
  await steps.first().click();
  await page.getByRole("button", { name: "Record over this step" }).click();
  await page.locator("#start-prepared-recording").click();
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
  await stopRecording(editor, page, "Record the customer journey.");
  await page.getByRole("button", { name: "Accept the replacement" }).click();

  await page.getByRole("button", { name: "Add check" }).click();
  await page.getByLabel("Target element").fill("Dashboard");
}

/** Adds the reviewable screenshot step over whatever the target currently shows. */
async function captureCheckpoint(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Screenshot", exact: true }).click();
  await expect(page.locator("#landmark-review")).toBeVisible();
}

for (const target of TARGETS) {
  test.describe(`${target.name} import, run and export (ST-11.4, AT-19)`, () => {
    test("exports a mixed selection that still works after it is moved (AT-18)", async ({ page }) => {
      await automateLoginCase(page, target.url);
      await captureCheckpoint(page);

      await page.getByRole("button", { name: "Save", exact: true }).click();
      await expect(page.getByText("Unsaved changes")).toHaveCount(0);

      // --- run it; the other two stay manual-only -------------------------------
      await page.getByRole("button", { name: "Run", exact: true }).click();
      await expect(page.locator("#run-outcome")).toContainText(/Passed|Failed|Incomplete/, {
        timeout: 90_000,
      });

      // --- export every case ----------------------------------------------------
      await page.getByRole("button", { name: "Reports", exact: true }).click();
      await expect(page.getByRole("heading", { name: "Reports" })).toBeVisible();
      for (const tcid of ["0007", "0008", "LOGIN-001"]) {
        await page.getByRole("checkbox", { name: `Include ${tcid}` }).check();
      }
      await page.getByRole("button", { name: "Export the report folder" }).click();
      await expect(page.locator("#export-result")).toBeVisible({ timeout: 60_000 });

      const folder = (await page.locator("#export-folder").textContent())!.trim();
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
          expect(link.startsWith("/")).toBe(false);
          expect(/^[a-z]+:\/\//.test(link)).toBe(false);
          expect(existsSync(join(moved, relative, link))).toBe(true);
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
      await page.getByRole("button", { name: "Record", exact: true }).click();
      await expect.poll(() => editor.recorder.mode).toBe("recording");
      await targetPage.getByRole("button", { name: "Customers" }).click();
      await targetPage.getByRole("button", { name: "View Ada Fairweather" }).waitFor();
      await targetPage.getByLabel("Search customers").fill("Ada");
      // The value commits when focus leaves the control.
      await targetPage.getByLabel("Search customers").press("Tab");
      await expect(targetPage.getByRole("button", { name: "View Bruno Castellan" })).toHaveCount(0);
      await stopRecording(editor, page, "Record the customer journey.");
      await page.getByRole("button", { name: "Insert recorded steps" }).click();

      // PROJ-02: the recording confirmed one numbered step, so the fill under
      // review is an operation inside it.
      const steps = page.getByRole("listbox", { name: "Case steps" }).getByRole("option");
      const journey = steps.filter({ hasText: "Record the customer journey." }).first();
      await journey.click();
      await journey.getByRole("button", { name: /^Expand step/ }).click();
      await steps.filter({ hasText: "Search customers" }).first().click();
      const confirm = page.getByRole("button", { name: "Keep this value as test data" });
      if (await confirm.isVisible()) await confirm.click();

      // The checkpoint is authored against the whole list, before the search applies.
      await targetPage.getByLabel("Search customers").fill("");
      await targetPage.getByRole("button", { name: "View Esme Lindqvist" }).waitFor();
      await captureCheckpoint(page);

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

      await page.getByRole("button", { name: "Save", exact: true }).click();
      await expect(page.getByText("Unsaved changes")).toHaveCount(0);

      await page.getByRole("button", { name: "Run", exact: true }).click();
      await expect(page.locator("#run-outcome")).toContainText(/Passed|Failed|Incomplete/, {
        timeout: 90_000,
      });

      // SHOT-04: the editor says how much of the saved framing survived.
      const results = page.getByRole("table", { name: "Run results" });
      await expect(results).toContainText("Framing changed: 1 of 4");
      const warning = (await results
        .locator("tr", { hasText: "Framing changed" })
        .first()
        .textContent())!;
      const shown = /Framing changed: [^|]*?\)/.exec(warning)![0];
      for (const name of gone) expect(shown).toContain(name);

      await page.getByRole("button", { name: "Reports", exact: true }).click();
      await page.getByRole("checkbox", { name: "Include LOGIN-001" }).check();
      await page.getByRole("button", { name: "Export the report folder" }).click();
      await expect(page.locator("#export-result")).toBeVisible({ timeout: 60_000 });

      const moved = join(root, "framing-report");
      const folder = (await page.locator("#export-folder").textContent())!.trim();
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
