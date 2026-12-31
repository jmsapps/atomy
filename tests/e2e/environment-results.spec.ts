import { SavedValues, WorkspaceStore } from "@atomy/backend";
import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { seedPracticeLibrary } from "../../fixtures/m7/seed-practice-library.mjs";
import { readBatchWorkbook } from "../support/batch-workbook.js";
import { openChannel } from "../support/commands.js";
import { startEditor, type RunningEditor } from "../support/editor.js";
import { useEnvironment } from "../support/environments.js";
import {
  caseRow,
  downloadResults,
  downloadRun,
  expandCase,
  expectOutcome,
  goBack,
  neededValues,
  openEnvironments,
  openNewestBatch,
  openProject,
  openTool,
  runCase,
  saveEnvironment,
  saveNeededValue,
  seedCase,
  selectEnvironment,
  showCollection,
  visibleStep,
} from "../support/manager.js";
import { ALT_VITE_URL, PRACTICE_ACCOUNT, VITE_URL } from "../support/practice.js";
import { readRunWorkbook } from "../support/run-workbook.js";

test.use({ trace: "off", screenshot: "off", video: "off" });

let editor: RunningEditor;
let root: string;
let store: WorkspaceStore;

test.beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "atomy-environments-"));
});

test.afterEach(async () => {
  await editor.stop();
  store.close();
  rmSync(root, { recursive: true, force: true });
});

const LOGIN = { id: "open", kind: "action", action: "goto", value: "/login" } as const;
const onLocalOnly = { id: "address", kind: "assert", property: "url", operator: "contains", expected: new URL(VITE_URL).port } as const;
const addressIs = (path: string) => ({ id: "address", kind: "assert", property: "url", operator: "equals", expected: path }) as const;

async function start(): Promise<void> {
  store = new WorkspaceStore(join(root, "workspace.sqlite"));
  editor = await startEditor({ store });
  useEnvironment(store, editor.workspaceId, ALT_VITE_URL, { name: "SIT" });
  useEnvironment(store, editor.workspaceId, VITE_URL);
}

