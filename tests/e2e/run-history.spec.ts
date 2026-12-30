import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { WorkspaceStore } from "@atomy/backend";
import type { Step } from "@atomy/core";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { startEditor, type RunningEditor } from "../support/editor.js";
import {
  caseRow,
  downloadResults,
  downloadRun,
  editCase,
  expandCase,
  expectOutcome,
  goBack,
  openNewestBatch,
  openProject,
  openTool,
  runCase,
  seedCase,
  stepAction,
  stepRows,
} from "../support/manager.js";
import { PRACTICE_ACCOUNT, VITE_URL } from "../support/practice.js";
import { loginCase } from "../support/cases.js";
import { readBatchWorkbook } from "../support/batch-workbook.js";
import { readRunWorkbook } from "../support/run-workbook.js";
import { useEnvironment } from "../support/environments.js";

const CLI = resolve(process.cwd(), "packages/backend/dist/cli.js");

let editor: RunningEditor;
let root: string;
let file: string;
let store: WorkspaceStore;
let caseUuid: string;

function signedInValues(): void {
  editor.recorder.setCredentials({ username: PRACTICE_ACCOUNT.email, password: PRACTICE_ACCOUNT.password });
  useEnvironment(store, editor.workspaceId, `${VITE_URL}/login`);
}

async function openCaseHistory(page: Page, tcid: string): Promise<void> {
  await (await expandCase(page, tcid)).getByRole("button", { name: "Run history", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Run history" })).toBeVisible();
}

test.beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "atomy-runhistory-"));
  file = join(root, "workspace.sqlite");
  store = new WorkspaceStore(file);
  const workspace = store.listWorkspaces()[0] ?? store.createWorkspace("Practice");
  caseUuid = store.createCase(workspace.id, "LOGIN-001", "Successful login");
  let expected: string | null = null;
  for (const name of ["v1", "v2", "v3", "v4"]) {
    expected = store.saveSnapshot(
      caseUuid,
      { ...loginCase({ uuid: caseUuid, name }), uuid: caseUuid },
      { expectedActiveRevisionId: expected },
    ).revisionId;
  }
  editor = await startEditor({ store });
});

test.afterEach(async () => {
  await editor?.stop();
  store.close();
  rmSync(root, { recursive: true, force: true });
});

