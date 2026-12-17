import { expect, test, type Page } from "@playwright/test";
import { startEditor } from "../support/editor.js";
import { PRACTICE_ACCOUNT, PYSX_URL, VITE_URL } from "../support/practice.js";
import { randomUUID } from "node:crypto";
import { writeCasePackage } from "../../packages/backend/src/case-package.js";
import { defaultCheckpoint, type CaseDefinition } from "@atomy/core";

function login(uuid: string): CaseDefinition {
  return {
    schemaVersion: 1, kind: "case", uuid, id: "LOGIN-001", name: "Login", revisionId: randomUUID(),
    sections: [{ id: "login", name: "Login", steps: [
      { id: "open", kind: "action", action: "goto", value: "/login", enabled: true },
      { id: "user", kind: "action", action: "fill", target: { label: "Email" }, value: "{credential: qa.username}", enabled: true },
      { id: "password", kind: "action", action: "fill", target: { label: "Password" }, value: "{credential: qa.password}", enabled: true },
      { id: "submit", kind: "action", action: "click", target: { role: "button", name: "Sign in" }, enabled: true },
      { id: "dashboard", kind: "assert", target: { role: "heading", name: "Dashboard" }, property: "visibility", operator: "visible", enabled: true },
      { id: "evidence", kind: "screenshot", enabled: true, caption: "Dashboard evidence",
        checkpoint: { ...defaultCheckpoint("evidence", "Dashboard evidence"),
          viewport: { width: 1280, height: 720 },
          recordedScroll: { x: 0, y: 0 },
          landmarks: [{ target: { role: "heading", name: "Dashboard" },
            bounds: { x: 40, y: 220, width: 220, height: 40 }, visibility: "full",
            containers: [], fixed: false, required: true, removed: false }] } },

    ] }],
  };
}

for (const [sourceUrl, targetUrl] of [[PYSX_URL, VITE_URL], [VITE_URL, PYSX_URL]] as const) {
  test("exchanges and returns a standalone case from " + sourceUrl, async ({ page }) => {
    const source = await startEditor({ prefillUrl: sourceUrl + "/login" });
    const target = await startEditor({ prefillUrl: targetUrl + "/login" });
    let layout: Page | undefined;
    try {
      const uuid = source.store.createCase(source.workspaceId, "LOGIN-001", "Login");
      source.store.saveSnapshot(uuid, login(uuid));
      const original = source.store.readActive(uuid)!;
      source.recorder.setCredentials({ username: PRACTICE_ACCOUNT.email, password: PRACTICE_ACCOUNT.password });
      await page.goto(source.url);
      await page.getByRole("button", { name: "Library", exact: true }).click();
      await page.getByRole("button", { name: "Open LOGIN-001" }).click();
      await page.getByRole("button", { name: "Library", exact: true }).click();
      await page.getByRole("button", { name: "Review case export" }).click();
      const downloading = page.waitForEvent("download");
      await page.getByRole("button", { name: "Download reviewed ZIP" }).click();
      const zip = await (await downloading).path();
      if (targetUrl === PYSX_URL) {
        layout = await page.context().newPage();
        await layout.goto(targetUrl + "/fixtures");
        await expect(layout.locator("#fixture-version")).toHaveText("Revision 0");
        const spacing = layout.getByLabel("Extra spacing above the heading (px)");
        await spacing.fill("600");
        await spacing.blur();
        await expect(layout.locator("#fixture-version")).toHaveText("Revision 1");
        const serverView = await page.context().newPage();
        try {
          await serverView.goto(targetUrl + "/fixtures");
          await expect(serverView.getByLabel("Extra spacing above the heading (px)")).toHaveValue("600");
        } finally {
          await serverView.close();
        }
      }
      await page.goto(target.url);
      await page.getByRole("button", { name: "Library", exact: true }).click();
      await page.getByLabel("Import case ZIP").setInputFiles(zip);
      await page.getByRole("button", { name: "Cancel import", exact: true }).last().click();
      expect(target.store.listCases(target.workspaceId)).toHaveLength(0);
      await page.getByLabel("Import case ZIP").setInputFiles(zip);
      await page.getByRole("button", { name: "Add case", exact: true }).click();
      await expect(page.getByText("Case package added.")).toBeVisible();
      expect(target.store.readActive(uuid)).toEqual(original);
      await page.getByRole("button", { name: "Open LOGIN-001" }).click();
      await page.getByLabel("Username / Email").fill("reviewer@example.test");
      await page.getByLabel("Password", { exact: true }).fill("reviewer-practice-password");
      await page.getByRole("button", { name: "Use these credentials" }).click();
      await page.getByRole("button", { name: "Open target" }).click();
      await expect(page.getByText("Target open", { exact: true })).toBeVisible();
      page.once("dialog", async (dialog) => {
        expect(dialog.message()).toContain(targetUrl);
        expect(dialog.message()).toContain("qa.password");
        await dialog.accept();
      });
      await page.getByRole("button", { name: "Run", exact: true }).click();
      await expect(page.locator("#run-outcome")).toContainText("Passed", { timeout: 45_000 });

      const run = target.store.latestRun(uuid)!;
      expect(target.store.readRun(run.runId)?.steps.find((step) => step.stepId === "evidence")?.evidencePath)
        .toBeTruthy();

      await page.getByLabel("Case title").fill("Returned edit");
      await page.getByRole("button", { name: "Save", exact: true }).click();
      await expect(page.getByText("Unsaved changes")).toHaveCount(0);
      await page.getByRole("button", { name: "Library", exact: true }).click();
      await page.getByRole("button", { name: "Review case export" }).click();
      const returning = page.waitForEvent("download");
      await page.getByRole("button", { name: "Download reviewed ZIP" }).click();
      const returned = await (await returning).path();
      for (const name of ["Alice v2", "Alice v3", "Alice v4"]) {
        source.store.saveSnapshot(uuid, { ...original, name });
      }
      await page.goto(source.url);
      await page.getByRole("button", { name: "Library", exact: true }).click();
      await page.getByLabel("Import case ZIP").setInputFiles(returned);
      await expect(page.getByRole("heading", { name: "Incoming revision" })).toBeVisible();
      const changed = page.getByRole("table", { name: "Changed fields" }).getByRole("row", { name: /Case.name/ });
      await expect(changed).toContainText("Returned edit");
      await expect(changed).toContainText("Alice v4");
      await page.getByRole("button", { name: "Keep existing" }).click();
      await expect(page.getByText("Case package kept.")).toBeVisible();
      expect(source.store.getCase(uuid)?.activeNumber).toBe(4);
      await page.getByLabel("Import case ZIP").setInputFiles(returned);
      await page.getByRole("button", { name: "Replace active revision" }).click();
      await expect(page.getByText("Case package replaced.")).toBeVisible();
      expect(source.store.readActive(uuid)?.name).toBe("Returned edit");
      expect(source.store.getCase(uuid)?.activeNumber).toBe(5);
      expect(source.store.history(uuid)).toHaveLength(5);
      await page.getByLabel("Import case ZIP").setInputFiles(returned);
      await expect(page.getByText("This revision is already in the library.")).toBeVisible();
      await page.getByRole("button", { name: "Keep existing" }).click();
      await expect(page.getByText("Case package kept.")).toBeVisible();
      expect(source.store.history(uuid)).toHaveLength(5);
    } finally {
      try {
        if (layout) {
          await layout.getByRole("button", { name: "Reset practice data" }).click();
          await expect(layout.locator("#fixture-version")).toHaveText("Revision 2");
          // Verify server-owned state independently of the already-edited input.
          await layout.reload();
          await expect(layout.getByLabel("Extra spacing above the heading (px)")).toHaveValue("0");
        }
      } finally {
        await layout?.close();
        await Promise.all([source.stop(), target.stop()]);
      }
    }
  });
}

