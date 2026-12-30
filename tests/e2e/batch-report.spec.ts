import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BlockDefinition, CaseDefinition, Step } from "@atomy/core";
import { startEditor, type RunningEditor } from "../support/editor.js";
import {
  chooseBundle,
  downloadResults,
  downloadRun,
  expectOutcome,
  goBack,
  neededValues,
  openNewestBatch,
  openProject,
  openTool,
  saveNeededValue,
  showCollection,
} from "../support/manager.js";
import { PRACTICE_ACCOUNT, VITE_URL } from "../support/practice.js";
import { readBatchWorkbook } from "../support/batch-workbook.js";
import { readRunWorkbook } from "../support/run-workbook.js";

const TCIDS = Array.from({ length: 10 }, (_, index) => `LOGIN-${String(index + 1).padStart(3, "0")}`);

let editor: RunningEditor;
let root: string;

function loginBlock(uuid: string): Omit<BlockDefinition, "revisionId"> {
  return {
    schemaVersion: 1,
    kind: "block",
    uuid,
    id: "BLK-LOGIN",
    name: "Sign in",
    inputs: [
      { name: "username", type: "credential", required: true },
      { name: "password", type: "credential", required: true },
    ],
    steps: [
      { id: "user", kind: "action", enabled: true, action: "fill", target: { label: "Email" }, value: "{input: username}" },
      { id: "secret", kind: "action", enabled: true, action: "fill", target: { label: "Password" }, value: "{input: password}" },
      { id: "submit", kind: "action", enabled: true, action: "click", target: { role: "button", name: "Sign in" } },
    ],
  };
}

function seedImportedLogins(): { blockUuid: string; blockRevisionId: string } {
  const { store, workspaceId } = editor;
  const blockUuid = store.createBlock(workspaceId, "BLK-LOGIN", "Sign in");
  const block = store.saveBlock(blockUuid, { ...loginBlock(blockUuid), revisionId: randomUUID() });
  const group = store.createGroup(workspaceId, "Login");
  for (const tcid of TCIDS) {
    const uuid = randomUUID();
    const definition: CaseDefinition = {
      schemaVersion: 1,
      kind: "case",
      uuid,
      id: tcid,
      name: `Sign in ${tcid}`,
      revisionId: randomUUID(),
      credentials: [
        { id: "cred_aaaa0000aaaa0000aaaa0000aaaa0000", role: "username", site: VITE_URL, field: "Email" },
        { id: "cred_bbbb0000bbbb0000bbbb0000bbbb0000", role: "password", site: VITE_URL, field: "Password" },
      ],
      sections: [{ id: "main", name: "Main", steps: [
        { id: "open", kind: "action", enabled: true, action: "goto", value: `${VITE_URL}/login` },
        {
          id: "login", kind: "block", enabled: true, occurrenceId: "login",
          blockRef: { uuid: blockUuid, revisionId: block.revisionId, id: "BLK-LOGIN", name: "Sign in", follow: "latest" },
          bindings: { username: "{credential: cred_aaaa0000aaaa0000aaaa0000aaaa0000}", password: "{credential: cred_bbbb0000bbbb0000bbbb0000bbbb0000}" },
        },
        { id: "landed", kind: "assert", enabled: true, property: "visibility", operator: "visible", target: { role: "heading", name: "Dashboard" } },
      ] }],
    };
    store.importRevision(workspaceId, definition, { parents: null, activate: true });
    store.moveCase(workspaceId, uuid, group);
  }
  return { blockUuid, blockRevisionId: block.revisionId };
}

async function expectRows(page: Page, count: number): Promise<void> {
  await expect(page.getByRole("region", { name: "Batch result" })).toContainText(`Rows: ${count} Passed`, { timeout: 120_000 });
  await expect(page.getByRole("table", { name: "Batch rows" }).locator("tbody tr")).toHaveCount(count);
  await expect(page.getByRole("group", { name: "Batch progress" })).toHaveCount(0);
}

async function downloadRow(page: Page, tcid: string, position = 0): Promise<string> {
  await openProject(page, editor);
  await openNewestBatch(page);
  await page.getByRole("button", { name: `Open result ${tcid}`, exact: true }).nth(position).click();
  await expectOutcome(page, "Passed");
  return (await downloadRun(page)).path;
}

test.beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "atomy-batch-report-"));
  editor = await startEditor();
});

test.afterEach(async () => {
  await editor.stop();
  rmSync(root, { recursive: true, force: true });
});

