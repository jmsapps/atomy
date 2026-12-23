import { expect, test } from "@playwright/test";
import { startEditor } from "../support/editor.js";
import { PRACTICE_ACCOUNT, ALT_VITE_URL, VITE_URL } from "../support/practice.js";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import ExcelJS from "exceljs";
import JSZip from "jszip";
import { writeCasePackage } from "../../packages/backend/src/case-package.js";
import {
  commitPackageImport, graphFor, openImport, readGraphPackage, reviewImport, WorkspaceStore, writeGraphPackage,
} from "@atomy/backend";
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

for (const [sourceUrl, targetUrl] of [[VITE_URL, ALT_VITE_URL]] as const) {
  test("exchanges and returns a standalone case from " + sourceUrl + " (FW-06, AT-12)", async ({ page }) => {
    const source = await startEditor({ prefillUrl: sourceUrl + "/login" });
    const target = await startEditor({ prefillUrl: targetUrl + "/login" });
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
      await page.goto(target.url);
      await page.getByRole("button", { name: "Library", exact: true }).click();
      await page.getByLabel("Import case ZIP").setInputFiles(zip);
      await page.getByRole("button", { name: "Cancel import", exact: true }).last().click();
      expect(target.store.listCases(target.workspaceId)).toHaveLength(0);
      await page.getByLabel("Import case ZIP").setInputFiles(zip);
      await page.getByRole("button", { name: "Confirm import" }).click();
      await expect(page.getByText("Case package imported: LOGIN-001 added.")).toBeVisible();
      expect(target.store.readActive(uuid)).toEqual(original);
      await page.getByRole("button", { name: "Open LOGIN-001" }).click();
      await page.getByLabel("Username / Email").fill("reviewer@example.test");
      await page.getByLabel("Password", { exact: true }).fill("reviewer-practice-password");
      await page.getByRole("button", { name: "Use these credentials" }).click();
      await page.getByRole("button", { name: "Open browser" }).click();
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
      const changed = page.getByRole("table", { name: "Changed fields" }).getByRole("row", { name: /LOGIN-001: name/ });
      await expect(changed).toContainText("Returned edit");
      await expect(changed).toContainText("Alice v4");
      await page.getByRole("radio", { name: "Keep mine" }).check();
      await page.getByRole("button", { name: "Confirm import" }).click();
      await expect(page.getByText("Case package reviewed. Nothing changed.")).toBeVisible();
      expect(source.store.getCase(uuid)?.activeNumber).toBe(4);
      await page.getByLabel("Import case ZIP").setInputFiles(returned);
      await page.getByRole("radio", { name: "Use incoming" }).check();
      await page.getByRole("button", { name: "Confirm import" }).click();
      await expect(page.getByText("Case package imported: LOGIN-001 replaced.")).toBeVisible();
      expect(source.store.readActive(uuid)?.name).toBe("Returned edit");
      expect(source.store.history(uuid)).toHaveLength(6);
      expect(source.store.lineage(source.store.getCase(uuid)!.activeRevisionId!)?.parentRevisionIds).toHaveLength(2);
      await page.getByLabel("Import case ZIP").setInputFiles(returned);
      await expect(page.getByText("Older than yours")).toBeVisible();
      await page.getByRole("button", { name: "Confirm import" }).click();
      await expect(page.getByText("Case package reviewed. Nothing changed.")).toBeVisible();
      expect(source.store.history(uuid)).toHaveLength(6);
    } finally {
      await Promise.all([source.stop(), target.stop()]);
    }
  });
}

