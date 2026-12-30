import { expect, test, type Page } from "@playwright/test";
import { WorkspaceStore } from "@atomy/backend";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openAt, startEditor, type RunningEditor, stopRecording } from "../support/editor.js";
import {
  downloadRun,
  editCase,
  expectOutcome,
  goBack,
  insertStep,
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
import { readRunWorkbook } from "../support/run-workbook.js";
import { PRACTICE_SHEETS, seedPracticeCases, writeWorkbook } from "../support/workbooks.js";

const TARGETS = [
  { name: "Vite React", url: VITE_URL },
] as const;

let editor: RunningEditor;
let root: string;
let store: WorkspaceStore;

test.beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "atomy-report-e2e-"));
  store = new WorkspaceStore(join(root, "workspace.sqlite"));
  editor = await startEditor({ store });
  editor.recorder.setArtifactsRoot(join(root, "previews"));
});

test.afterEach(async () => {
  await editor?.stop();
  store.close();
  rmSync(root, { recursive: true, force: true });
});

const uuidOf = (tcid: string): string => store.findByTcid(editor.workspaceId, tcid)!.uuid;

async function automateLoginCase(page: Page, targetUrl: string): Promise<void> {
  await seedPracticeCases(store, editor.workspaceId, await writeWorkbook(join(root, "book.xlsx"), PRACTICE_SHEETS));
  editor.recorder.setCredentials({ username: PRACTICE_ACCOUNT.email, password: PRACTICE_ACCOUNT.password });
  await openAt(editor, `${targetUrl}/login`);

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

for (const target of TARGETS) {
  test.describe(`${target.name} import, run and export (ST-11.4, AT-19)`, () => {
    test("downloads one file that still reads after it is moved and Atomy is closed (AT-18)", async ({ page }) => {
      await automateLoginCase(page, target.url);
      await recordAfterLastStep(page);
      await editor.panel.press("Take Screenshot");
      await editor.controller.page!.getByRole("heading", { name: "Overview" }).click();
      await editor.panel.waitForText("Check with screenshot added", "toast");
      await stopRecording(editor, page, "Check the overview.");
      await saveCase(page);
      await runLogin(page);

      const downloaded = await downloadRun(page);
      expect(downloaded.name).toMatch(/^LOGIN-001-run-\d{4}-\d{2}-\d{2}-\d{6}\.xlsx$/);
      await expect(page.locator("#run-outcome")).toBeVisible();
      await expect(page.locator("#export-refused")).toHaveCount(0);

      const moved = join(root, "elsewhere", downloaded.name);
      mkdirSync(join(root, "elsewhere"));
      copyFileSync(downloaded.path, moved);
      const { evidencePath } = store.latestRun(uuidOf("LOGIN-001"), editor.environmentId)!.steps.find((step) => step.evidencePath !== undefined)!;
      await editor.stop();
      rmSync(evidencePath!);

      const workbook = await readRunWorkbook(moved);
      expect(workbook.sheets).toEqual(["Summary", "Run details"]);
      expect(workbook.summary.slice(0, 2)).toEqual(["LOGIN-001", "DRS-2001"]);
      expect(workbook.summary[7]).toMatch(/Passed|Failed|Incomplete/);
      expect(workbook.pictures).toBe(1);
      for (const secret of [PRACTICE_ACCOUNT.password, PRACTICE_ACCOUNT.email, root, process.cwd()]) {
        expect(workbook.everything.includes(secret)).toBe(false);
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

      const workbook = await readRunWorkbook((await downloadRun(page)).path);
      expect(workbook.summary[7]).toContain(reason);
      expect(workbook.steps.some((step) => step[8]!.includes(reason))).toBe(true);
      expect(workbook.pictures).toBe(0);
    });
  });
}

test("the run page stays put while it downloads, and explains a download that fails", async ({ page }) => {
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
  const button = page.getByRole("button", { name: "Export this run" });
  const refused = page.locator("#export-refused");

  await page.route("**/run-workbook?*", (route) => route.abort());
  await button.click();
  await expect(refused).toHaveText("The file could not be downloaded. Check that Atomy is running, then try again.");
  await expectOutcome(page, "Passed");
  await page.unroute("**/run-workbook?*");

  let release = (): void => undefined;
  const held = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/run-workbook?*", async (route) => {
    await held;
    await route.continue();
  });
  const downloading = page.waitForEvent("download");
  await button.click();
  await expect(button).toBeDisabled();
  await expect(refused).toHaveCount(0);
  release();
  const custom = join(root, "My results.xlsx");
  await (await downloading).saveAs(custom);
  await expect(button).toBeEnabled();
  expect((await readRunWorkbook(custom)).summary[0]).toBe("OPEN-1");
  await page.unroute("**/run-workbook?*");

  store.deleteRun(store.latestRun(uuidOf("OPEN-1"), editor.environmentId)!.runId);
  await button.click();
  await expect(refused).toHaveText("That run is no longer in this project.");
});