test.describe("run records and staleness (ST-7.4)", () => {
  test("runs v4, restores v2 as v5, restarts and reopens the v4 result as stale (AT-17)", async ({
    page,
  }) => {
    signedInValues();
    await openProject(page, editor);
    const v4 = store.getCase(caseUuid)!.activeRevisionId;
    await runCase(page, "LOGIN-001");
    await expectOutcome(page, "Passed");

    const recorded = store.listRuns(caseUuid);
    expect(recorded).toHaveLength(1);
    expect(recorded[0]?.revisionId).toBe(v4);
    expect(recorded[0]?.outcome).toBe("passed");
    expect(recorded[0]?.stale).toBe(false);
    expect(recorded[0]?.environmentLabel).not.toBe("");

    const stored = JSON.stringify(store.readRun(recorded[0]!.runId));
    expect(stored).not.toContain(PRACTICE_ACCOUNT.password);
    expect(stored).not.toContain(PRACTICE_ACCOUNT.email);

    await goBack(page);
    await caseRow(page, "LOGIN-001").getByRole("button", { name: "Details for LOGIN-001" }).click();
    await caseRow(page, "LOGIN-001").getByRole("button", { name: "Revisions" }).click();
    await page.getByRole("button", { name: "Restore v2" }).click();
    await expect.poll(() => store.history(caseUuid).length).toBe(5);

    await editor.stop();
    editor = await startEditor({ store });
    await openProject(page, editor);
    const row = caseRow(page, "LOGIN-001");
    await expect(row).toContainText("v5");
    await expect(row).toContainText("Passed · v4");

    await openCaseHistory(page, "LOGIN-001");
    await page.getByRole("button", { name: /^Open run from/ }).click();
    await expect(page.locator("#run-readonly")).toBeVisible();
    await expect(page.locator("#run-stale")).toBeVisible();
    await expectOutcome(page, "Passed");
    await expect(page.getByText(/LOGIN-001 · v4 · /)).toBeVisible();

    const results = page.getByRole("table", { name: "Run results" });
    await expect(results.getByRole("row")).toHaveCount(6);
    await expect(results).toContainText("Open /login.");
    await expect(results).toContainText("Check that the heading “Dashboard” is visible.");
  });

  test("keeps a failing run's own instructions and failure after the case is corrected", async ({
    page,
  }) => {
    const base = loginCase({ uuid: caseUuid, name: "failing" });
    const failing = {
      ...base,
      sections: [
        ...base.sections,
        {
          id: "wrong",
          name: "Wrong expectation",
          steps: [
            {
              id: "heading-text",
              kind: "assert" as const,
              enabled: true,
              target: { role: "heading", name: "Dashboard" },
              property: "text" as const,
              operator: "equals" as const,
              expected: "Dashboards",
            },
          ],
        },
      ],
    };
    store.saveSnapshot(caseUuid, failing, {
      expectedActiveRevisionId: store.getCase(caseUuid)!.activeRevisionId,
    });

    signedInValues();
    await openProject(page, editor);
    await runCase(page, "LOGIN-001");
    await expectOutcome(page, "Failed");

    const failedRun = store.listRuns(caseUuid)[0]!;
    expect(failedRun.outcome).toBe("failed");

    store.saveSnapshot(caseUuid, loginCase({ uuid: caseUuid, name: "corrected" }), {
      expectedActiveRevisionId: store.getCase(caseUuid)!.activeRevisionId,
    });

    const reopened = store.readRun(failedRun.runId)!;
    expect(reopened.outcome).toBe("failed");
    expect(reopened.stale).toBe(true);
    const failure = reopened.steps.find((step) => step.stepId === "heading-text");
    expect(failure?.status).toBe("failed");
    expect(failure?.expected).toBe("Dashboards");
    expect(failure?.observed).toBe("Dashboard");

    await goBack(page);
    await openCaseHistory(page, "LOGIN-001");
    await page.getByRole("button", { name: /^Open run from/ }).click();
    await expect(page.locator("#run-stale")).toBeVisible();
    const failedRow = page.getByRole("table", { name: "Run results" }).getByRole("row").filter({ hasText: "Failed" });
    await expect(failedRow).toContainText("Dashboards");
  });

  test("shows live progress while a run is under way", async ({ page }) => {
    signedInValues();
    await openProject(page, editor);
    await page.evaluate(() => {
      const seen: string[] = [];
      Object.assign(window, { seenProgress: seen });
      new MutationObserver(() => {
        const text = document.querySelector("#run-outcome")?.textContent ?? "";
        if (text !== "" && seen.at(-1) !== text) seen.push(text);
      }).observe(document.body, { childList: true, subtree: true, characterData: true });
    });
    await runCase(page, "LOGIN-001");
    await expectOutcome(page, "Passed");
    const seen = await page.evaluate(() => (window as unknown as { seenProgress: string[] }).seenProgress);
    expect(seen.some((text) => /^Running step \d of 5$/.test(text))).toBe(true);
    await expect(page.getByRole("table", { name: "Run results" })).toBeVisible();
  });
});

