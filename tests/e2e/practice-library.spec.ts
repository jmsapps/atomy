import { expect, test } from "@playwright/test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WorkspaceStore } from "@atomy/backend";
import { seedPracticeLibrary } from "../../fixtures/m7/seed-practice-library.mjs";
import { startEditor } from "../support/editor.js";
import { neededValues, openProject, saveNeededValue } from "../support/manager.js";
import { PRACTICE_ACCOUNT, VITE_URL } from "../support/practice.js";

test("the seeded practice library runs with one failing row and everything else passing (ST-21.2)", async ({ page }) => {
  test.setTimeout(180_000);
  const root = mkdtempSync(join(tmpdir(), "atomy-practice-"));
  const file = join(root, "practice.sqlite");
  await seedPracticeLibrary(file, VITE_URL);
  const store = new WorkspaceStore(file);
  const editor = await startEditor({ store });
  try {
    await openProject(page, editor, "Customer Portal");
    await page.getByRole("button", { name: "Run all" }).click();
    await saveNeededValue(page, "Email", PRACTICE_ACCOUNT.email, "Email");
    await saveNeededValue(page, "Password", PRACTICE_ACCOUNT.password, "Password");
    await page.getByRole("button", { name: "Continue run" }).click();
    await expect(neededValues(page)).toHaveCount(0);
    await expect(page.getByRole("region", { name: "Batch result" })).toContainText("Rows: 1 Failed · 3 Passed", { timeout: 150_000 });
    await expect(page.getByRole("table", { name: "Batch rows" }).locator("tbody tr")).toHaveCount(4);

    const [batch] = store.listBatches(editor.workspaceId, editor.environmentId, 1);
    expect(batch!.rows.map((row) => `${row.run!.tcid} ${row.run!.outcome}`))
      .toEqual(["ACC-001 passed", "ACC-002 passed", "CUS-001 failed", "CUS-001 passed"]);
  } finally {
    await editor.stop();
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});
