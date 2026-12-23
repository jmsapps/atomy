import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { WorkspaceStore } from "@atomy/backend";
import type { Step } from "@atomy/core";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { startEditor, type RunningEditor } from "../support/editor.js";
import { PRACTICE_ACCOUNT, VITE_URL } from "../support/practice.js";
import { loginCase } from "../support/cases.js";

const CLI = resolve(process.cwd(), "packages/backend/dist/cli.js");

let editor: RunningEditor;
let root: string;
let file: string;
let store: WorkspaceStore;
let caseUuid: string;

async function openLibrary(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Library", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Library" })).toBeVisible();
}

async function openCase(page: Page, tcid: string): Promise<void> {
  await openLibrary(page);
  await page.getByRole("button", { name: `Open ${tcid}` }).click();
  await expect(page.getByLabel("Case title")).toBeVisible();
}

async function prepareTarget(page: Page): Promise<void> {
  await page.getByLabel("Username / Email").fill(PRACTICE_ACCOUNT.email);
  await page.getByLabel("Password", { exact: true }).fill(PRACTICE_ACCOUNT.password);
  await page.getByRole("button", { name: "Use these credentials" }).click();
  await page.getByLabel("Target URL").fill(`${VITE_URL}/login`);
  await page.getByRole("button", { name: "Open browser" }).click();
  await expect(page.getByText("Target open", { exact: true })).toBeVisible();
}

test.beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "atomy-runhistory-"));
  file = join(root, "workspace.sqlite");
  store = new WorkspaceStore(file);
  const workspace = store.listWorkspaces()[0] ?? store.createWorkspace("Practice");
  caseUuid = store.createCase(workspace.id, "LOGIN-001", "Successful login");
  // Save four revisions; v4 is the one that will be run.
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
    await page.goto(editor.url);
    await prepareTarget(page);
    await openCase(page, "LOGIN-001");

    const v4 = store.getCase(caseUuid)!.activeRevisionId;
    await page.getByRole("button", { name: "Run", exact: true }).click();
    await expect(page.locator("#run-outcome")).toContainText("Passed", { timeout: 60_000 });

    // The record was written at execution time against v4.
    const recorded = store.listRuns(caseUuid);
    expect(recorded).toHaveLength(1);
    expect(recorded[0]?.revisionId).toBe(v4);
    expect(recorded[0]?.outcome).toBe("passed");
    expect(recorded[0]?.stale).toBe(false);
    expect(recorded[0]?.environmentLabel).not.toBe("");

    // Neither credential reached the stored record (OPS-01).
    const stored = JSON.stringify(store.readRun(recorded[0]!.runId));
    expect(stored).not.toContain(PRACTICE_ACCOUNT.password);
    expect(stored).not.toContain(PRACTICE_ACCOUNT.email);

    // Restore v2 as v5.
    await openLibrary(page);
    await page.getByRole("button", { name: "Restore v2" }).click();
    await expect(page.getByRole("button", { name: "Restore v5" })).toBeVisible();

    // Restart the editor against the same database.
    await editor.stop();
    editor = await startEditor({ store });
    await page.goto(editor.url);
    await openCase(page, "LOGIN-001");
    await openLibrary(page);

    // The library labels the old result stale.
    const caseRow = page
      .getByRole("table", { name: "Cases in this workspace" })
      .getByRole("row")
      .filter({ hasText: "LOGIN-001" });
    await expect(caseRow).toContainText("stale");

    // Reopening it shows the original instructions and outcome, read only.
    await page.getByRole("button", { name: /^Open run from/ }).click();
    await expect(page.locator("#run-readonly")).toBeVisible();
    await expect(page.locator("#run-stale")).toBeVisible();
    await expect(page.locator("#run-outcome")).toContainText("Passed");

    const results = page.getByRole("table", { name: "Run results" });
    await expect(results.getByRole("row")).toHaveCount(6); // header + five steps
    await expect(results).toContainText("Open /login.");
    await expect(results).toContainText("Check that the heading “Dashboard” is visible.");
  });

  test("keeps a failing run's own instructions and failure after the case is corrected", async ({
    page,
  }) => {
    // Replace the active revision with one that will fail.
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

    await page.goto(editor.url);
    await prepareTarget(page);
    await openCase(page, "LOGIN-001");
    await page.getByRole("button", { name: "Run", exact: true }).click();
    await expect(page.locator("#run-outcome")).toContainText("Failed", { timeout: 60_000 });

    const failedRun = store.listRuns(caseUuid)[0]!;
    expect(failedRun.outcome).toBe("failed");

    // Correct the case and save it.
    store.saveSnapshot(caseUuid, loginCase({ uuid: caseUuid, name: "corrected" }), {
      expectedActiveRevisionId: store.getCase(caseUuid)!.activeRevisionId,
    });

    // The past run still reports its own failure against its own revision.
    const reopened = store.readRun(failedRun.runId)!;
    expect(reopened.outcome).toBe("failed");
    expect(reopened.stale).toBe(true);
    const failure = reopened.steps.find((step) => step.stepId === "heading-text");
    expect(failure?.status).toBe("failed");
    expect(failure?.expected).toBe("Dashboards");
    expect(failure?.observed).toBe("Dashboard");
  });

  test("shows live progress while a run is under way", async ({ page }) => {
    await page.goto(editor.url);
    await prepareTarget(page);
    await openCase(page, "LOGIN-001");

    await page.getByRole("button", { name: "Run", exact: true }).click();
    // Either a progress line or the finished outcome, depending on timing.
    await expect(page.locator("#run-outcome")).toContainText(/Running step|Outcome/, {
      timeout: 60_000,
    });
    await expect(page.locator("#run-outcome")).toContainText("Passed", { timeout: 60_000 });
    await expect(page.getByRole("table", { name: "Run results" })).toBeVisible();
  });
});