test("history filters find an earlier failure after the active revision moves (ST-17.2)", async ({
  page,
}) => {
  const caseUuid = store.createCase(editor.workspaceId, "HIST-001", "History");
  const first = store.saveSnapshot(caseUuid, {
    schemaVersion: 1,
    kind: "case",
    uuid: caseUuid,
    id: "HIST-001",
    name: "History",
    revisionId: randomUUID(),
    sections: [{ id: "main", name: "Main", steps: [] }],
  });
  const second = store.saveSnapshot(
    caseUuid,
    {
      schemaVersion: 1,
      kind: "case",
      uuid: caseUuid,
      id: "HIST-001",
      name: "History v2",
      revisionId: randomUUID(),
      sections: [{ id: "main", name: "Main", steps: [] }],
    },
    { expectedActiveRevisionId: first.revisionId },
  );

  const record = (revisionId: string, outcome: string, startedAt: string, row: string | null) =>
    store.recordRun({
      runId: randomUUID(),
      caseUuid,
      revisionId,
      tcid: "HIST-001",
      caseName: "History",
      environmentId: editor.environmentId,
      environmentLabel: "LOCAL",
      baseUrl: VITE_URL,
      startedAt,
      durationMs: 10,
      outcome,
      reason: null,
      datasetRowId: row,
      profile: "desktop",
      blockPins: [],
      steps: [],
    });

  record(first.revisionId, "failed", "2026-12-01T09:00:00.000Z", "ada");
  record(second.revisionId, "passed", "2026-12-20T09:00:00.000Z", null);

  await openProject(page, editor);
  await openCaseHistory(page, "HIST-001");
  const rows = page.getByRole("list", { name: "Past runs" }).getByRole("listitem");
  await expect(rows).toHaveCount(2);

  await page.getByLabel("Result").selectOption("failed");
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText("Row ada");
  await expect(rows.first()).toContainText("Failed · old");

  await page.getByLabel("Revision").selectOption("active");
  await expect(page.locator("#runs-empty")).toContainText("No runs to show");

  await page.getByLabel("Result").selectOption("");
  await page.getByLabel("Revision").selectOption("case");
  await page.getByLabel("On or after").fill("2026-12-15");
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText("Passed");

  expect(store.readRevision(first.revisionId)?.name).toBe("History");
  expect(store.readActive(caseUuid)?.name).toBe("History v2");
});

function seedSteps(id: string, steps: readonly Step[]): string {
  return seedCase(editor, { tcid: id, name: id, steps });
}

const OPEN: Step = { id: "open", kind: "action", enabled: true, action: "goto", value: `${VITE_URL}/login` };
const SHOWN: Step = { id: "shown", kind: "assert", enabled: true, property: "visibility", operator: "visible", target: { role: "button", name: "Sign in" } };
const NEVER: Step = { id: "never", kind: "assert", enabled: true, property: "visibility", operator: "visible", target: { role: "heading", name: "Never shown" } };

async function launchAll(page: Page): Promise<void> {
  await openProject(page, editor);
  await page.getByRole("button", { name: "Run all" }).click();
}

async function batchSettled(page: Page, status: string): Promise<void> {
  await expect.poll(() => store.listBatches(editor.workspaceId, editor.environmentId)[0]?.status, { timeout: 40_000 }).toBe(status);
  await expect(page.getByRole("group", { name: "Batch progress" })).toHaveCount(0);
}