test("ten imported logins share two values, and the old runs still export as they ran (ST-19.2, ST-19.3)", async ({ page }) => {
  test.setTimeout(300_000);
  const { blockUuid } = seedImportedLogins();

  await openProject(page, editor);
  for (const tcid of TCIDS) await page.getByRole("checkbox", { name: `Select ${tcid}` }).check();
  await page.getByRole("button", { name: "Save as suite" }).click();
  await page.getByLabel("Suite name").fill("Logins");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await showCollection(page, "Suites");
  await page.getByRole("button", { name: "Run Logins" }).click();

  const needed = neededValues(page);
  await expect(needed.getByRole("group")).toHaveCount(2);
  await expect(needed).toContainText(`Used by ${new Intl.ListFormat("en").format(TCIDS)}`);
  for (const [field, value] of [["Email", PRACTICE_ACCOUNT.email], ["Password", PRACTICE_ACCOUNT.password]] as const) {
    await saveNeededValue(page, field, value, `practice ${field}`);
  }
  await needed.getByRole("button", { name: "Continue run" }).click();
  await page.getByRole("button", { name: "Approve these destinations" }).click();
  await expect(page.getByRole("button", { name: "Approve these destinations" })).toHaveCount(0);
  await expect(needed).toHaveCount(0);
  await page.getByRole("button", { name: "Run selected" }).click();
  await expectRows(page, 10);

  await openProject(page, editor);
  await showCollection(page, "Suites");
  await page.getByRole("button", { name: "Edit Logins" }).click();
  await page.getByRole("checkbox", { name: "LOGIN-010" }).uncheck();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("list", { name: "Suites" }).getByRole("listitem")).toContainText("9 cases");
  const current = editor.store.readActiveBlock(blockUuid)!;
  editor.store.saveBlock(blockUuid, {
    ...current,
    revisionId: randomUUID(),
    steps: [...current.steps, { id: "later-check", kind: "assert", enabled: true, property: "visibility", operator: "visible", target: { role: "button", name: "Customers" } }],
  }, { expectedActiveRevisionId: current.revisionId });

  const old = [await downloadRow(page, "LOGIN-001"), await downloadRow(page, "LOGIN-010")];

  await openProject(page, editor);
  await showCollection(page, "Suites");
  await page.getByRole("button", { name: "Run Logins" }).click();
  await expectRows(page, 9);
  await openProject(page, editor);
  await openTool(page, "Run history");
  await expect(page.getByRole("list", { name: "Saved batches" }).getByRole("listitem")).toHaveCount(2);
  const later = await readRunWorkbook(await downloadRow(page, "LOGIN-001"));
  expect(later.steps).toHaveLength(6);

  await editor.stop();
  for (const [index, path] of old.entries()) {
    const workbook = await readRunWorkbook(path);
    expect(workbook.summary[0]).toBe(["LOGIN-001", "LOGIN-010"][index]);
    expect(workbook.summary[7]).toContain("Passed");
    expect(workbook.steps).toHaveLength(5);
    for (const secret of [PRACTICE_ACCOUNT.email, PRACTICE_ACCOUNT.password, root, process.cwd()]) {
      expect(workbook.everything.includes(secret)).toBe(false);
    }
  }
});

function visible(id: string, target: Step["target"]): Step {
  return { id, kind: "assert", enabled: true, property: "visibility", operator: "visible", ...(target === undefined ? {} : { target }) };
}

function saveCase(id: string, uuid: string, steps: readonly Step[]): CaseDefinition {
  const { store } = editor;
  store.saveSnapshot(
    uuid,
    { schemaVersion: 1, kind: "case", uuid, id, name: id, revisionId: randomUUID(), sections: [{ id: "main", name: "Main", steps: [{ id: "open", kind: "action", enabled: true, action: "goto", value: `${VITE_URL}/login` }, ...steps] }] },
    { expectedActiveRevisionId: store.readActive(uuid)?.revisionId ?? null },
  );
  return store.readActive(uuid)!;
}