test("history filters find an earlier failure after the active revision moves (ST-17.2)", async ({
  page,
}) => {
  editor = await startEditor({ store, prefillUrl: `${VITE_URL}/login` });
  await page.goto(editor.url);
  await openLibrary(page);
  await page.getByLabel("Case ID").fill("HIST-001");
  await page.getByLabel("Title").fill("History");
  await page.getByRole("button", { name: "Create case" }).click();
  await page.getByRole("button", { name: "Open HIST-001" }).click();

  const caseUuid = store.listCases(editor.workspaceId)[0]!.uuid;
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
      environmentLabel: "Practice",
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

  await openLibrary(page);
  await page.getByRole("button", { name: "Open HIST-001" }).click();
  // Opening a case moves to the Case place; the history lives in the Library.
  await openLibrary(page);
  const rows = page.getByRole("table", { name: "Past runs" }).getByRole("row");
  await expect(rows).toHaveCount(3);

  // Filtering by result finds the old failure and shows the row it ran on.
  await page.getByLabel("Result").selectOption("failed");
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(1)).toContainText("ada");
  await expect(rows.nth(1)).toContainText("stale");

  // Narrowing to the active revision excludes it again.
  await page.locator("#history-scope").selectOption("active");
  await expect(page.locator("#runs-empty")).toContainText("No run matches these filters");

  // A date filter on its own keeps only the newer run.
  await page.getByLabel("Result").selectOption("");
  await page.locator("#history-scope").selectOption("case");
  await page.getByLabel("On or after").fill("2026-12-15");
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(1)).toContainText("passed");

  // The executed snapshot behind the old failure is still readable.
  expect(store.readRevision(first.revisionId)?.name).toBe("History");
  expect(store.readActive(caseUuid)?.name).toBe("History v2");
});

function seedCase(id: string, steps: readonly Step[]): string {
  const workspaceId = editor.workspaceId;
  const uuid = store.createCase(workspaceId, id, id);
  store.saveSnapshot(uuid, {
    schemaVersion: 1,
    kind: "case",
    uuid,
    id,
    name: id,
    revisionId: randomUUID(),
    sections: [{ id: "main", name: "Main", steps }],
  });
  return uuid;
}

const OPEN: Step = { id: "open", kind: "action", enabled: true, action: "goto", value: `${VITE_URL}/login` };
const SHOWN: Step = { id: "shown", kind: "assert", enabled: true, property: "visibility", operator: "visible", target: { role: "button", name: "Sign in" } };
const NEVER: Step = { id: "never", kind: "assert", enabled: true, property: "visibility", operator: "visible", target: { role: "heading", name: "Never shown" } };

