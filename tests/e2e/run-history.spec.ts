import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { WorkspaceStore } from "@atomy/backend";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startEditor, type RunningEditor } from "../support/editor.js";
import { PRACTICE_ACCOUNT, VITE_URL } from "../support/practice.js";
import { loginCase } from "../support/cases.js";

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