test("exports the restored active revision after archive and unarchive", async ({ page }) => {
  const editor = await startEditor();
  try {
    const { workspaceId, store } = editor;
    const uuid = store.createCase(workspaceId, "LOGIN-001", "Login");
    const definition = login(uuid);
    const v1 = store.saveSnapshot(uuid, definition);
    const v2 = store.saveSnapshot(uuid, { ...definition, name: "Original expected behavior" });
    store.saveSnapshot(uuid, { ...definition, name: "Third" });
    const v4 = store.saveSnapshot(uuid, { ...definition, name: "Fourth" });
    const v5 = store.restoreRevision(uuid, v2.revisionId);
    store.setArchived(uuid, true);
    store.setArchived(uuid, false);
    await page.goto(editor.url);
    await page.getByRole("button", { name: "Library", exact: true }).click();
    await page.getByRole("button", { name: "Open LOGIN-001" }).click();
    await page.getByRole("button", { name: "Library", exact: true }).click();
    await page.getByRole("button", { name: "Review case export" }).click();
    await expect(page.locator("pre").filter({ hasText: v5.revisionId })).toContainText("Original expected behavior");
    expect(v5.number).toBe(5);
    expect(store.readRevision(v4.revisionId)?.name).toBe("Fourth");
    expect(store.readRevision(v1.revisionId)?.name).toBe("Login");
  } finally { await editor.stop(); }
});

test("an unrelated case ID collision can only be kept or copied", async ({ page }) => {
  const editor = await startEditor();
  try {
    const uuid = editor.store.createCase(editor.workspaceId, "LOGIN-001", "Local login");
    editor.store.saveSnapshot(uuid, { ...login(uuid), name: "Local login" });
    const incoming = login(randomUUID());
    await page.goto(editor.url);
    await page.getByRole("button", { name: "Library", exact: true }).click();
    await page.getByLabel("Import case ZIP").setInputFiles({
      name: "case.zip", mimeType: "application/zip", buffer: await writeCasePackage(incoming),
    });
    await expect(page.getByRole("button", { name: "Keep existing" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Replace active revision" })).toHaveCount(0);
    await page.getByLabel("Copy case ID").fill("LOGIN-002");
    await page.getByRole("button", { name: "Import as copy" }).click();
    await expect(page.getByText("Case package copied.")).toBeVisible();
    expect(editor.store.readActive(uuid)?.name).toBe("Local login");
    const copy = editor.store.findByTcid(editor.workspaceId, "LOGIN-002");
    expect(copy?.activeNumber).toBe(1);
    expect(copy?.uuid).not.toBe(incoming.uuid);
  } finally { await editor.stop(); }
});