async function expectHistory(page: Page, tcid: string, runs: number): Promise<void> {
  await (await expandCase(page, tcid)).getByRole("button", { name: "Run history", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Run history" })).toBeVisible();
  if (runs === 0) await expect(page.getByText("No runs to show")).toBeVisible();
  await expect(page.getByRole("list", { name: "Past runs" }).getByRole("listitem")).toHaveCount(runs);
  await goBack(page);
}

test("last run, history and downloads belong to the environment they ran in (ST-28.8)", async ({ page }) => {
  await start();
  const uuid = seedCase(editor, { tcid: "ADDR-001", name: "Local address", steps: [LOGIN, onLocalOnly] });
  await openProject(page, editor);
  await runCase(page, "ADDR-001");
  await expectOutcome(page, "Passed");
  await expect(page.getByText(`LOCAL · ${VITE_URL}`)).toBeVisible();
  await goBack(page);
  await expect(caseRow(page, "ADDR-001")).toContainText("Passed");
  await expandCase(page, "ADDR-001");
  await expect(page.getByRole("region", { name: "Last run for ADDR-001" })).toBeVisible();

  await selectEnvironment(page, "SIT");
  await expect(caseRow(page, "ADDR-001")).not.toContainText("Passed");
  await expect(caseRow(page, "ADDR-001")).toContainText("No runs yet.");
  await expectHistory(page, "ADDR-001", 0);

  await runCase(page, "ADDR-001");
  await expectOutcome(page, "Failed");
  await expect(page.getByText(`SIT · ${ALT_VITE_URL}`)).toBeVisible();
  await goBack(page);
  await expect(caseRow(page, "ADDR-001")).toContainText("Failed");
  await expectHistory(page, "ADDR-001", 1);
  await selectEnvironment(page, "LOCAL");
  await expect(caseRow(page, "ADDR-001")).toContainText("Passed");
  await expectHistory(page, "ADDR-001", 1);
  expect(store.history(uuid)).toHaveLength(1);

  await openEnvironments(page);
  await page.getByRole("button", { name: "Edit SIT" }).click();
  await saveEnvironment(page, { name: "APIC", url: "http://127.0.0.1:5999" }, "Save");
  await page.getByRole("button", { name: "Show 1 run in APIC" }).click();
  await page.getByRole("dialog").getByRole("button", { name: /^Open/ }).click();
  await expect(page.getByText(`SIT · ${ALT_VITE_URL}`)).toBeVisible();
  const workbook = await readRunWorkbook((await downloadRun(page)).path);
  expect(workbook.details).toContainEqual(expect.arrayContaining(["Environment", "SIT"]));
  expect(workbook.details).toContainEqual(expect.arrayContaining(["Site", ALT_VITE_URL]));
  expect(workbook.everything).not.toContain("5999");
});

test("a run finishing after a switch stays with the environment that launched it (ST-28.7, ST-28.8)", async ({ page }) => {
  await start();
  const slow = visibleStep("never", "Never shown");
  const uuids = ["A-FIRST", "B-SLOW", "C-LAST"].map((tcid) =>
    seedCase(editor, { tcid, name: tcid, steps: [LOGIN, addressIs("/login"), ...(tcid === "B-SLOW" ? [slow] : [])] }));
  const suite = store.createSuite(editor.workspaceId, "SMOKE", "Smoke");
  store.saveSuite(suite, {
    schemaVersion: 1, kind: "suite", uuid: suite, id: "SMOKE", name: "Smoke", revisionId: randomUUID(),
    entries: uuids.map((caseUuid) => ({ caseUuid, revisionId: store.readActive(caseUuid)!.revisionId })),
  });
  const sit = store.environmentNamed(editor.workspaceId, "SIT")!.id;
  const local = store.environmentNamed(editor.workspaceId, "LOCAL")!.id;

  await openProject(page, editor);
  await selectEnvironment(page, "SIT");
  await showCollection(page, "Suites");
  await page.getByRole("button", { name: "Run Smoke" }).click();
  const progress = page.getByRole("group", { name: "Batch progress" });
  await expect(progress).toContainText("Running B-SLOW", { timeout: 20_000 });

  const channel = await openChannel(editor);
  expect(await channel.send({ type: "select-environment", environmentId: local })).toMatchObject({ ok: true });
  expect(await channel.send({ type: "update-environment", environmentId: sit, name: "APIC", baseUrl: "http://127.0.0.1:5999", sites: [] })).toMatchObject({ ok: true });
  expect(await channel.send({ type: "delete-environment", environmentId: sit })).toMatchObject({
    ok: false,
    error: "A run in APIC is still going. Finish or cancel it before deleting APIC.",
  });
  channel.close();
  await expect(progress).toContainText("Running");
  await expect(page.getByText(`SIT · ${ALT_VITE_URL}`)).toBeVisible();
  await goBack(page);
  await expect(page.getByRole("button", { name: "Environment: LOCAL", exact: true })).toBeVisible();
  await expect(page.locator("#run-underway")).toContainText("still running in SIT.");
  await page.getByRole("button", { name: "Show run" }).click();
  await expect(page.getByText(`SIT · ${ALT_VITE_URL}`)).toBeVisible();

  await expect.poll(() => store.listBatches(editor.workspaceId, sit)[0]?.status, { timeout: 30_000 }).toBe("finished");
  await expect(page.getByText("This run finished in SIT. Switch to that environment to see its results.")).toBeVisible();
  const [batch] = store.listBatches(editor.workspaceId, sit);
  expect(batch!.rows.map(({ run }) => [run!.tcid, run!.outcome, run!.environmentLabel, run!.baseUrl])).toEqual([
    ["A-FIRST", "passed", "SIT", ALT_VITE_URL],
    ["B-SLOW", "failed", "SIT", ALT_VITE_URL],
    ["C-LAST", "passed", "SIT", ALT_VITE_URL],
  ]);
  expect(batch!.rows.at(-1)!.run!.steps.at(-1)).toMatchObject({ expected: `${ALT_VITE_URL}/login` });
  expect(store.listBatches(editor.workspaceId, local)).toEqual([]);
  expect(store.latestRun(uuids[0]!, local)).toBeNull();
  expect(uuids.map((uuid) => store.history(uuid).length)).toEqual([1, 1, 1]);

  await openProject(page, editor);
  await expect(caseRow(page, "A-FIRST")).not.toContainText("Passed");
  await openTool(page, "Run history");
  await expect(page.getByText("No runs of several cases yet")).toBeVisible();
  await goBack(page);
  await selectEnvironment(page, "APIC");
  await openNewestBatch(page);
  await expect(page.getByText(`SIT · ${ALT_VITE_URL}`)).toBeVisible();
  const workbook = await readBatchWorkbook((await downloadResults(page)).path);
  expect(workbook.details.filter((row) => row.includes("Environment")).every((row) => row.includes("SIT"))).toBe(true);
  expect(workbook.everything).toContain(ALT_VITE_URL);
  expect(workbook.everything).not.toContain("5999");
});

test("each environment connects its own saved values, once, without changing the case (ST-28.6)", async ({ page }) => {
  test.setTimeout(120_000);
  const file = join(root, "library.sqlite");
  await seedPracticeLibrary(file, VITE_URL, ALT_VITE_URL);
  store = new WorkspaceStore(file);
  editor = await startEditor({ store });
  const project = editor.workspaceId;
  const uuid = store.listCases(project).find(({ tcid }) => tcid === "ACC-001")!.uuid;
  const revisions = store.history(uuid).length;
  const needs = caseRow(page, "ACC-001").getByRole("button", { name: /^Needs 2 values: / });

  await openProject(page, editor, "Customer Portal");
  await expect(needs).toBeVisible();
  await runCase(page, "ACC-001");
  await expect(neededValues(page).getByRole("group")).toHaveCount(2);
  await saveNeededValue(page, "Email", PRACTICE_ACCOUNT.email, "Shared email");
  await saveNeededValue(page, "Password", PRACTICE_ACCOUNT.password, "Shared password");
  await page.getByRole("button", { name: "Continue run" }).click();
  await expectOutcome(page, "Passed");
  await goBack(page);

  await selectEnvironment(page, "SIT");
  await expect(needs).toBeVisible();
  await runCase(page, "ACC-001");
  await neededValues(page).getByLabel("Saved value for Email").selectOption({ label: "Use Shared email · LOCAL" });
  await saveNeededValue(page, "Password", "a-wrong-password", "SIT password");
  await page.getByRole("button", { name: "Continue run" }).click();
  await expectOutcome(page, "Failed");
  await goBack(page);

  await openEnvironments(page);
  await page.getByRole("button", { name: "Edit SIT" }).click();
  await saveEnvironment(page, { name: "APIC", url: VITE_URL }, "Save");
  await goBack(page);
  await expect(caseRow(page, "ACC-001")).toContainText("Ready");
  await runCase(page, "ACC-001");
  await expectOutcome(page, "Failed");
  await expect(neededValues(page)).toHaveCount(0);

  const { secrets } = editor;
  await editor.stop();
  editor = await startEditor({ store, secrets });
  await openProject(page, editor, "Customer Portal");
  await expect(page.getByRole("button", { name: "Environment: APIC", exact: true })).toBeVisible();
  await expect(caseRow(page, "ACC-001")).toContainText("Ready");

  await openTool(page, "Saved values");
  await page.getByRole("button", { name: "Manage Shared email" }).click();
  await page.getByRole("button", { name: "Authenticate", exact: true }).click();
  await page.getByRole("button", { name: "Disconnect from APIC" }).click();
  await expect(page.getByText("Disconnected from APIC. Other environments still use it as before.")).toBeVisible();
  await goBack(page);
  await expect(caseRow(page, "ACC-001").getByRole("button", { name: /^Needs 1 value: / })).toBeVisible();
  await selectEnvironment(page, "LOCAL");
  await expect(caseRow(page, "ACC-001")).toContainText("Ready");
  await runCase(page, "ACC-001");
  await expectOutcome(page, "Passed");

  expect(store.history(uuid)).toHaveLength(revisions);
  const connectedIn = (name: string) =>
    new SavedValues(secrets)
      .entries(store.project(project, store.environmentNamed(project, name)!.id))
      .map(({ localName }) => localName)
      .sort();
  expect(connectedIn("LOCAL")).toEqual(["Shared email", "Shared password"]);
  expect(connectedIn("APIC")).toEqual(["SIT password"]);
});