test("reopens a repeated block failure from a saved batch and returns to it (ST-14.3, MVP-15)", async ({ page }) => {
  store.setArchived(caseUuid, true);
  editor = await startEditor({ store });
  const blockUuid = store.createBlock(editor.workspaceId, "EMPTY", "Email is empty");
  const block = store.saveBlock(blockUuid, {
    schemaVersion: 2,
    kind: "block",
    uuid: blockUuid,
    id: "EMPTY",
    name: "Email is empty",
    revisionId: randomUUID(),
    inputs: [],
    steps: [{ id: "empty", kind: "assert", enabled: true, property: "value", operator: "equals", expected: "x", target: { label: "Email" } }],
  });
  const use = (id: string): Step => ({
    id,
    kind: "block",
    enabled: true,
    occurrenceId: id,
    blockRef: { uuid: blockUuid, revisionId: block.revisionId, id: "EMPTY", name: "Email is empty", follow: "latest" },
  });
  seedSteps("A-FAIL", [
    OPEN,
    { id: "prefill", kind: "action", enabled: true, action: "fill", target: { label: "Email" }, value: "x" },
    use("first"),
    { id: "type", kind: "action", enabled: true, action: "fill", target: { label: "Email" }, value: "someone" },
    use("second"),
  ]);
  seedSteps("B-PASS", [OPEN, SHOWN]);

  await page.setViewportSize({ width: 1280, height: 720 });
  await launchAll(page);
  await batchSettled(page, "finished");
  expect(store.listBatches(editor.workspaceId, editor.environmentId)[0]!.rows.map((row) => row.run?.reason)).toEqual(["expected x, observed someone", null]);
  const rows = page.getByRole("table", { name: "Batch rows" }).getByRole("row");
  await expect(rows).toHaveCount(3);
  await page.getByLabel("Show rows").selectOption("failed");
  await expect(rows).toHaveCount(2);

  await page.getByRole("button", { name: "Open result A-FAIL" }).click();
  await expect(page.locator("#run-readonly")).toBeVisible();
  await expect(page.getByText(/A-FAIL · v1 · /)).toBeVisible();
  const results = page.getByRole("table", { name: "Run results" });
  const failedRow = results.getByRole("row").filter({ hasText: "Failed" });
  await expect(failedRow).toHaveCount(1);
  await expect(failedRow).toContainText("someone");
  const edit = page.getByRole("button", { name: "Edit failing step" });
  await expect(edit).toBeInViewport();
  await expect(failedRow).toBeInViewport();
  await edit.click();
  await expect(page.locator("#block-child-owner")).toContainText("Email is empty");
  await expect(page.locator("#selected-step-id")).toHaveAttribute("data-step-id", /second\/empty$/);

  await page.getByRole("button", { name: "Back to the result" }).click();
  await expect(page.locator("#run-readonly")).toBeVisible();
  await page.getByRole("button", { name: "Back to all results" }).click();
  await expect(page.getByRole("button", { name: "Open result A-FAIL" })).toBeFocused();
  await expect(page.getByLabel("Show rows")).toHaveValue("failed");

  const cli = spawnSync(process.execPath, [CLI, "run", "--workspace", file, "--case", "A-FAIL", "--environment", "LOCAL", "--json"], { encoding: "utf8" });
  expect(JSON.parse(cli.stdout)).toMatchObject({ outcome: "failed", counts: { failed: 1, passed: 0 } });
  await page.reload();
  await expect(page.getByRole("region", { name: "Batch result" })).toContainText("Rows: 1 Failed · 1 Passed");
  await expect(rows).toHaveCount(3);
});