test("downloaded runs keep pinned, following and legacy suite revisions as they ran (ST-22.4)", async ({ page }) => {
  test.setTimeout(120_000);
  const { store, workspaceId } = editor;
  const blockUuid = store.createBlock(workspaceId, "BLK-SHOWN", "Something is shown");
  const saveBlock = (step: Step) => {
    const previous = store.readActiveBlock(blockUuid)?.revisionId ?? null;
    store.saveBlock(blockUuid, { schemaVersion: 1, kind: "block", uuid: blockUuid, id: "BLK-SHOWN", name: "Something is shown", revisionId: randomUUID(), inputs: [], steps: [step] }, { expectedActiveRevisionId: previous });
    return store.readActiveBlock(blockUuid)!.revisionId;
  };
  const pinned = saveBlock(visible("shown", { role: "button", name: "Sign in" }));
  const use = (id: string, follow: "latest" | "pinned"): Step => ({
    id, kind: "block", enabled: true, occurrenceId: id,
    blockRef: { uuid: blockUuid, revisionId: pinned, id: "BLK-SHOWN", name: "Something is shown", follow },
  });
  const mixed = saveCase("MIXED-001", store.createCase(workspaceId, "MIXED-001", "MIXED-001"), [use("pin", "pinned"), use("follow", "latest")]);
  const twice = store.createCase(workspaceId, "TWICE-001", "TWICE-001");
  const older = saveCase("TWICE-001", twice, [visible("old", { role: "button", name: "Sign in" })]);
  const newer = saveCase("TWICE-001", twice, [visible("new", { label: "Password" })]);
  saveBlock(visible("shown", { label: "Email" }));

  const suiteUuid = store.createSuite(workspaceId, "LEGACY", "Legacy");
  store.saveSuite(suiteUuid, {
    schemaVersion: 1, kind: "suite", uuid: suiteUuid, id: "LEGACY", name: "Legacy", revisionId: randomUUID(),
    entries: [mixed, older, newer].map(({ uuid, revisionId }) => ({ caseUuid: uuid, revisionId })),
  });

  await openProject(page, editor);
  await showCollection(page, "Suites");
  await page.getByRole("button", { name: "Run Legacy" }).click();
  await expectRows(page, 3);
  await openProject(page, editor);
  const frozen = store.listBatches(workspaceId, editor.environmentId)[0]!.rows.map((row) => row.run!.steps.map((step) => step.instruction));
  expect(frozen.map((steps) => steps.length)).toEqual([3, 2, 2]);
  expect(new Set(frozen[0]).size).toBe(3);
  saveBlock(visible("shown", { role: "heading", name: "Changed later" }));

  const downloads = [
    await downloadRow(page, "MIXED-001"),
    await downloadRow(page, "TWICE-001", 0),
    await downloadRow(page, "TWICE-001", 1),
  ];
  await editor.stop();

  for (const [index, path] of downloads.entries()) {
    const workbook = await readRunWorkbook(path);
    expect(workbook.summary[0]).toBe(index === 0 ? "MIXED-001" : "TWICE-001");
    expect(workbook.summary[7]).toContain("Passed");
    expect(workbook.steps.map(([, , action]) => action)).toEqual(frozen[index]);
    expect(workbook.steps.map(([, instruction]) => instruction)).toEqual(frozen[index]);
    expect(workbook.everything).not.toContain("Changed later");
  }
});