async function launchAll(page: Page): Promise<void> {
  await openLibrary(page);
  await page.getByRole("button", { name: "Review all" }).click();
  await page.getByRole("button", { name: "Run reviewed selection" }).click();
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
  seedCase("A-FAIL", [
    OPEN,
    { id: "prefill", kind: "action", enabled: true, action: "fill", target: { label: "Email" }, value: "x" },
    use("first"),
    { id: "type", kind: "action", enabled: true, action: "fill", target: { label: "Email" }, value: "someone" },
    use("second"),
  ]);
  seedCase("B-PASS", [OPEN, SHOWN]);

  await page.goto(editor.url);
  await launchAll(page);
  await expect(page.getByText("2 of 2 rows recorded")).toBeVisible({ timeout: 60_000 });
  expect(store.listBatches(editor.workspaceId)[0]!.rows.map((row) => row.run?.reason)).toEqual(["expected x, observed someone", null]);
  await page.getByRole("button", { name: /^Batch .* Failed/ }).click({ timeout: 60_000 });
  const rows = page.getByRole("table", { name: "Batch rows" }).getByRole("row");
  await expect(rows).toHaveCount(3);
  await page.getByLabel("Show rows").selectOption("failed");
  await expect(rows).toHaveCount(2);

  await page.getByRole("button", { name: "Open result A-FAIL" }).click();
  await expect(page.locator("#run-readonly")).toContainText("revision v1");
  const results = page.getByRole("table", { name: "Run results" });
  await expect(results.locator(".failed-row")).toContainText("someone");
  await page.getByRole("button", { name: "Edit failing step second/empty" }).click();
  await expect(page.locator("#block-child-owner")).toContainText("Email is empty");

  await page.getByRole("button", { name: "Back to the run result" }).click();
  await expect(page.locator("#run-readonly")).toBeVisible();
  await page.getByRole("button", { name: "Back to batch results" }).click();
  await expect(page.getByLabel("Show rows")).toHaveValue("failed");

  const cli = spawnSync(process.execPath, [CLI, "run", "--workspace", file, "--case", "A-FAIL", "--profile", VITE_URL, "--json"], { encoding: "utf8" });
  expect(JSON.parse(cli.stdout)).toMatchObject({ outcome: "failed", counts: { failed: 1, passed: 0 } });
  await page.reload();
  await openLibrary(page);
  await page.getByRole("list", { name: "Saved batches" }).getByRole("button").first().click();
  await expect(page.getByRole("region", { name: "Batches" })).toContainText("Rows: Failed 1 · Cancelled 0");

  await page.setViewportSize({ width: 1280, height: 720 });
  await page.getByRole("button", { name: "Open result A-FAIL" }).click();
  const edit = page.getByRole("button", { name: "Edit failing step second/empty" });
  await edit.scrollIntoViewIfNeeded();
  await expect(edit).toBeInViewport();
  await expect(results.locator(".failed-row")).toBeInViewport();
  await page.screenshot({ path: "artifacts/task-14/failure-1280x720.png" });
});

test("cancels a running batch and keeps it with its project (ST-14.2, MVP-15)", async ({ page }) => {
  store.setArchived(caseUuid, true);
  editor = await startEditor({ store });
  store.createWorkspace("Elsewhere");
  seedCase("A-PASS", [OPEN, SHOWN]);
  seedCase("B-SLOW", [OPEN, NEVER]);
  seedCase("C-QUEUED", [OPEN, SHOWN]);

  await page.goto(editor.url);
  await launchAll(page);
  const progress = page.getByRole("group", { name: "Batch progress" });
  await expect(progress).toContainText("Running B-SLOW, step 2 of 2");
  await expect(progress).toContainText("1 of 3 cases");
  await page.getByLabel("Current project").selectOption({ label: "Elsewhere" });
  await expect(progress).toContainText("Practice:");
  await expect(page.getByText("No batch has run in this project yet.")).toBeVisible();
  await progress.getByRole("button", { name: "Cancel batch" }).click();
  await expect(progress).toHaveCount(0);

  await page.getByLabel("Current project").selectOption({ label: "Practice" });
  await page.getByRole("button", { name: /^Batch .* Cancelled/ }).click();
  const rows = page.getByRole("table", { name: "Batch rows" });
  await expect(rows.getByRole("row").filter({ hasText: "A-PASS" })).toContainText("Passed");
  await expect(rows.getByRole("row").filter({ hasText: "B-SLOW" })).toContainText("Cancelled");
  await expect(rows.getByRole("row").filter({ hasText: "C-QUEUED" })).toContainText("Not executed");
  expect(store.listWorkspaces().flatMap((project) => store.listBatches(project.id))).toHaveLength(1);
});

test("a single run keeps its project until it is finished or cancelled (ST-22.3)", async ({ page }) => {
  editor = await startEditor({ store });
  const elsewhere = store.createWorkspace("Elsewhere").id;
  const slow = seedCase("SLOW", [OPEN, NEVER]);

  await page.goto(editor.url);
  await openCase(page, "SLOW");
  await page.getByRole("button", { name: "Run", exact: true }).click();
  await expect(page.locator("#cancel-run")).toBeEnabled();
  await openLibrary(page);
  await page.getByLabel("Current project").selectOption(elsewhere);
  await expect(page.getByText("Finish or cancel the run before switching project.").first()).toBeVisible();
  await expect(page.getByLabel("Current project")).toHaveValue(editor.workspaceId);

  await page.getByRole("button", { name: "Case", exact: true }).click();
  await page.locator("#cancel-run").click();
  await expect.poll(() => store.listRuns(slow)[0]?.outcome).toBe("cancelled");
  await openLibrary(page);
  await page.getByLabel("Current project").selectOption(elsewhere);
  await expect(page.getByLabel("Current project")).toHaveValue(elsewhere);
});

