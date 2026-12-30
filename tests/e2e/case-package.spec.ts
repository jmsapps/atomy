import { expect, test } from "@playwright/test";
import { startEditor } from "../support/editor.js";
import {
  bundleFile,
  choice,
  chooseBundle,
  confirmImport,
  downloadRun,
  editCase,
  expectOutcome,
  exportBundle,
  goBack,
  openBundle,
  openTool,
  reviewChanges,
  runCase,
  saveCase,
} from "../support/manager.js";
import { PRACTICE_ACCOUNT, ALT_VITE_URL, VITE_URL } from "../support/practice.js";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import JSZip from "jszip";
import {
  bundleContents, importBundle, openBundle as openSession, readBundleFile, reviewBundle, WorkspaceStore,
  graphFor, writeGraphPackage, writeProjectBundle,
} from "@atomy/backend";
import type { CaseDefinition } from "@atomy/core";
import { connectValue, useEnvironment } from "../support/environments.js";

function login(uuid: string): CaseDefinition {
  return {
    schemaVersion: 1, kind: "case", uuid, id: "LOGIN-001", name: "Login", revisionId: randomUUID(),
    sections: [{ id: "login", name: "Login", steps: [
      { id: "open", kind: "action", action: "goto", value: "/login", enabled: true },
      { id: "user", kind: "action", action: "fill", target: { label: "Email" }, value: "{credential: qa.username}", enabled: true },
      { id: "password", kind: "action", action: "fill", target: { label: "Password" }, value: "{credential: qa.password}", enabled: true },
      { id: "submit", kind: "action", action: "click", target: { role: "button", name: "Sign in" }, enabled: true },
      { id: "dashboard", kind: "assert", target: { role: "heading", name: "Dashboard" }, property: "visibility", operator: "visible", enabled: true,
        screenshot: { area: "viewport", caption: "Dashboard evidence" } },

    ] }],
  };
}

function withoutHistory(definition: CaseDefinition): Promise<Buffer> {
  const graph = graphFor([{ kind: "case", revisionId: definition.revisionId }], {
    readCase: () => definition,
    readBlock: () => null,
    readDataset: () => null,
    readSuite: () => null,
  });
  return writeGraphPackage(graph, { readAsset: () => null });
}