test("cancels a running batch and keeps it with its project (ST-14.2, MVP-15)", async ({ page }) => {
  store.setArchived(caseUuid, true);
  editor = await startEditor({ store });
  store.createWorkspace("Elsewhere");
  seedSteps("A-PASS", [OPEN, SHOWN]);
  seedSteps("B-SLOW", [OPEN, NEVER]);
  seedSteps("C-SLOW", [OPEN, NEVER]);
  seedSteps("D-SLOW", [OPEN, NEVER]);
  seedSteps("E-QUEUED", [OPEN, SHOWN]);

  await launchAll(page);
  const progress = page.getByRole("group", { name: "Batch progress" });
  await expect(progress).toContainText("Running B-SLOW, step 2 of 2", { timeout: 20_000 });
  await expect(progress).toContainText("1 of 5 cases");
  await expect(page.getByRole("button", { name: "Export results" })).toHaveCount(0);
  await page.getByRole("button", { name: "Open result A-PASS" }).click();
  await expectOutcome(page, "Passed");
  await expect.poll(() => store.listBatches(editor.workspaceId, editor.environmentId)[0]?.rows.filter((row) => row.state === "completed").length, { timeout: 20_000 }).toBe(2);
  await expectOutcome(page, "Passed");
  await page.getByRole("button", { name: "Back to all results" }).click();
  await expect(progress).toContainText(/Running [CD]-SLOW/);

  await goBack(page);
  await goBack(page);
  await page.getByRole("button", { name: "Open Elsewhere" }).click({ timeout: 5_000 });
  await expect(page.getByRole("heading", { name: "Elsewhere", level: 1 })).toBeVisible();
  await openTool(page, "Run history");
  await expect(page.getByText("No runs of several cases yet")).toBeVisible();
  await goBack(page);
  await goBack(page);
  await page.getByRole("button", { name: "Open Practice" }).click();
  await openNewestBatch(page);
  await expect(progress).toContainText(/Running [CD]-SLOW, step 2 of 2/);
  await progress.getByRole("button", { name: "Cancel run" }).click();
  await expect(progress).toHaveCount(0);

  const rows = page.getByRole("table", { name: "Batch rows" });
  await expect(rows.getByRole("row").filter({ hasText: "A-PASS" })).toContainText("Passed");
  await expect(rows.getByRole("row").filter({ has: page.getByText("Cancelled", { exact: true }) })).toContainText("-SLOW");
  await expect(rows.getByRole("row").filter({ hasText: "E-QUEUED" })).toContainText("Not executed");
  const workbook = await readBatchWorkbook((await downloadResults(page)).path);
  const results = workbook.cases("Ungrouped");
  expect(results.map(([id]) => id)).toEqual(["A-PASS", "B-SLOW", "C-SLOW", "D-SLOW", "E-QUEUED"]);
  expect(results[4]![7]).toMatch(/^Not executed/);
  expect(store.listWorkspaces().flatMap((project) => store.listBatches(project.id, editor.environmentId))).toHaveLength(1);
});

test("a single run keeps its project until it is finished or cancelled (ST-22.3)", async ({ page }) => {
  editor = await startEditor({ store });
  store.createWorkspace("Elsewhere");
  const paused = seedSteps("PAUSED", [OPEN, { ...SHOWN, pauseBefore: true }, NEVER]);

  await openProject(page, editor);
  await editCase(page, "PAUSED");
  await stepRows(page).nth(1).click();
  await stepAction(page, "Run to here");
  await page.locator("#run-range").click();
  await expect(page.locator("#run-paused-step")).toBeVisible({ timeout: 20_000 });
  await goBack(page);
  await goBack(page);
  await goBack(page);
  await page.getByRole("button", { name: "Open Elsewhere" }).click({ timeout: 5_000 });
  await expect(page.getByRole("alert")).toContainText("Finish or cancel the run before switching project.");
  await expect(page.getByRole("heading", { name: "Projects", level: 1 })).toBeVisible();

  await page.getByRole("button", { name: "Open Practice" }).click();
  await expect(page.getByRole("button", { name: "Run PAUSED", exact: true })).toBeDisabled();
  await page.getByRole("button", { name: "Cancel run" }).click({ timeout: 5_000 });
  await expect.poll(() => store.listRuns(paused)[0]?.outcome).toBe("cancelled");
  await goBack(page);
  await page.getByRole("button", { name: "Open Elsewhere" }).click({ timeout: 5_000 });
  await expect(page.getByRole("heading", { name: "Elsewhere", level: 1 })).toBeVisible();
});

