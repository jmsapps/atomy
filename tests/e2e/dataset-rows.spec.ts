import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WorkspaceStore } from "@atomy/backend";
import type { CaseDefinition, DatasetDefinition } from "@atomy/core";
import { startEditor, type RunningEditor } from "../support/editor.js";
import { PRACTICE_ACCOUNT, PYSX_URL, VITE_URL } from "../support/practice.js";

const TARGETS = [
  { name: "PYSX", url: PYSX_URL },
  { name: "Vite React", url: VITE_URL },
] as const;

let editor: RunningEditor;
let root: string;
let store: WorkspaceStore;

async function go(page: Page, place: string): Promise<void> {
  await page.getByRole("button", { name: place, exact: true }).click();
  await expect(page.getByRole("heading", { name: place })).toBeVisible();
}

function customers(uuid: string): Omit<DatasetDefinition, "revisionId"> {
  return {
    schemaVersion: 1,
    kind: "dataset",
    uuid,
    id: "DATA-CUSTOMERS",
    name: "Practice customers",
    columns: [
      { name: "name", type: "text", required: true },
      { name: "status", type: "text", required: true },
    ],
    rows: [
      { id: "ada", values: { name: "Ada Fairweather", status: "Active" } },
      { id: "bruno", values: { name: "Bruno Castellan", status: "Trial" } },
    ],
  };
}

/** Signs in, opens Customers, searches for the row's name and checks its status. */
function searchCase(uuid: string): CaseDefinition {
  return {
    schemaVersion: 1,
    kind: "case",
    uuid,
    id: "CUST-001",
    name: "Customer search",
    revisionId: randomUUID(),
    sections: [
      {
        id: "main",
        name: "Main",
        steps: [
          { id: "open", kind: "action", enabled: true, action: "goto", value: "/login" },
          {
            id: "user",
            kind: "action",
            enabled: true,
            action: "fill",
            target: { label: "Email" },
            value: "{credential: qa.username}",
          },
          {
            id: "secret",
            kind: "action",
            enabled: true,
            action: "fill",
            target: { label: "Password" },
            value: "{credential: qa.password}",
          },
          { id: "submit", kind: "action", enabled: true, action: "click", target: { role: "button", name: "Sign in" } },
          { id: "customers", kind: "action", enabled: true, action: "click", target: { role: "button", name: "Customers" } },
          {
            id: "search",
            kind: "action",
            enabled: true,
            action: "fill",
            target: { label: "Search customers" },
            value: "{dataset: name}",
          },
          {
            id: "listed",
            kind: "assert",
            enabled: true,
            property: "visibility",
            operator: "visible",
            target: { role: "button", name: "View {dataset: name}" },
          },
        ],
      },
    ],
  };
}

test.beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "atomy-rows-"));
  store = new WorkspaceStore(join(root, "workspace.sqlite"));
});

test.afterEach(async () => {
  await editor?.stop();
  store.close();
  rmSync(root, { recursive: true, force: true });
});

