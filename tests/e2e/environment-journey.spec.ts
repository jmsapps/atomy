import { WorkspaceStore } from "@atomy/backend";
import { expect, test, type Page } from "@playwright/test";
import JSZip from "jszip";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readBatchWorkbook } from "../support/batch-workbook.js";
import { openAt, publishCase, saveStep, startEditor, type RunningEditor } from "../support/editor.js";
import {
  caseRow,
  confirmImport,
  downloadResults,
  downloadRun,
  expandCase,
  expectOutcome,
  exportBundle,
  goBack,
  neededValues,
  openBundle,
  openNewestBatch,
  openProject,
  reviewChanges,
  runCase,
  saveEnvironment,
  saveNeededValue,
  selectEnvironment,
  showCollection,
} from "../support/manager.js";
import { ALT_VITE_URL, PRACTICE_ACCOUNT, VITE_URL } from "../support/practice.js";
import { readRunWorkbook } from "../support/run-workbook.js";

test.use({ trace: "off", screenshot: "off", video: "off" });

const NAMES = { email: "Practice email", password: "Practice password" } as const;
const CASES = [
  { tcid: "ACC-001", name: "Sign in", heading: "Dashboard" },
  { tcid: "ACC-002", name: "See customers", heading: "Customers" },
  { tcid: "ACC-003", name: "See my profile", heading: "Profile" },
] as const;

let root: string;
let store: WorkspaceStore;
let sender: RunningEditor;
let teammate: RunningEditor;

test.beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "atomy-journey-"));
  store = new WorkspaceStore(join(root, "sender.sqlite"));
  sender = await startEditor({ store });
  teammate = await startEditor({ baseUrl: "http://127.0.0.1:5998" });
});

test.afterEach(async () => {
  await Promise.all([sender.stop(), teammate.stop()]);
  store.close();
  rmSync(root, { recursive: true, force: true });
});

const target = () => sender.controller.page!;
const uuidOf = (tcid: string) => store.listCases(sender.workspaceId).find((row) => row.tcid === tcid)!.uuid;
const environmentId = (name: string) => store.environmentNamed(sender.workspaceId, name)!.id;
const definitions = () =>
  store.listCases(sender.workspaceId, {}).map(({ uuid, activeRevisionId }) => [uuid, activeRevisionId, store.history(uuid).length]);

async function fillFromNewValue(label: string, value: string, localName: string): Promise<void> {
  const { panel } = sender;
  await panel.pick(target().getByLabel(label, { exact: true }));
  await panel.click("Create saved value");
  await panel.fill("Name in your vault", localName);
  await panel.fill("Value", value);
  await panel.click("Save and fill");
  await expect(target().getByLabel(label, { exact: true })).toHaveValue(value);
}

async function openPlace(heading: string): Promise<void> {
  if (heading === "Customers") await target().getByRole("button", { name: "Customers", exact: true }).click();
  if (heading === "Profile") {
    await target().getByRole("button", { name: "Account menu" }).click();
    await target().getByRole("menuitem", { name: "Profile" }).click();
  }
  await target().getByRole("heading", { name: heading, exact: true }).waitFor();
}

async function recordCases(): Promise<void> {
  const { panel } = sender;
  for (const [index, { tcid, name, heading }] of CASES.entries()) {
    await openAt(sender, `${VITE_URL}/login`);
    await panel.press("Record");
    if (index === 0) {
      await fillFromNewValue("Email", PRACTICE_ACCOUNT.email, NAMES.email);
      await fillFromNewValue("Password", PRACTICE_ACCOUNT.password, NAMES.password);
      await target().getByRole("button", { name: "Sign in" }).click();
      await target().getByRole("heading", { name: "Dashboard" }).waitFor();
      await saveStep(sender, { instruction: "Sign in.", block: { name: "Login" } });
    } else {
      await panel.press("Expand recorder");
      await panel.click("Insert");
      await panel.waitForScreen("insert");
      const { controls } = await panel.read();
      await panel.check(controls.find((control) => control.name.startsWith("Login"))!.name);
      await panel.click("Insert");
      await target().getByRole("heading", { name: "Dashboard" }).waitFor();
      await expect.poll(() => sender.recorder.pendingOperations).toBe(1);
      await saveStep(sender);
    }
    await openPlace(heading);
    await panel.pick(target().getByRole("heading", { name: heading, exact: true }));
    await panel.click("Add check");
    await saveStep(sender, { instruction: `Check ${heading}.` });
    await panel.press("Stop");
    await publishCase(sender, name, tcid);
    await sender.controller.closeTarget();
  }
}