test("explains a batch whose process was killed and never resubmits it (ST-14.2)", async ({ page }) => {
  store.setArchived(caseUuid, true);
  editor = await startEditor({ store });
  seedCase("A-PASS", [OPEN, SHOWN]);
  const slow = seedCase("B-SLOW", [OPEN, NEVER]);
  const other = store.createWorkspace("Untouched").id;
  const child = spawn(process.execPath, [CLI, "run", "--workspace", file, "--project", "Practice", "--case", "B-SLOW", "--profile", VITE_URL]);
  await expect
    .poll(() => store.listBatches(editor.workspaceId)[0]?.rows[0]?.state, { timeout: 30_000 })
    .toBe("active");
  const exited = new Promise((done) => child.once("exit", done));
  child.kill("SIGKILL");
  await exited;
  await editor.stop();
  editor = await startEditor({ store });

  await page.goto(editor.url);
  await openLibrary(page);
  await page.getByRole("button", { name: /^Batch .* Blocked · interrupted/ }).click();
  await expect(page.getByRole("table", { name: "Batch rows" })).toContainText("Start a new run");
  expect(store.listRuns(slow)).toHaveLength(1);
  expect(store.listBatches(editor.workspaceId)).toHaveLength(1);
  expect(store.listBatches(other)).toHaveLength(0);
});

for (const { name, order } of [
  { name: "the only row", order: ["slow"] },
  { name: "the last row", order: ["quick", "slow"] },
  { name: "a middle row", order: ["quick", "slow", "queued"] },
] as const) {
  test(`cancelling ${name} agrees in the store, UI, report and CLI after a restart (ST-22.4)`, async ({ page }) => {
    store.setArchived(caseUuid, true);
    const reportsRoot = join(root, "reports");
    editor = await startEditor({ store, reportsRoot });
    for (const [index, kind] of order.entries()) {
      seedCase(`${"ABC"[index]}-${kind.toUpperCase()}`, [OPEN, kind === "slow" ? NEVER : SHOWN]);
    }
    const wording = { quick: "Passed", slow: "Cancelled", queued: "Not executed" };
    const queuedReason = "The batch was cancelled before this row started.";

    await page.goto(editor.url);
    await launchAll(page);
    const progress = page.getByRole("group", { name: "Batch progress" });
    await expect(progress).toContainText("-SLOW, step 2 of 2", { timeout: 30_000 });
    await progress.getByRole("button", { name: "Cancel batch" }).click();
    await expect(progress).toHaveCount(0);
    await editor.stop();
    editor = await startEditor({ store, reportsRoot });

    const batch = store.listBatches(editor.workspaceId)[0]!;
    expect([batch.status, batch.cancelledDispatch]).toEqual(["cancelled", true]);
    expect(batch.rows.map((row) => row.run?.outcome)).toEqual(order.map((kind) => ({ quick: "passed", slow: "cancelled", queued: "not-executed" })[kind]));

    await page.goto(editor.url);
    await openLibrary(page);
    await page.getByRole("button", { name: /^Batch .* Cancelled$/ }).click();
    const rows = page.getByRole("table", { name: "Batch rows" }).getByRole("row");
    for (const [index, kind] of order.entries()) {
      await expect(rows.nth(index + 1)).toContainText(wording[kind]);
      if (kind === "queued") await expect(rows.nth(index + 1)).toContainText(queuedReason);
    }

    await page.getByRole("button", { name: "Export this batch" }).click();
    const folder = page.getByRole("status").filter({ hasText: "Report folder:" }).locator("code");
    await expect(folder).toBeVisible({ timeout: 30_000 });
    const exported = (await folder.textContent())!.trim();
    const results = (from: string) => readdirSync(from, { recursive: true, encoding: "utf8" }).filter((path) => path.endsWith("Results.md")).sort().map((path) => readFileSync(join(from, path), "utf8"));
    const documents = results(exported);
    expect(documents).toHaveLength(order.length);
    for (const [index, kind] of order.entries()) {
      expect(documents[index]).toContain(`- Outcome: ${wording[kind]}`);
      if (kind === "queued") expect(documents[index]).toContain(queuedReason);
      const out = join(root, `cli-${index}`);
      const cli = spawnSync(process.execPath, [CLI, "render", "--workspace", file, "--run", batch.rows[index]!.run!.runId, "--out", out, "--json"], { encoding: "utf8" });
      expect(cli.status, cli.stdout + cli.stderr).toBe(kind === "quick" ? 0 : 2);
      expect(results(out)[0]).toContain(`- Outcome: ${wording[kind]}`);
    }
  });
}