test("a run of several cases downloads as one workbook with a tab per group (XLSX-01, ST-27.6)", async ({ page }) => {
  test.setTimeout(180_000);
  const { store, workspaceId } = editor;
  const [accounts, customers] = ["Accounts", "Customers / Europe"].map((name) => store.createGroup(workspaceId, name)) as [string, string];
  const add = (tcid: string, group: string | null, steps: readonly Step[]): string => {
    const uuid = store.createCase(workspaceId, tcid, tcid);
    saveCase(tcid, uuid, steps);
    store.moveCase(workspaceId, uuid, group);
    return uuid;
  };
  const shown = visible("shown", { role: "button", name: "Sign in" });
  const pictured = { ...visible("pictured", { label: "Email" }), screenshot: { area: "viewport" } } as Step;
  const passing = add("0007", accounts, [pictured]);
  const failing = add("A-FAIL", accounts, [pictured, visible("wrong", { role: "heading", name: "Never shown" })]);
  const customer = add("CUS-1", customers, [shown]);
  add("LOOSE", null, [shown]);
  const suiteUuid = store.createSuite(workspaceId, "MIXED", "Mixed");
  store.saveSuite(suiteUuid, {
    schemaVersion: 1, kind: "suite", uuid: suiteUuid, id: "MIXED", name: "Mixed", revisionId: randomUUID(),
    entries: [customer, failing, passing].map((caseUuid) => ({ caseUuid, revisionId: store.readActive(caseUuid)!.revisionId })),
  });
  const table = page.getByRole("table", { name: "Batch rows" });
  const button = page.getByRole("button", { name: "Export results" });
  const settled = async (batches: number, rows: number): Promise<void> => {
    await expect.poll(() => store.listBatches(workspaceId, editor.environmentId).filter((batch) => batch.status === "finished").length, { timeout: 60_000 }).toBe(batches);
    await expect(table.locator("tbody tr")).toHaveCount(rows);
    await expect(page.getByRole("group", { name: "Batch progress" })).toHaveCount(0);
  };
  const ids = (lines: readonly (readonly string[])[]) => lines.map(([id]) => id);

  await openProject(page, editor);
  await page.getByRole("button", { name: "Run all" }).click();
  await settled(1, 4);

  await page.route("**/run-workbook?*", (route) => route.abort());
  await button.click();
  await expect(page.locator("#export-refused")).toHaveText("The file could not be downloaded. Check that Atomy is running, then try again.");
  await page.unroute("**/run-workbook?*");

  const all = await downloadResults(page);
  await expect(page.locator("#export-refused")).toHaveCount(0);
  expect(all.name).toMatch(/^Practice-results-.*\.xlsx$/);
  const workbook = await readBatchWorkbook(all.path);
  expect(workbook.sheets).toEqual(["Accounts", "Customers - Europe", "Ungrouped", "Run details"]);
  expect(ids(workbook.cases("Accounts"))).toEqual(["0007", "A-FAIL"]);
  expect(workbook.cases("Accounts").map((line) => line[7]!.split(" ")[0])).toEqual(["Passed", "Failed"]);
  const failedSteps = workbook.details.filter((row) => row[3] === "Failed" && row[0] !== "Result");
  expect(failedSteps).toHaveLength(1);
  const pictures = store.listBatches(workspaceId, editor.environmentId)[0]!.rows.flatMap((row) => row.run!.steps)
    .filter((step) => step.status === "failed" && step.evidencePath).length;
  expect(workbook.pictures).toBe(pictures);
  for (const secret of [root, process.cwd()]) expect(workbook.everything.includes(secret)).toBe(false);

  for (const [tcid, outcome, sheet] of [["0007", "Passed", "Accounts"], ["A-FAIL", "Failed", "Accounts"], ["CUS-1", "Passed", "Customers - Europe"]] as const) {
    await table.getByRole("button", { name: `Open result ${tcid}`, exact: true }).click();
    await expectOutcome(page, outcome);
    const single = await readRunWorkbook((await downloadRun(page)).path);
    expect(workbook.cases(sheet)).toContainEqual(single.summary);
    await goBack(page);
  }

  await openProject(page, editor);
  for (const tcid of ["0007", "CUS-1"]) await page.getByRole("checkbox", { name: `Select ${tcid}`, exact: true }).check();
  await page.getByRole("button", { name: "Run selected" }).click();
  await settled(2, 2);
  expect((await readBatchWorkbook((await downloadResults(page)).path)).sheets).toEqual(["Accounts", "Customers - Europe", "Run details"]);

  await openProject(page, editor);
  await page.getByRole("button", { name: "Run group" }).first().click();
  await settled(3, 2);
  expect((await readBatchWorkbook((await downloadResults(page)).path)).sheets).toEqual(["Accounts", "Run details"]);

  await openProject(page, editor);
  await showCollection(page, "Suites");
  await page.getByRole("button", { name: "Run Mixed" }).click();
  await settled(4, 3);
  const suite = await readBatchWorkbook((await downloadResults(page)).path);
  expect(suite.sheets).toEqual(["Accounts", "Customers - Europe", "Run details"]);
  expect(ids(suite.cases("Accounts"))).toEqual(["A-FAIL", "0007"]);

  await openProject(page, editor);
  await page.getByRole("button", { name: "Run group" }).nth(1).click();
  await expectOutcome(page, "Passed");
  await expect(page.getByRole("button", { name: "Export this run" })).toBeVisible();
  await expect(button).toHaveCount(0);

  await openProject(page, editor);
  await openTool(page, "Run history");
  await page.getByRole("list", { name: "Saved batches" }).getByRole("button").last().click();
  expect((await readBatchWorkbook((await downloadResults(page)).path)).cases("Accounts")).toEqual(workbook.cases("Accounts"));

  await openProject(page, editor);
  await openTool(page, "Import project bundle");
  await chooseBundle(page, { name: all.name, mimeType: "application/octet-stream", buffer: readFileSync(all.path) });
  await expect(page.getByText(/Results downloaded from a run cannot be imported/)).toBeVisible();
});