test("exports the restored active revision after archive and unarchive (AT-17)", async ({ page }) => {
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

test("an unrelated case ID collision can only be kept or copied (AT-13)", async ({ page }) => {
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
    await expect(page.getByRole("radio", { name: "Keep mine" })).toBeVisible();
    await expect(page.getByRole("radio", { name: "Use incoming" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Confirm import" })).toBeDisabled();
    await page.getByRole("radio", { name: "Import as copy" }).check();
    await page.getByLabel("Copy ID for LOGIN-001").fill("LOGIN-002");
    await page.getByLabel("Copy ID for LOGIN-001").blur();
    await page.getByRole("button", { name: "Confirm import" }).click();
    await expect(page.getByText("Case package imported: LOGIN-002 copied.")).toBeVisible();
    expect(editor.store.readActive(uuid)?.name).toBe("Local login");
    const copy = editor.store.findByTcid(editor.workspaceId, "LOGIN-002");
    expect(copy?.activeNumber).toBe(1);
    expect(copy?.uuid).not.toBe(incoming.uuid);
  } finally { await editor.stop(); }
});

test("resolves the two conflicts in a 59-case import by keyboard (ST-16.2, TEAM-02, TEAM-03)", async ({ page }) => {
  const editor = await startEditor();
  const bob = new WorkspaceStore(":memory:");
  try {
    const { store, workspaceId } = editor;
    const bobWorkspace = bob.createWorkspace("Bob").id;
    const check = (id: string, name: string) => ({ id, kind: "assert" as const, enabled: true,
      property: "visibility" as const, operator: "visible" as const, target: { role: "heading", name } });
    const total = { id: "total", kind: "assert" as const, enabled: true, property: "text" as const,
      operator: "equals" as const, expected: "1", target: { role: "status", name: "Total" } };
    type Steps = CaseDefinition["sections"][number]["steps"];
    const create = (tcid: string, steps: Steps) => {
      const uuid = store.createCase(workspaceId, tcid, tcid);
      store.saveSnapshot(uuid, { schemaVersion: 2, kind: "case", uuid, id: tcid, name: tcid, revisionId: randomUUID(),
        sections: [{ id: "main", name: "Main", steps }] });
      return uuid;
    };
    const save = (target: WorkspaceStore, uuid: string, steps: Steps) => {
      const current = target.readActive(uuid)!;
      target.saveSnapshot(uuid, { ...current, sections: [{ ...current.sections[0]!, steps }] });
    };
    const pack = async (from: WorkspaceStore, project: string) => {
      const graph = graphFor(from.libraryRoots(project), from.graphSources());
      return writeGraphPackage(graph, { readAsset: () => null },
        { history: from.exportHistory(graph.entities.map((entity) => entity.revisionId)) });
    };

    const values = create("TC-01", [total, check("menu", "Menu")]);
    const order = create("TC-02", [check("dashboard", "Dashboard")]);
    for (let index = 3; index <= 59; index += 1) create(`TC-${String(index).padStart(2, "0")}`, [check("dashboard", "Dashboard")]);
    const first = openImport(bob, bobWorkspace, await readGraphPackage(await pack(store, workspaceId)));
    commitPackageImport(bob, bobWorkspace, first, {}, reviewImport(bob, bobWorkspace, first).basis);

    save(store, values, [{ ...total, expected: "2" }]);
    save(bob, values, [{ ...total, expected: "3" }, check("menu", "Menu"),
      { id: "shot", kind: "screenshot", enabled: true, caption: "Menu", after: "menu" }]);
    save(store, order, [check("dashboard", "Dashboard"), check("banner", "Banner")]);
    save(bob, order, [check("dashboard", "Dashboard"), check("help", "Help")]);

    await page.goto(editor.url);
    await page.getByRole("button", { name: "Library", exact: true }).click();
    await page.getByLabel("Import case ZIP").setInputFiles({
      name: "sample.zip", mimeType: "application/zip", buffer: await pack(bob, bobWorkspace),
    });
    await expect(page.locator("#package-summary")).toContainText("57 unchanged");
    await expect(page.locator("#package-summary")).toContainText("2 conflict(s)");

    const review = page.getByRole("button", { name: "Review conflicts (2)" });
    for (const [tcid, label] of [["TC-01", "case TC-01"], ["TC-02", "case TC-02"]] as const) {
      await review.focus();
      await page.keyboard.press("Enter");
      const article = page.getByRole("article", { name: label });
      await expect(article.getByRole("heading", { name: new RegExp(tcid) })).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(article.getByRole("radio", { name: "Keep mine" })).toBeFocused();
    }

    const competing = page.getByRole("article", { name: "case TC-01" });
    await competing.getByRole("radio", { name: "Combine changes" }).focus();
    await page.keyboard.press("Space");
    await competing.getByRole("radio", { name: /Incoming: 3/ }).focus();
    await page.keyboard.press("Space");
    const repair = competing.getByRole("combobox", { name: /linked to a check/ });
    await expect(repair).toBeVisible();
    await repair.selectOption({ label: "Remove the link" });

    const parallel = page.getByRole("article", { name: "case TC-02" });
    await parallel.getByRole("radio", { name: "Combine changes" }).focus();
    await page.keyboard.press("Space");
    await parallel.getByRole("button", { name: /Move earlier: .*Help/ }).focus();
    await page.keyboard.press("Enter");

    const confirm = page.getByRole("button", { name: "Confirm import" });
    await expect(confirm).toBeEnabled();
    await confirm.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByText(/Case package imported: TC-01 combined, TC-02 combined\./)).toBeVisible();

    const combined = store.readActive(values)!.sections[0]!.steps;
    expect(combined.map((step) => step.id)).toEqual(["total", "shot"]);
    expect(combined[0]!.expected).toBe("3");
    expect(combined[1]!.after).toBeUndefined();
    expect(store.readActive(order)!.sections[0]!.steps.map((step) => step.id)).toEqual(["dashboard", "help", "banner"]);
  } finally {
    bob.close();
    await editor.stop();
  }
});

test("offers no selective combination without the shared version (ST-16.2)", async ({ page }) => {
  const editor = await startEditor();
  try {
    const uuid = editor.store.createCase(editor.workspaceId, "LOGIN-001", "Login");
    editor.store.saveSnapshot(uuid, login(uuid));
    await page.goto(editor.url);
    await page.getByRole("button", { name: "Library", exact: true }).click();
    await page.getByLabel("Import case ZIP").setInputFiles({
      name: "case.zip", mimeType: "application/zip",
      buffer: await writeCasePackage({ ...login(uuid), name: "Other login" }),
    });
    await expect(page.getByText("Conflict: shared history is unavailable")).toBeVisible();
    await expect(page.getByRole("radio", { name: "Use incoming" })).toBeVisible();
    await expect(page.getByRole("radio", { name: "Combine changes" })).toHaveCount(0);
  } finally { await editor.stop(); }
});

test("asks once for what ten uses of Login need and keeps private data out of both formats (ST-18.3, MVP-30)", async ({ page }) => {
  const source = await startEditor({ prefillUrl: VITE_URL + "/login" });
  const target = await startEditor({ prefillUrl: VITE_URL + "/login" });
  try {
    const email = "cred_" + "a".repeat(32);
    const password = "cred_" + "b".repeat(32);
    const credentials = [
      { id: email, role: "username" as const, site: VITE_URL, field: "Email" },
      { id: password, role: "password" as const, site: VITE_URL, field: "Password" },
    ];
    const blockUuid = source.store.createBlock(source.workspaceId, "BLK-LOGIN", "Sign in");
    const block = source.store.saveBlock(blockUuid, {
      schemaVersion: 1, kind: "block", uuid: blockUuid, id: "BLK-LOGIN", name: "Sign in", revisionId: randomUUID(),
      inputs: [{ name: "email", type: "credential", required: true }, { name: "password", type: "credential", required: true }],
      steps: [
        { id: "open", kind: "action", enabled: true, action: "goto", value: "/login" },
        { id: "user", kind: "action", enabled: true, action: "fill", target: { label: "Email" }, value: "{input: email}" },
        { id: "secret", kind: "action", enabled: true, action: "fill", target: { label: "Password" }, value: "{input: password}" },
        { id: "submit", kind: "action", enabled: true, action: "click", target: { role: "button", name: "Sign in" } },
      ],
    });
    const uuids = Array.from({ length: 10 }, (_, index) => {
      const tcid = `LOGIN-${String(index + 1).padStart(2, "0")}`;
      const uuid = source.store.createCase(source.workspaceId, tcid, tcid);
      const shared = login(uuid);
      source.store.saveSnapshot(uuid, {
        ...shared, id: tcid, name: tcid, credentials,
        sections: [{ id: "main", name: "Main", steps: [
          { id: "sign-in", kind: "block", enabled: true, occurrenceId: "sign-in",
            blockRef: { uuid: blockUuid, revisionId: block.revisionId, id: "BLK-LOGIN", follow: "latest" },
            bindings: { email: `{credential: ${email}}`, password: `{credential: ${password}}` } },
          ...shared.sections[0]!.steps.filter((step) => step.id === "dashboard" || step.id === "evidence"),
        ] }],
      });
      return uuid;
    });
    const bindings = target.store.project(target.workspaceId);
    for (const [index, name] of ["Email", "Password"].entries()) {
      const handle = `unrelated-${index}`;
      await target.secrets.write(handle, "unrelated-private-value");
      bindings.bindCredential({ ...credentials[index]!, id: "cred_" + String(index).repeat(32) },
        { localName: name, handle });
    }
    await target.secrets.write("local-email", PRACTICE_ACCOUNT.email);
    bindings.bindCredential({ ...credentials[0]!, id: "cred_" + "c".repeat(32) },
      { localName: "My admin email", handle: "local-email" });

    const graph = graphFor(source.store.libraryRoots(source.workspaceId), source.store.graphSources());
    await page.goto(target.url);
    await page.getByRole("button", { name: "Library", exact: true }).click();
    await page.getByLabel("Import case ZIP").setInputFiles({
      name: "ten.zip", mimeType: "application/zip",
      buffer: await writeGraphPackage(graph, { readAsset: () => null }),
    });
    await page.getByRole("button", { name: "Confirm import" }).click();
    await page.getByRole("button", { name: "Open LOGIN-01" }).click();
    await page.getByRole("button", { name: "Open browser" }).click();
    await expect(page.getByText("Target open", { exact: true })).toBeVisible();

    page.on("dialog", (dialog) => void dialog.accept());
    await page.getByRole("button", { name: "Run", exact: true }).click();
    const panel = page.getByRole("region", { name: "Saved values this run needs" });
    await expect(panel.getByRole("group")).toHaveCount(2);
    const everyUse = uuids.map((_, index) => `LOGIN-${String(index + 1).padStart(2, "0")}`).join(", ");
    for (const field of ["Email", "Password"]) {
      await expect(panel.getByRole("group", { name: field })).toContainText(`at ${VITE_URL}. Used by ${everyUse}.`);
    }
    await expect(panel.getByRole("button", { name: "Continue run" })).toBeDisabled();
    expect(target.store.latestRun(uuids[0]!)).toBeNull();

    const user = panel.getByRole("group", { name: "Email" });
    await user.getByLabel("Existing value").selectOption({ label: `My admin email (username, ${VITE_URL})` });
    await user.getByRole("button", { name: "Use for Email" }).click();
    const secret = panel.getByRole("group", { name: "Password" });
    await secret.getByLabel("New local name").fill("My admin password");
    await secret.getByLabel("New value").fill(PRACTICE_ACCOUNT.password);
    await secret.getByRole("button", { name: "Save for Password" }).click();
    await panel.getByRole("button", { name: "Continue run" }).click();
    await expect(page.locator("#run-outcome")).toContainText("Passed", { timeout: 45_000 });
    const first = target.store.latestRun(uuids[0]!)!;
    for (const stepId of ["dashboard", "evidence"]) {
      expect(target.store.readRun(first.runId)!.steps.filter((step) => step.stepId === stepId)).toHaveLength(1);
    }

    await page.getByRole("button", { name: "Run", exact: true }).click();
    await expect.poll(() => target.store.latestRun(uuids[0]!)!.runId).not.toBe(first.runId);
    await expect(page.locator("#run-outcome")).toContainText("Passed", { timeout: 45_000 });
    await expect(panel).toHaveCount(0);

    await page.getByRole("button", { name: "Library", exact: true }).click();
    const download = async (button: string): Promise<Buffer> => {
      const waiting = page.waitForEvent("download");
      await page.getByRole("button", { name: button }).click();
      return readFileSync((await (await waiting).path())!);
    };
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load((await download("Export project workbook")) as unknown as ArrayBuffer);
    await page.getByRole("button", { name: "Review case export" }).click();
    const archive = await JSZip.loadAsync(await download("Download reviewed ZIP"));
    const exported = [
      JSON.stringify(workbook.worksheets.map((sheet) => sheet.getSheetValues())),
      ...(await Promise.all(Object.values(archive.files).map((file) => file.async("string")))),
    ].join("\n");
    expect(exported).toContain(email);
    for (const secretText of [PRACTICE_ACCOUNT.email, PRACTICE_ACCOUNT.password, "My admin", "unrelated", "local-email"]) {
      expect(exported).not.toContain(secretText);
    }
  } finally {
    await source.stop();
    await target.stop();
  }
});