test("explains a batch whose process was killed and never resubmits it (ST-14.2)", async ({ page }) => {
  store.setArchived(caseUuid, true);
  editor = await startEditor({ store });
  const queued = seedSteps("A-QUEUED", [OPEN, SHOWN]);
  const slow = seedSteps("B-SLOW", [OPEN, NEVER]);
  store.saveSelectionSuite(editor.workspaceId, { name: "Interrupted", caseUuids: [slow, queued] });
  const suiteId = store.listCases(editor.workspaceId, { kind: "suite" })[0]!.tcid;
  const other = store.createWorkspace("Untouched").id;
  const child = spawn(process.execPath, [CLI, "run", "--workspace", file, "--project", "Practice", "--suite", suiteId, "--environment", "LOCAL"]);
  await expect
    .poll(() => store.listBatches(editor.workspaceId, editor.environmentId)[0]?.rows[0]?.state, { timeout: 30_000 })
    .toBe("active");
  const exited = new Promise((done) => child.once("exit", done));
  child.kill("SIGKILL");
  await exited;
  await editor.stop();
  editor = await startEditor({ store });

  await openProject(page, editor);
  await openTool(page, "Run history");
  const batches = page.getByRole("list", { name: "Saved batches" });
  await expect(batches.getByRole("listitem")).toHaveCount(1);
  await expect(batches).toContainText("Blocked · interrupted");
  await batches.getByRole("button").click();
  const rows = page.getByRole("table", { name: "Batch rows" }).getByRole("row");
  await expect(rows.filter({ hasText: "B-SLOW" })).toContainText("Blocked");
  await expect(rows.filter({ hasText: "A-QUEUED" })).toContainText("Not executed");
  await goBack(page);
  await goBack(page);

  await openCaseHistory(page, "B-SLOW");
  await expect(page.getByRole("list", { name: "Past runs" })).toContainText("Blocked");
  await page.getByRole("button", { name: /^Open run from/ }).click();
  await expect(page.locator("#run-reason")).toContainText("Start a new run");
  expect(store.listRuns(slow)).toHaveLength(1);
  expect(store.listBatches(editor.workspaceId, editor.environmentId)).toHaveLength(1);
  expect(store.listBatches(other, editor.environmentId)).toHaveLength(0);
});

for (const { name, order } of [
  { name: "the only row", order: ["slow"] },
  { name: "the last row", order: ["quick", "slow"] },
  { name: "a middle row", order: ["quick", "slow", "queued"] },
] as const) {
  test(`cancelling ${name} agrees in the store, UI, report and CLI after a restart (ST-22.4)`, async ({ page }) => {
    store.setArchived(caseUuid, true);
    editor = await startEditor({ store });
    for (const [index, kind] of order.entries()) {
      seedSteps(`${"ABC"[index]}-${kind.toUpperCase()}`, [OPEN, kind === "slow" ? NEVER : SHOWN]);
    }
    const wording = { quick: "Passed", slow: "Cancelled", queued: "Not executed" };
    const queuedReason = "The batch was cancelled before this row started.";

    await launchAll(page);
    const progress = page.getByRole("group", { name: "Batch progress" });
    await expect(progress).toContainText("-SLOW, step 2 of 2", { timeout: 30_000 });
    await progress.getByRole("button", { name: "Cancel run" }).click();
    await expect(progress).toHaveCount(0);
    await editor.stop();
    editor = await startEditor({ store });

    const batch = store.listBatches(editor.workspaceId, editor.environmentId)[0]!;
    expect([batch.status, batch.cancelledDispatch]).toEqual(["cancelled", true]);
    expect(batch.rows.map((row) => row.run?.outcome)).toEqual(order.map((kind) => ({ quick: "passed", slow: "cancelled", queued: "not-executed" })[kind]));

    await openProject(page, editor);
    if (order.length === 1) {
      await openCaseHistory(page, "A-SLOW");
      await page.getByRole("button", { name: /^Open run from/ }).click();
      await expectOutcome(page, wording.slow);
    } else {
      await openTool(page, "Run history");
      const saved = page.getByRole("list", { name: "Saved batches" }).getByRole("listitem");
      await expect(saved).toHaveCount(1);
      await expect(saved).toContainText("Cancelled");
      await saved.getByRole("button").click();
      const rows = page.getByRole("table", { name: "Batch rows" }).getByRole("row");
      for (const [index, kind] of order.entries()) {
        await expect(rows.nth(index + 1)).toContainText(wording[kind]);
        if (kind === "queued") await expect(rows.nth(index + 1)).toContainText(queuedReason);
      }
      await rows.nth(order.length).getByRole("button", { name: /^Open result/ }).click();
    }
    const last = order.at(-1)!;
    const results = (await readRunWorkbook((await downloadRun(page)).path)).summary[7];
    expect(results).toContain(wording[last]);
    if (last === "queued") expect(results).toContain(queuedReason);
    for (const [index, kind] of order.entries()) {
      const cli = spawnSync(process.execPath, [CLI, "render", "--workspace", file, "--run", batch.rows[index]!.run!.runId, "--out", join(root, `cli-${index}`), "--json"], { encoding: "utf8" });
      expect(cli.status, cli.stdout + cli.stderr).toBe(kind === "quick" ? 0 : 2);
      const { workbook } = JSON.parse(cli.stdout) as { workbook: string };
      expect((await readRunWorkbook(workbook)).summary[7]).toContain(wording[kind]);
    }
  });
}