for (const [sourceUrl, targetUrl] of [[VITE_URL, ALT_VITE_URL]] as const) {
  test("exchanges and returns a standalone case from " + sourceUrl + " (FW-06, AT-12)", async ({ page }) => {
    const source = await startEditor({ baseUrl: sourceUrl });
    const target = await startEditor({ baseUrl: targetUrl });
    try {
      const uuid = source.store.createCase(source.workspaceId, "LOGIN-001", "Login");
      source.store.saveSnapshot(uuid, login(uuid));
      const original = source.store.readActive(uuid)!;
      source.recorder.setCredentials({ username: PRACTICE_ACCOUNT.email, password: PRACTICE_ACCOUNT.password });
      const bundle = await exportBundle(page, source);
      await openBundle(page, target, bundle);
      await reviewChanges(page);
      await page.getByRole("button", { name: "Cancel", exact: true }).click();
      await expect(page.getByRole("tab", { name: /^Cases/ })).toBeVisible();
      expect(target.store.listCases(target.workspaceId)).toHaveLength(0);
      await openTool(page, "Import project bundle");
      await chooseBundle(page, bundle);
      await reviewChanges(page);
      await confirmImport(page, "1 added.");
      expect(target.store.readActive(uuid)).toEqual(original);
      target.recorder.setCredentials({ username: "reviewer@example.test", password: "reviewer-practice-password" });
      useEnvironment(target.store, target.workspaceId, `${targetUrl}/login`);
      await goBack(page);
      await runCase(page, "LOGIN-001");
      const approval = page.getByRole("dialog", { name: "Run imported case LOGIN-001?" });
      await expect(approval).toContainText(`It will run against ${targetUrl}`);
      await expect(approval.getByRole("listitem")).toHaveText(["Email", "Password"]);
      expect(target.store.latestRun(uuid, target.environmentId)).toBeNull();
      await approval.getByRole("button", { name: "Approve and run" }).click();
      await expectOutcome(page, "Passed");

      const run = target.store.latestRun(uuid, target.environmentId)!;
      expect(target.store.readRun(run.runId)?.steps.find((step) => step.stepId === "dashboard")?.evidencePath)
        .toBeTruthy();

      await goBack(page);
      await editCase(page, "LOGIN-001");
      await page.getByRole("button", { name: "Case details" }).click();
      await page.getByLabel("Case title").fill("Returned edit");
      await saveCase(page);
      const returned = await exportBundle(page, target);
      for (const name of ["Alice v2", "Alice v3", "Alice v4"]) {
        source.store.saveSnapshot(uuid, { ...original, name });
      }
      await openBundle(page, source, returned);
      await expect(page.getByText("1 case", { exact: true })).toBeVisible();
      await reviewChanges(page);
      await expect(choice(page, "Current")).toContainText("Alice v4");
      await expect(choice(page, "Incoming")).toContainText("Returned edit");
      await choice(page, "Current").click();
      await confirmImport(page, "1 kept as they were.");
      expect(source.store.readActive(uuid)?.name).toBe("Alice v4");
      expect(source.store.lineage(source.store.getCase(uuid)!.activeRevisionId!)?.parentRevisionIds).toHaveLength(2);
      const kept = source.store.history(uuid).length;

      await openBundle(page, source, returned);
      await expect(page.getByText("Everything in this bundle is already here.")).toBeVisible();
      await expect(page.getByRole("button", { name: "Review changes" })).toHaveCount(0);
      expect(source.store.history(uuid)).toHaveLength(kept);

      target.store.saveSnapshot(uuid, { ...target.store.readActive(uuid)!, name: "Returned again" });
      await openBundle(page, source, await exportBundle(page, target));
      await reviewChanges(page);
      await choice(page, "Incoming").click();
      await confirmImport(page, "1 updated.");
      expect(source.store.readActive(uuid)?.name).toBe("Returned again");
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
    const { graph } = await readBundleFile(readFileSync(await exportBundle(page, editor)));
    expect(graph.entities.map(({ definition: carried }) => [carried.revisionId, carried.name])).toEqual([[v5.revisionId, "Original expected behavior"]]);
    expect(v5.number).toBe(5);
    expect(store.readRevision(v4.revisionId)?.name).toBe("Fourth");
    expect(store.readRevision(v1.revisionId)?.name).toBe("Login");
  } finally { await editor.stop(); }
});

test("an unrelated case with the same ID is kept apart or added as a copy (AT-13)", async ({ page }) => {
  const editor = await startEditor();
  try {
    const uuid = editor.store.createCase(editor.workspaceId, "LOGIN-001", "Local login");
    editor.store.saveSnapshot(uuid, { ...login(uuid), name: "Local login" });
    const incoming = login(randomUUID());
    await openBundle(page, editor, bundleFile(await withoutHistory(incoming)));
    await reviewChanges(page);
    await expect(page.getByText("LOGIN-001 means a different case in this project: Local login.")).toBeVisible();
    await expect(choice(page, "Current")).toContainText("Keep current");
    await expect(choice(page, "Incoming")).toContainText("Add as a separate copy");
    await choice(page, "Incoming").click();
    await confirmImport(page, "1 added.");
    expect(editor.store.readActive(uuid)?.name).toBe("Local login");
    const copy = editor.store.listCases(editor.workspaceId).find((row) => row.uuid !== uuid)!;
    expect(copy.activeNumber).toBe(1);
    expect(copy.tcid).not.toBe("LOGIN-001");
    expect(copy.uuid).not.toBe(incoming.uuid);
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
      const source = { store: from, workspaceId: project, assets: { readAsset: () => null }, secrets: [] };
      return (await writeProjectBundle(source, bundleContents(source).basis)).bytes;
    };

    const values = create("TC-01", [total, check("menu", "Menu")]);
    const order = create("TC-02", [check("dashboard", "Dashboard")]);
    for (let index = 3; index <= 59; index += 1) create(`TC-${String(index).padStart(2, "0")}`, [check("dashboard", "Dashboard")]);
    const first = openSession(bob, bobWorkspace, { fileName: "Alice.atomy", ...(await readBundleFile(await pack(store, workspaceId))) });
    importBundle(bob, bobWorkspace, first, { picks: {}, accepted: [] }, reviewBundle(bob, bobWorkspace, first).basis);

    save(store, values, [{ ...total, expected: "2", screenshot: { area: "viewport" } }]);
    save(bob, values, [{ ...total, expected: "3", screenshot: { area: "fullPage" } }, check("menu", "Menu")]);
    save(store, order, [check("dashboard", "Dashboard"), check("banner", "Banner")]);
    save(bob, order, [check("dashboard", "Dashboard"), check("help", "Help")]);

    await openBundle(page, editor, bundleFile(await pack(bob, bobWorkspace)));
    const summary = page.getByRole("region", { name: "Bundle summary" });
    await expect(summary).toContainText("57 cases");
    await expect(summary).toContainText("2 changes need your decision.");

    await page.getByRole("button", { name: "Review changes" }).focus();
    await page.keyboard.press("Enter");
    for (const [tcid, number] of [["TC-01", 1], ["TC-02", 2]] as const) {
      await expect(page.getByRole("heading", { name: `${tcid} · Case` })).toBeFocused();
      await expect(page.getByText(`Decision ${number} of 2`)).toBeVisible();
      await page.keyboard.press("Tab");
      await expect(choice(page, "Current")).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(choice(page, "Incoming")).toBeFocused();
      await page.keyboard.press("Enter");
    }
    await expect(page.getByRole("heading", { name: "Review import" })).toBeFocused();
    const confirm = page.getByRole("button", { name: "Confirm import" });
    await confirm.focus();
    await page.keyboard.press("Enter");
    await expect(page.locator("#import-receipt")).toHaveText("2 combined.");

    const combined = store.readActive(values)!.sections[0]!.steps;
    expect(combined.map((step) => step.id)).toEqual(["total"]);
    expect(combined[0]!.expected).toBe("3");
    expect(combined[0]!.screenshot).toEqual({ area: "fullPage" });
    expect(store.readActive(order)!.sections[0]!.steps.map((step) => step.id)).toEqual(["dashboard", "help", "banner"]);
  } finally {
    bob.close();
    await editor.stop();
  }
});

