import { expect, test, type Page } from "@playwright/test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WorkspaceStore } from "@atomy/backend";
import { startEditor, type RunningEditor } from "../support/editor.js";
import {
  caseRow,
  downloadRun,
  editCase,
  expectOutcome,
  goBack,
  neededValues,
  openNewestBatch,
  openProject,
  runCase,
  saveCase,
  saveNeededValue,
  stepRows,
} from "../support/manager.js";
import { writePocStore } from "../support/poc-store.js";
import { readRunWorkbook } from "../support/run-workbook.js";
import { PRACTICE_ACCOUNT, VITE_URL } from "../support/practice.js";

async function giveDestination(page: Page, editor: RunningEditor, tcid: string): Promise<void> {
  await openProject(page, editor, "First");
  await editCase(page, tcid);
  if (tcid === "0007") await page.locator("#discard-draft").click();
  await stepRows(page).first().click();
  await page.locator("#step-value").fill(`${VITE_URL}/login`);
  await saveCase(page);
  await goBack(page);
}

test("an upgraded case guides its destination and saved value before it runs (ST-20.2)", async ({ page }) => {
  const root = mkdtempSync(join(tmpdir(), "atomy-upgraded-"));
  const file = join(root, "workspace.sqlite");
  const poc = writePocStore(file, VITE_URL);
  const store = new WorkspaceStore(file);
  const editor = await startEditor({ store });
  try {
    await openProject(page, editor, "First");
    await expect(
      page.getByRole("button", { name: /^Needs destination: LOGIN-001\./ }),
    ).toHaveAccessibleName(new RegExp(`It last ran against ${new URL(VITE_URL).origin}\\.$`));

    await giveDestination(page, editor, "LOGIN-001");
    await runCase(page, "LOGIN-001");
    await saveNeededValue(page, "Username", PRACTICE_ACCOUNT.email, "practice user");
    await neededValues(page).getByRole("button", { name: "Continue run" }).click();
    await expectOutcome(page, "Passed");

    await goBack(page);
    await expect(caseRow(page, "LOGIN-001")).toContainText("Ready");
    await expect(caseRow(page, "LOGIN-001")).not.toContainText("Needs destination");
    expect(store.readRevision(store.history(poc.loginUuid).find((entry) => entry.number === 1)!.revisionId)).not.toHaveProperty("credentials");
    expect(store.listRuns(poc.loginUuid)).toHaveLength(2);
    expect(store.listRuns(poc.otherUuid)).toHaveLength(1);
  } finally {
    await editor.stop();
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("the M7 walkthrough runs a mixed batch on an upgraded copy and reads it offline (ST-21.2)", async ({ page }) => {
  const root = mkdtempSync(join(tmpdir(), "atomy-m7-"));
  const file = join(root, "poc-copy.sqlite");
  writePocStore(file, VITE_URL);
  const store = new WorkspaceStore(file);
  const editor = await startEditor({ store });
  try {
    for (const tcid of ["LOGIN-001", "0007"]) await giveDestination(page, editor, tcid);
    await expect(page.getByText("Needs destination")).toHaveCount(0);
    await page.getByRole("button", { name: "Run all" }).click();
    await saveNeededValue(page, "Username", PRACTICE_ACCOUNT.email, "practice user");
    await neededValues(page).getByRole("button", { name: "Continue run" }).click();
    await expect(neededValues(page)).toHaveCount(0);
    await expect(page.getByRole("region", { name: "Batch result" })).toBeVisible({ timeout: 60_000 });
    await expect(page.getByRole("group", { name: "Batch progress" })).toHaveCount(0, { timeout: 60_000 });
    await expect(page.getByRole("table", { name: "Batch rows" }).locator("tbody tr")).toHaveCount(2);

    const [batch] = store.listBatches(editor.workspaceId, 1);
    expect(batch!.rows.map((row) => `${row.run!.tcid} ${row.run!.outcome}`).sort())
      .toEqual(["0007 incomplete", "LOGIN-001 passed"]);

    await openProject(page, editor, "First");
    await openNewestBatch(page);
    await page.getByRole("button", { name: "Open result LOGIN-001", exact: true }).click();
    const { path } = await downloadRun(page);
    await editor.stop();
    const { summary } = await readRunWorkbook(path);
    expect([summary[0], summary[7]]).toEqual(["LOGIN-001", expect.stringContaining("Passed")]);
  } finally {
    await editor.stop();
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});