test.describe("the last run inside a case's accordion (ST-27.1, MVP-15)", () => {
  const TITLE: Step = {
    id: "title", kind: "assert", enabled: true, property: "text", operator: "equals", expected: "Sign in",
    target: { role: "heading", name: "Sign in" }, screenshot: { area: "viewport" },
  };
  const WRONG: Step = { ...TITLE, id: "wrong", expected: "Dashboard" };
  const lastRun = (page: Page, tcid: string) => page.getByRole("region", { name: `Last run for ${tcid}`, exact: true });
  const steps = (page: Page, tcid: string) => lastRun(page, tcid).locator("tbody tr");
  const showing = (page: Page, tcid: string) => page.getByRole("button", { name: `Details for ${tcid}`, exact: true });

  test("shows every step, opens only pictures in a dialog and keeps the page as it was", async ({ page }) => {
    const blockUuid = store.createBlock(editor.workspaceId, "FORM", "Enter an email");
    const block = {
      schemaVersion: 2 as const, kind: "block" as const, uuid: blockUuid, id: "FORM", name: "Enter an email", inputs: [],
      steps: [
        { id: "fill", kind: "action", enabled: true, action: "fill", target: { label: "Email" }, value: "first@example.test" },
        { id: "kept", kind: "assert", enabled: true, property: "value", operator: "equals", expected: "first@example.test", target: { label: "Email" } },
      ] as Step[],
    };
    const saved = store.saveBlock(blockUuid, { ...block, revisionId: randomUUID() });
    const use = (id: string): Step => ({
      id, kind: "block", enabled: true, occurrenceId: id,
      blockRef: { uuid: blockUuid, revisionId: saved.revisionId, id: "FORM", name: "Enter an email", follow: "latest" },
    });
    seedSteps("A-FAIL", [OPEN, TITLE, use("one"), use("two"), WRONG, { ...SHOWN, id: "later" }]);
    const passing = seedSteps("B-PASS", [OPEN, TITLE]);
    seedSteps("C-NEVER", [OPEN, SHOWN]);
    store.setArchived(caseUuid, true);
    await page.setViewportSize({ width: 1280, height: 720 });
    await openProject(page, editor);
    for (const [tcid, outcome] of [["A-FAIL", "Failed"], ["B-PASS", "Passed"]] as const) {
      await runCase(page, tcid);
      await expectOutcome(page, outcome);
      await goBack(page);
    }
    const runs = store.findRuns(editor.workspaceId).length;

    await page.getByRole("searchbox", { name: "Search cases" }).fill("-");
    await page.getByRole("checkbox", { name: "Select B-PASS" }).check();
    const address = page.url();
    await showing(page, "A-FAIL").focus();
    await page.keyboard.press("Enter");
    await expect(steps(page, "A-FAIL")).toHaveCount(8);
    await expect(lastRun(page, "A-FAIL")).toContainText("Failed at step 5: Check that the heading “Sign in” reads “Dashboard”.");
    await expect(lastRun(page, "A-FAIL")).toContainText(/v1 · /);
    await expect(steps(page, "A-FAIL").filter({ hasText: "Enter “first@example.test”" })).toHaveCount(2);
    await expect(steps(page, "A-FAIL").nth(6)).toContainText(/Failed.*Dashboard.*Sign in/);
    await expect(steps(page, "A-FAIL").nth(7)).toContainText("Not executed");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(showing(page, "A-FAIL")).toBeFocused();

    const picture = lastRun(page, "A-FAIL").getByRole("button", { name: /^View screenshot/ }).last();
    await picture.focus();
    const scroll = await page.evaluate(() => window.scrollY);
    await page.keyboard.press("Enter");
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(picture).toBeFocused();
    expect(await page.evaluate(() => window.scrollY)).toBe(scroll);

    const pill = caseRow(page, "A-FAIL").locator(".row").getByRole("button", { name: "Failed" });
    await pill.click();
    await expect(page.getByRole("tooltip")).toContainText("Failed at step 5");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect(page.url()).toBe(address);

    store.saveBlock(blockUuid, {
      ...block,
      revisionId: randomUUID(),
      steps: [{ ...block.steps[0]!, value: "second@example.test" } as Step],
    });
    const active = store.readActive(passing)!;
    store.saveSnapshot(passing, { ...active, revisionId: randomUUID(), sections: [{ ...active.sections[0]!, steps: [OPEN, SHOWN] }] });
    for (const path of store.latestRun(passing, editor.environmentId)!.steps.flatMap((step) => step.evidencePath ?? [])) rmSync(path);
    await page.reload();
    await expandCase(page, "A-FAIL");
    await expect(steps(page, "A-FAIL")).toHaveCount(8);
    await expect(lastRun(page, "A-FAIL")).not.toContainText("second@example.test");
    await expandCase(page, "B-PASS");
    await expect(caseRow(page, "B-PASS").locator(".row")).toContainText(/Ready · v2.*Passed · v1/);
    await expect(steps(page, "B-PASS").last()).toContainText("Expired or removed");
    await (await expandCase(page, "C-NEVER")).getByText("No runs yet.").waitFor();
    expect(store.findRuns(editor.workspaceId)).toHaveLength(runs);
  });

  test("never shows another case's result while switching quickly or after the run is gone", async ({ page }) => {
    const first = seedSteps("FIRST", [OPEN]);
    const second = seedSteps("SECOND", [OPEN]);
    const record = (uuid: string, tcid: string): string => {
      const runId = randomUUID();
      store.recordRun({
        runId, caseUuid: uuid, revisionId: store.getCase(uuid)!.activeRevisionId!, tcid, caseName: tcid,
        environmentId: editor.environmentId, environmentLabel: "LOCAL", baseUrl: VITE_URL, startedAt: new Date().toISOString(), durationMs: 1,
        outcome: "blocked", reason: `${tcid} could not start`, datasetRowId: null, profile: null, blockPins: [],
        steps: [{ stepId: "open", occurrence: `${tcid}/open`, instruction: `Open ${tcid}.`, status: "unexecuted", durationMs: 0 }],
      });
      return runId;
    };
    record(first, "FIRST");
    const gone = record(second, "SECOND");
    const held: (() => void)[] = [];
    let holding = true;
    await page.routeWebSocket(/.*/, (socket) => {
      const real = socket.connectToServer();
      real.onMessage((message) => {
        const send = () => socket.send(message);
        if (holding && String(message).includes('"run-details"')) held.push(send);
        else send();
      });
    });
    await openProject(page, editor);
    await showing(page, "FIRST").click();
    await expect(lastRun(page, "FIRST")).toContainText("FIRST could not start");
    await expect.poll(() => held.length).toBe(1);
    await showing(page, "SECOND").click();
    await expect.poll(() => held.length).toBe(2);
    holding = false;
    for (const send of held.reverse()) send();
    await expect(steps(page, "SECOND")).toHaveText([/Open SECOND\./]);
    await expect(page.getByText("Open FIRST.")).toHaveCount(0);

    await showing(page, "SECOND").click();
    store.deleteRun(gone);
    await showing(page, "SECOND").click();
    await expect(lastRun(page, "SECOND")).toContainText("The details of this run are no longer available.");
  });
});