test("compares whole versions when the shared history is missing (ST-16.2)", async ({ page }) => {
  const editor = await startEditor();
  try {
    const uuid = editor.store.createCase(editor.workspaceId, "LOGIN-001", "Login");
    editor.store.saveSnapshot(uuid, login(uuid));
    await openBundle(page, editor, bundleFile(await withoutHistory({ ...login(uuid), name: "Other login" })));
    await reviewChanges(page);
    await expect(page.getByText("Atomy cannot see how these versions are related, so compare them as a whole.")).toBeVisible();
    await choice(page, "Incoming").click();
    await confirmImport(page, "1 updated.");
    expect(editor.store.readActive(uuid)?.name).toBe("Other login");
  } finally { await editor.stop(); }
});

test("asks once for what ten uses of Login need and keeps private data out of the bundle (ST-18.3, MVP-30)", async ({ page }) => {
  const source = await startEditor({ baseUrl: VITE_URL });
  const target = await startEditor({ baseUrl: VITE_URL });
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
          ...shared.sections[0]!.steps.filter((step) => step.id === "dashboard"),
        ] }],
      });
      return uuid;
    });
    const bindings = target.store.project(target.workspaceId);
    for (const [index, name] of ["Email", "Password"].entries()) {
      const handle = `unrelated-${index}`;
      await target.secrets.write(handle, "unrelated-private-value");
      connectValue(bindings, { ...credentials[index]!, id: "cred_" + String(index).repeat(32) },
        name, handle);
    }
    await target.secrets.write("local-email", PRACTICE_ACCOUNT.email);
    connectValue(bindings, { ...credentials[0]!, id: "cred_" + "c".repeat(32) },
      "My admin email", "local-email");

    await openBundle(page, target, await exportBundle(page, source));
    await reviewChanges(page);
    await confirmImport(page, "11 added.");
    useEnvironment(target.store, target.workspaceId, `${VITE_URL}/login`);
    await goBack(page);
    await runCase(page, "LOGIN-01");
    await page.getByRole("button", { name: "Approve and run" }).click();
    const panel = page.getByRole("region", { name: "Saved values this run needs" });
    await expect(panel.getByRole("group")).toHaveCount(2);
    const everyUse = uuids.map((_, index) => `LOGIN-${String(index + 1).padStart(2, "0")}`);
    await expect(panel).toContainText(` · ${VITE_URL}`);
    await expect(panel).toContainText(`Used by ${new Intl.ListFormat("en").format(everyUse)}`);
    await expect(panel.getByRole("button", { name: "Continue run" })).toBeDisabled();
    expect(target.store.latestRun(uuids[0]!, target.environmentId)).toBeNull();

    const user = panel.getByRole("group", { name: "Email" });
    await user.getByLabel("Saved value for Email").selectOption({ label: "Use My admin email" });
    const secret = panel.getByRole("group", { name: "Password" });
    await secret.getByLabel("Saved value for Password").selectOption({ label: "Create saved value" });
    await secret.getByLabel("Local name").fill("My admin password");
    await secret.getByLabel("New value").fill(PRACTICE_ACCOUNT.password);
    await panel.getByRole("button", { name: "Continue run" }).click();
    await expectOutcome(page, "Passed");
    const first = target.store.latestRun(uuids[0]!, target.environmentId)!;
    const pictured = target.store.readRun(first.runId)!.steps.filter((step) => step.stepId === "dashboard");
    expect(pictured).toHaveLength(1);
    expect(pictured[0]!.evidencePath).toBeTruthy();

    await page.getByRole("button", { name: "Run again" }).click();
    await expect.poll(() => target.store.latestRun(uuids[0]!, target.environmentId)!.runId, { timeout: 30_000 }).not.toBe(first.runId);
    await expectOutcome(page, "Passed");
    await expect(panel).toHaveCount(0);

    const archive = await JSZip.loadAsync(readFileSync(await exportBundle(page, target)));
    const exported = (await Promise.all(Object.values(archive.files).map((file) => file.async("string")))).join("\n");
    expect(exported).toContain(email);
    for (const secretText of [PRACTICE_ACCOUNT.email, PRACTICE_ACCOUNT.password, "My admin", "unrelated", "local-email"]) {
      expect(exported).not.toContain(secretText);
    }
  } finally {
    await source.stop();
    await target.stop();
  }
});

