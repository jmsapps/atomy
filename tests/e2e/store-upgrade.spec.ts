import { expect, test } from "@playwright/test";
import { existsSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WorkspaceStore } from "@atomy/backend";
import { startEditor } from "../support/editor.js";
import { writePocStore } from "../support/poc-store.js";
import { PRACTICE_ACCOUNT, VITE_URL } from "../support/practice.js";

test("an upgraded case guides its destination and saved value before it runs (ST-20.2)", async ({ page }) => {
  const root = mkdtempSync(join(tmpdir(), "atomy-upgraded-"));
  const file = join(root, "workspace.sqlite");
  const poc = writePocStore(file, VITE_URL);
  const store = new WorkspaceStore(file);
  const editor = await startEditor({ store, prefillUrl: `${VITE_URL}/login` });
  try {
    await page.goto(editor.url);
    await page.getByRole("button", { name: "Library", exact: true }).click();
    const row = page.getByRole("row").filter({ hasText: "LOGIN-001" });
    await expect(row).toContainText(`Needs destination · last ran against ${new URL(VITE_URL).origin}`);

    await page.getByRole("button", { name: "Open LOGIN-001" }).click();
    await page.getByRole("listbox", { name: "Case steps" }).getByRole("option").first().click();
    await page.getByLabel("Value", { exact: true }).fill(`${VITE_URL}/login`);
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByText("Unsaved changes")).toHaveCount(0);

    page.once("dialog", (dialog) => void dialog.accept());
    await page.getByRole("button", { name: "Run", exact: true }).click();
    const needed = page.getByRole("region", { name: "Saved values this run needs" });
    await needed.getByLabel("New local name").fill("practice user");
    await needed.getByLabel("New value").fill(PRACTICE_ACCOUNT.email);
    await needed.getByRole("button", { name: "Save for Username" }).click();
    await needed.getByRole("button", { name: "Continue run" }).click();
    await expect(page.locator("#run-outcome")).toContainText("Passed", { timeout: 60_000 });

    await page.getByRole("button", { name: "Library", exact: true }).click();
    await expect(row).not.toContainText("Needs destination");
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
    await page.goto(editor.url);
    const library = page.getByRole("button", { name: "Library", exact: true });
    for (const tcid of ["LOGIN-001", "0007"]) {
      await library.click();
      await page.getByRole("button", { name: `Open ${tcid}` }).click();
      await page.getByRole("listbox", { name: "Case steps" }).getByRole("option").first().click();
      await page.getByLabel("Value", { exact: true }).fill(`${VITE_URL}/login`);
      await page.getByRole("button", { name: "Save", exact: true }).click();
      await expect(page.getByText("Unsaved changes")).toHaveCount(0);
    }
    await library.click();
    await expect(page.getByText("Needs destination")).toHaveCount(0);
    await page.getByRole("button", { name: "Review all" }).click();
    const needed = page.getByRole("region", { name: "Saved values this run needs" });
    await needed.getByLabel("New local name").fill("practice user");
    await needed.getByLabel("New value").fill(PRACTICE_ACCOUNT.email);
    await needed.getByRole("button", { name: "Save for Username" }).click();
    await needed.getByRole("button", { name: "Continue run" }).click();
    await expect(needed).toHaveCount(0);
    await page.getByRole("button", { name: "Run reviewed selection" }).click();
    await expect(page.getByText("2 of 2 rows recorded")).toBeVisible({ timeout: 60_000 });

    const [batch] = store.listBatches(editor.workspaceId, 1);
    expect(batch!.rows.map((row) => `${row.run!.tcid} ${row.run!.outcome}`).sort())
      .toEqual(["0007 incomplete", "LOGIN-001 passed"]);

    await page.getByRole("list", { name: "Saved batches" }).getByRole("button").first().click();
    await page.getByRole("button", { name: "Export this batch" }).click();
    const folder = (await page.getByRole("status").filter({ hasText: "Report folder:" }).locator("code").textContent())!.trim();
    await editor.stop();
    const moved = join(root, "moved");
    renameSync(folder, moved);
    expect(existsSync(join(moved, "Test-Results.xlsx"))).toBe(true);
    for (const results of ["login/login-001", "ungrouped/0007"]) {
      expect(existsSync(join(moved, results, "Results.md"))).toBe(true);
    }
  } finally {
    await editor.stop();
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});
