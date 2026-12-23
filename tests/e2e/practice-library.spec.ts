import { expect, test } from "@playwright/test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WorkspaceStore } from "@atomy/backend";
import { seedPracticeLibrary } from "../../fixtures/m7/seed-practice-library.mjs";
import { startEditor } from "../support/editor.js";
import { PRACTICE_ACCOUNT, VITE_URL } from "../support/practice.js";

test("the seeded practice library runs with one failing row and everything else passing (ST-21.2)", async ({ page }) => {
  test.setTimeout(180_000);
  const root = mkdtempSync(join(tmpdir(), "atomy-practice-"));
  const file = join(root, "practice.sqlite");
  await seedPracticeLibrary(file, VITE_URL);
  const store = new WorkspaceStore(file);
  const editor = await startEditor({ store });
  try {
    await page.goto(editor.url);
    await page.getByRole("button", { name: "Library", exact: true }).click();
    await page.getByRole("button", { name: "Review all" }).click();
    const needed = page.getByRole("region", { name: "Saved values this run needs" });
    for (const [field, value] of [["Email", PRACTICE_ACCOUNT.email], ["Password", PRACTICE_ACCOUNT.password]] as const) {
      const fieldset = needed.getByRole("group", { name: field });
      await fieldset.getByLabel("New local name").fill(field);
      await fieldset.getByLabel("New value").fill(value);
      await fieldset.getByRole("button", { name: `Save for ${field}` }).click();
      await expect(fieldset).toContainText("Confirmed.");
    }
    await needed.getByRole("button", { name: "Continue run" }).click();
    await expect(needed).toHaveCount(0);
    await page.getByRole("button", { name: "Run reviewed selection" }).click();
    await expect(page.getByText("4 of 4 rows recorded")).toBeVisible({ timeout: 150_000 });

    const [batch] = store.listBatches(editor.workspaceId, 1);
    expect(batch!.rows.map((row) => `${row.run!.tcid} ${row.run!.outcome}`))
      .toEqual(["ACC-001 passed", "ACC-002 passed", "CUS-001 failed", "CUS-001 passed"]);
  } finally {
    await editor.stop();
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});