test("exchanges two groups between projects, runs, refuses the result file and refuses a rollback (ST-17.3, MVP-19)", async ({ page }) => {
  const source = await startEditor({ baseUrl: VITE_URL });
  const target = await startEditor({ baseUrl: VITE_URL });
  try {
    const create = (tcid: string, group: string) => {
      const uuid = source.store.createCase(source.workspaceId, tcid, tcid);
      source.store.moveCase(source.workspaceId, uuid, source.store.createGroup(source.workspaceId, group));
      source.store.saveSnapshot(uuid, {
        schemaVersion: 2, kind: "case", uuid, id: tcid, name: tcid, revisionId: randomUUID(),
        sections: [{ id: "main", name: "Main", steps: [
          { id: "open", kind: "action", action: "goto", enabled: true, value: `${VITE_URL}/login` },
          { id: "heading", kind: "assert", enabled: true, property: "visibility", operator: "visible",
            target: { role: "heading", name: "Sign in" }, screenshot: { area: "viewport", caption: "Sign-in page" } },
        ] }],
      });
      return uuid;
    };
    const login = create("LOGIN-001", "Login");
    create("CUST-001", "Customers");

    const original = bundleFile(readFileSync(await exportBundle(page, source)));

    await openBundle(page, target, original);
    await reviewChanges(page);
    await confirmImport(page, "2 added.");
    expect(target.store.listGroups(target.workspaceId).map((group) => group.name)).toEqual(["Login", "Customers"]);
    expect(target.store.readActive(login)).toEqual(source.store.readActive(login));

    await goBack(page);
    await runCase(page, "LOGIN-001");
    const approval = page.getByRole("dialog", { name: "Run imported case LOGIN-001?" });
    await expect(approval).toContainText(`It will run against ${VITE_URL}.`);
    await approval.getByRole("button", { name: "Approve and run" }).click();
    await expectOutcome(page, "Passed");

    const results = readFileSync((await downloadRun(page)).path);
    await openBundle(page, target, bundleFile(results, "LOGIN-001.xlsx"));
    await expect(page.getByRole("alert")).toContainText("Results downloaded from a run cannot be imported");
    await expect(page.getByRole("button", { name: "Review changes" })).toHaveCount(0);

    target.store.saveSnapshot(login, { ...target.store.readActive(login)!, name: "Newer here" });
    await openBundle(page, target, original);
    await expect(page.getByRole("region", { name: "Bundle summary" })).toContainText("Already newer here");
    await expect(page.getByRole("button", { name: "Review changes" })).toHaveCount(0);
    expect(target.store.readActive(login)!.name).toBe("Newer here");
  } finally {
    await Promise.all([source.stop(), target.stop()]);
  }
});