for (const target of TARGETS) {
  test.describe(`${target.name} typed dataset rows (ST-14.3, BLK-04)`, () => {
    test("binds a row in the editor and runs the case against its values", async ({ page }) => {
      editor = await startEditor({ store, prefillUrl: `${target.url}/login` });
      const datasetUuid = store.createDataset(editor.workspaceId, "DATA-CUSTOMERS", "Practice customers");
      const saved = store.saveDataset(datasetUuid, { ...customers(datasetUuid), revisionId: randomUUID() });
      const caseUuid = store.createCase(editor.workspaceId, "CUST-001", "Customer search");
      store.saveSnapshot(caseUuid, {
        ...searchCase(caseUuid),
        dataset: {
          uuid: datasetUuid,
          revisionId: saved.revisionId,
          id: "DATA-CUSTOMERS",
          name: "Practice customers",
          rows: ["ada"],
        },
      });

      await page.goto(editor.url);
      await go(page, "Library");
      await page.getByRole("button", { name: "Open CUST-001" }).click();

      // --- change which row the case runs over --------------------------------
      await go(page, "Data");
      await expect(page.locator("#bound-dataset")).toContainText("1 row");
      await page.getByRole("button", { name: "Open DATA-CUSTOMERS" }).click();
      await expect(page.getByRole("cell", { name: "Ada Fairweather" })).toBeVisible();
      await expect(page.getByRole("checkbox", { name: "Run row ada" })).toBeChecked();
      await page.getByRole("checkbox", { name: "Run row ada" }).uncheck();
      await page.getByRole("checkbox", { name: "Run row bruno" }).check();
      await page.getByRole("button", { name: "Run this case over the selected rows" }).click();

      await page.getByRole("button", { name: "Save", exact: true }).click();
      await expect(page.getByText("Unsaved changes")).toHaveCount(0);

      // RUN-01: the case pins the table revision, not "whatever is active".
      const bound = store.readActive(caseUuid)!;
      expect(bound.dataset).toEqual({
        uuid: datasetUuid,
        revisionId: saved.revisionId,
        id: "DATA-CUSTOMERS",
        name: "Practice customers",
        rows: ["bruno"],
      });

      // --- the run uses that row's values ------------------------------------
      await page.getByLabel("Username / Email").fill(PRACTICE_ACCOUNT.email);
      await page.getByLabel("Password", { exact: true }).fill(PRACTICE_ACCOUNT.password);
      await page.getByRole("button", { name: "Use these credentials" }).click();
      await page.getByRole("button", { name: "Open target" }).click();
      await expect(page.getByText("Target open", { exact: true })).toBeVisible();
      await page.getByRole("button", { name: "Run", exact: true }).click();
      await expect(page.locator("#run-outcome")).toContainText("Passed", { timeout: 90_000 });

      const results = page.getByRole("table", { name: "Run results" });
      await expect(results).toContainText("Bruno Castellan");
      await expect(results).not.toContainText("{dataset:");

      // DATA-04: the stored occurrence keys carry the row.
      const run = store.readRun(store.latestRun(caseUuid)!.runId)!;
      expect(run.steps.every((step) => step.occurrence.endsWith("#bruno"))).toBe(true);
    });

    test("a table edited after the freeze cannot change the run (RUN-01)", async ({ page }) => {
      editor = await startEditor({ store, prefillUrl: `${target.url}/login` });
      const datasetUuid = store.createDataset(editor.workspaceId, "DATA-CUSTOMERS", "Practice customers");
      const first = store.saveDataset(datasetUuid, { ...customers(datasetUuid), revisionId: randomUUID() });
      const caseUuid = store.createCase(editor.workspaceId, "CUST-001", "Customer search");
      store.saveSnapshot(caseUuid, {
        ...searchCase(caseUuid),
        dataset: {
          uuid: datasetUuid,
          revisionId: first.revisionId,
          id: "DATA-CUSTOMERS",
          name: "Practice customers",
          rows: ["ada"],
        },
      });

      await page.goto(editor.url);
      await go(page, "Library");
      await page.getByRole("button", { name: "Open CUST-001" }).click();
      await page.getByLabel("Username / Email").fill(PRACTICE_ACCOUNT.email);
      await page.getByLabel("Password", { exact: true }).fill(PRACTICE_ACCOUNT.password);
      await page.getByRole("button", { name: "Use these credentials" }).click();
      await page.getByRole("button", { name: "Open target" }).click();
      await expect(page.getByText("Target open", { exact: true })).toBeVisible();

      await page.getByRole("button", { name: "Run", exact: true }).click();
      // The table is rewritten while the run is in flight.
      const current = store.readActiveDataset(datasetUuid)!;
      store.saveDataset(
        datasetUuid,
        {
          ...current,
          rows: [
            { id: "ada", values: { name: "Someone Else", status: "Suspended" } },
            current.rows[1]!,
          ],
        },
        { expectedActiveRevisionId: first.revisionId },
      );

      await expect(page.locator("#run-outcome")).toContainText("Passed", { timeout: 90_000 });

      // The run searched for the value the frozen row held, not the new one.
      const results = page.getByRole("table", { name: "Run results" });
      await expect(results).toContainText("Ada Fairweather");
      await expect(results).not.toContainText("Someone Else");

      const run = store.readRun(store.latestRun(caseUuid)!.runId)!;
      expect(run.steps.every((step) => step.occurrence.endsWith("#ada"))).toBe(true);
      expect(JSON.stringify(run.steps)).not.toContain("Someone Else");

      // The case still points at the revision it pinned, which still reads as it did.
      expect(store.readActive(caseUuid)?.dataset?.revisionId).toBe(first.revisionId);
      expect(store.readDatasetRevision(first.revisionId)?.rows[0]?.values["name"]).toBe(
        "Ada Fairweather",
      );
    });
  });
}

test("a table refuses duplicate keys, missing data and literal secrets (ST-14.3)", async () => {
  editor = await startEditor({ store });
  const uuid = store.createDataset(editor.workspaceId, "DATA-BAD", "Broken");
  const base = { ...customers(uuid), id: "DATA-BAD", revisionId: randomUUID() };

  expect(() =>
    store.saveDataset(uuid, { ...base, rows: [base.rows[0]!, { ...base.rows[1]!, id: "ada" }] }),
  ).toThrow(/duplicate row id ada/);

  expect(() =>
    store.saveDataset(uuid, { ...base, rows: [{ id: "ada", values: { name: "Ada Fairweather" } }] }),
  ).toThrow(/status is required/);

  expect(() =>
    store.saveDataset(uuid, {
      ...base,
      columns: [...base.columns, { name: "token", type: "credential" }],
      rows: base.rows.map((row) => ({ ...row, values: { ...row.values, token: "hunter2" } })),
    }),
  ).toThrow(/must hold a session credential alias/);

  // A case cannot be saved asking for a column the table it pinned does not have.
  const caseUuid = store.createCase(editor.workspaceId, "CUST-404", "Missing data");
  const saved = store.saveDataset(uuid, base);
  expect(() =>
    store.saveSnapshot(caseUuid, {
      ...searchCase(caseUuid),
      id: "CUST-404",
      dataset: { uuid, revisionId: saved.revisionId, id: "DATA-BAD", rows: ["ada"] },
      sections: [
        {
          id: "main",
          name: "Main",
          steps: [
            {
              id: "search",
              kind: "action",
              enabled: true,
              action: "fill",
              target: { label: "Search customers" },
              value: "{dataset: nickname}",
            },
          ],
        },
      ],
    }),
  ).toThrow(/unknown dataset column nickname/);
});