async function runSuite(page: Page): Promise<void> {
  await showCollection(page, "Suites");
  await page.getByRole("button", { name: "Run Smoke" }).click();
  await page.getByRole("button", { name: "Run saved revisions" }).click();
}

const finished = (name: string, count: number) =>
  expect.poll(() => store.listBatches(sender.workspaceId, environmentId(name)).filter(({ status }) => status === "finished").length, { timeout: 60_000 }).toBe(count);

test("one recorded Login serves two environments and a teammate without changing a case (ST-28.9, MVP-33)", async ({ page }) => {
  test.setTimeout(240_000);
  await recordCases();
  await openProject(page, sender);
  for (const { tcid } of CASES) await page.getByRole("checkbox", { name: `Select ${tcid}`, exact: true }).check();
  await page.getByRole("button", { name: "Save as suite" }).click();
  await page.getByLabel("Suite name").fill("Smoke");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const before = definitions();
  const suite = store.listCases(sender.workspaceId, { kind: "suite" })[0]!.uuid;
  const order = store.readActiveSuite(suite)!.entries.map(({ caseUuid }) => caseUuid);
  store.saveDraft(uuidOf("ACC-003"), "{}", store.readActive(uuidOf("ACC-003"))!.revisionId);

  await runSuite(page);
  await finished("LOCAL", 1);
  await openProject(page, sender);
  await page.getByRole("button", { name: "Environment: LOCAL", exact: true }).click();
  await page.getByRole("menuitem", { name: "Manage environments" }).click();
  await page.getByRole("button", { name: "Add environment" }).click();
  await saveEnvironment(page, { name: "SIT", url: ALT_VITE_URL }, "Add environment");
  await goBack(page);
  await selectEnvironment(page, "SIT");
  for (const { tcid } of CASES) {
    await expect(caseRow(page, tcid).getByRole("button", { name: /^Needs 2 values: / })).toBeVisible();
    expect(store.latestRun(uuidOf(tcid), environmentId("SIT"))).toBeNull();
  }

  await showCollection(page, "Suites");
  await page.getByRole("button", { name: "Run Smoke" }).click();
  const needed = page.getByRole("region", { name: "Saved values this run needs" });
  await expect(needed.getByRole("group")).toHaveCount(2);
  await needed.getByLabel("Saved value for Email").selectOption({ label: `Use ${NAMES.email} · LOCAL` });
  await needed.getByLabel("Saved value for Password").selectOption({ label: `Use ${NAMES.password} · LOCAL` });
  await needed.getByRole("button", { name: "Continue run" }).click();
  await page.getByRole("button", { name: "Run saved revisions" }).click();
  await expect(page.getByRole("group", { name: "Batch progress" })).toBeVisible({ timeout: 20_000 });
  await goBack(page);
  await selectEnvironment(page, "LOCAL");
  await finished("SIT", 1);

  for (const [name, url] of [["LOCAL", VITE_URL], ["SIT", ALT_VITE_URL]] as const) {
    const [batch, ...others] = store.listBatches(sender.workspaceId, environmentId(name));
    expect(others).toEqual([]);
    expect(batch!.rows.map(({ run }) => [run!.caseUuid, run!.outcome, run!.environmentLabel, run!.baseUrl])).toEqual(
      order.map((caseUuid) => [caseUuid, "passed", name, url]),
    );
    await openProject(page, sender);
    await selectEnvironment(page, name);
    await openNewestBatch(page);
    const results = await readBatchWorkbook((await downloadResults(page)).path);
    expect(results.cases("Ungrouped").map(([id, , , , , , , result]) => [id, result!.split(" ")[0]])).toEqual(
      CASES.map(({ tcid }) => [tcid, "Passed"]),
    );
    expect(results.everything).toContain(url);
    expect(results.everything).not.toContain(url === VITE_URL ? ALT_VITE_URL : VITE_URL);
  }
  expect(definitions()).toEqual(before);
  expect(store.readActiveSuite(suite)!.entries.map(({ caseUuid }) => caseUuid)).toEqual(order);
  expect(store.readDraft(uuidOf("ACC-003"))).not.toBeNull();

  store.discardDraft(uuidOf("ACC-003"));
  const bundle = await exportBundle(page, sender);
  const { files } = await JSZip.loadAsync(readFileSync(bundle));
  const contents = (await Promise.all(Object.values(files).map((file) => file.async("string")))).join("\n");
  expect(JSON.parse(await files["manifest.json"]!.async("string")).environments).toEqual([
    { name: "LOCAL", baseUrl: VITE_URL, sites: [] },
    { name: "SIT", baseUrl: ALT_VITE_URL, sites: [] },
  ]);
  for (const secret of [...Object.values(PRACTICE_ACCOUNT), ...Object.values(NAMES), environmentId("LOCAL"), environmentId("SIT")]) {
    expect(contents).not.toContain(secret);
  }

  const theirs = () => teammate.store.listEnvironments(teammate.workspaceId).map(({ name, baseUrl, reviewed }) => [name, baseUrl, reviewed]);
  const kept = teammate.environmentId;
  await openBundle(page, teammate, bundle);
  await reviewChanges(page);
  const notes = page.getByRole("group", { name: "Environments" });
  await expect(notes).toContainText(`LOCAL stays at http://127.0.0.1:5998. The bundle has ${VITE_URL}.`);
  await expect(notes).toContainText(`SIT will be added at ${ALT_VITE_URL}. Atomy asks you to check it before first use.`);
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  expect(theirs()).toEqual([["LOCAL", "http://127.0.0.1:5998", true]]);
  expect(teammate.store.listCases(teammate.workspaceId, {})).toEqual([]);

  await openBundle(page, teammate, bundle);
  await reviewChanges(page);
  await confirmImport(page, "4 added, 1 environment added.");
  expect(theirs()).toEqual([["LOCAL", "http://127.0.0.1:5998", true], ["SIT", ALT_VITE_URL, false]]);
  expect(teammate.environmentId).toBe(kept);
  expect(teammate.controller.page).toBeNull();
  expect(teammate.store.project(teammate.workspaceId).listValues()).toEqual([]);
  await openBundle(page, teammate, bundle);
  await expect(page.getByText("Everything in this bundle is already here.")).toBeVisible();
  expect(theirs()).toHaveLength(2);

  await openProject(page, teammate);
  await selectEnvironment(page, "SIT");
  await runCase(page, "ACC-001");
  const check = page.getByRole("dialog", { name: "Check SIT before first use" });
  await expect(check.getByLabel("Base URL")).toHaveValue(ALT_VITE_URL);
  await check.getByRole("button", { name: "Use this environment" }).click();
  const approval = page.getByRole("dialog", { name: "Run imported case ACC-001?" });
  await expect(approval).toContainText(`It will run against ${ALT_VITE_URL}`);
  await approval.getByRole("button", { name: "Approve and run" }).click();
  await saveNeededValue(page, "Email", PRACTICE_ACCOUNT.email, "Their email");
  await saveNeededValue(page, "Password", PRACTICE_ACCOUNT.password, "Their password");
  await neededValues(page).getByRole("button", { name: "Continue run" }).click();
  await expectOutcome(page, "Passed");
  const single = await readRunWorkbook((await downloadRun(page)).path);
  expect(single.details).toContainEqual(expect.arrayContaining(["Site", ALT_VITE_URL]));
  await goBack(page);
  await expandCase(page, "ACC-001");
  await expect(page.getByRole("region", { name: "Last run for ACC-001" })).toBeVisible();
});
