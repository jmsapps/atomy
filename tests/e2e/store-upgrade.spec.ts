import { expect, test } from "@playwright/test";
import { mkdtempSync, rmSync } from "node:fs";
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
