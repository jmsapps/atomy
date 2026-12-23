import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WorkspaceStore } from "@atomy/backend";
import { freezeCollection, previewCollection, type CaseDefinition, type DatasetDefinition } from "@atomy/core";
import { startEditor, type RunningEditor } from "../support/editor.js";
import { PRACTICE_ACCOUNT, VITE_URL } from "../support/practice.js";

const TARGETS = [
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

test("collection scopes freeze row membership and reject a stale group preview (ST-13.1, MVP-08)", async () => {
  const project = store.createWorkspace("Collections").id;
  const a = store.createGroup(project, "A");
  const b = store.createGroup(project, "B");
  const table = store.createDataset(project, "DATA", "Customers");
  const dataset = store.saveDataset(table, { ...customers(table), revisionId: randomUUID() });
  const one = store.createCase(project, "ONE", "Rows");
  const two = store.createCase(project, "TWO", "Single");
  const three = store.createCase(project, "THREE", "Other");
  store.saveSnapshot(one, { ...searchCase(one), id: "ONE", dataset: { uuid: table, revisionId: dataset.revisionId, rows: ["ada", "bruno"] } });
  const single = (uuid: string, id: string): CaseDefinition => ({
    ...searchCase(uuid), id,
    sections: [{ id: "main", name: "Main", steps: [{ id: "open", kind: "action", action: "goto", value: "/login" }] }],
  });
  store.saveSnapshot(two, single(two, "TWO"));
  store.saveSnapshot(three, single(three, "THREE"));
  store.moveCase(project, one, a);
  store.moveCase(project, two, a);
  store.moveCase(project, three, b);
  const sources = () => ({
    cases: store.collectionCases(project), readRevision: (id: string) => store.readRevision(id),
    readDataset: (definition: CaseDefinition) => store.datasetFor(definition), resolveBlock: store.blockResolver(),
    destination: () => ({ baseUrl: VITE_URL, environmentLabel: "Practice", approvedOrigins: [VITE_URL] }), launchSettings: {},
  });
  const preview = (selection: Parameters<typeof previewCollection>[0]) => previewCollection(selection, sources());
  expect(preview({ kind: "case", caseUuid: three }).rowCount).toBe(1);
  expect(preview({ kind: "checked", caseUuids: [one, three] }).rowCount).toBe(3);
  expect(preview({ kind: "group", groupId: a }).rowCount).toBe(3);
  const all = preview({ kind: "all" });
  expect(all.rowCount).toBe(4);
  const frozen = freezeCollection(all, preview({ kind: "all" }), { runSavedDrafts: false });
  store.moveCase(project, one, b);
  expect(frozen[0]?.groupName).toBe("A");
  expect(() => freezeCollection(all, preview({ kind: "all" }), { runSavedDrafts: false })).toThrow(/changed/);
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
      await page.getByRole("button", { name: "Open browser" }).click();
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
      await page.getByRole("button", { name: "Open browser" }).click();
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

test("full editor, collection and CLI runs retain both rows and outcomes", async ({ page }) => {
  test.setTimeout(120_000);
  editor = await startEditor({ store });
  const project = editor.workspaceId;
  const table = store.createDataset(project, "BUTTONS", "Buttons");
  const dataset = store.saveDataset(table, { schemaVersion: 1, kind: "dataset", uuid: table, id: "BUTTONS", name: "Buttons", revisionId: randomUUID(), columns: [{ name: "button", type: "text", required: true }], rows: [{ id: "missing", values: { button: "Missing button" } }, { id: "present", values: { button: "Sign in" } }] });
  const uuid = store.createCase(project, "ROWS", "Both rows");
  store.saveSnapshot(uuid, { schemaVersion: 1, kind: "case", uuid, id: "ROWS", name: "Both rows", revisionId: randomUUID(), dataset: { uuid: table, revisionId: dataset.revisionId, rows: ["missing", "present"] }, sections: [{ id: "main", name: "Main", steps: [{ id: "open", kind: "action", action: "goto", value: `${VITE_URL}/login` }, { id: "button", kind: "assert", pauseBefore: true, property: "visibility", operator: "visible", target: { role: "button", name: "{dataset: button}" } }] }] });
  const outcomes = () => store.listBatches(project).filter((batch) => batch.status !== "running").map((batch) => batch.rows.map((row) => [row.run?.datasetRowId, row.run?.revisionId, row.run?.steps.at(-1)?.instruction, row.run?.outcome]));
  const revisionId = store.readActive(uuid)!.revisionId;
  const expected = [
    ["missing", revisionId, expect.stringContaining("Missing button"), "failed"],
    ["present", revisionId, expect.stringContaining("Sign in"), "passed"],
  ];
  await page.goto(editor.url);
  await go(page, "Library");
  await page.getByRole("button", { name: "Open ROWS" }).click();
  await page.getByRole("button", { name: "Run", exact: true }).click();
  await expect.poll(outcomes, { timeout: 45_000 }).toEqual([expected]);
  await expect(page.getByText("2 of 2 rows recorded")).toBeVisible();
  await page.getByRole("button", { name: "Review ROWS" }).click();
  await page.getByRole("button", { name: "Run reviewed selection" }).click();
  await expect.poll(outcomes, { timeout: 45_000 }).toEqual([expected, expected]);
  const { execFile } = await import("node:child_process");
  const code = await new Promise<number | null>((resolve, reject) => {
    execFile(process.execPath, ["packages/backend/dist/cli.js", "run", "--workspace", join(root, "workspace.sqlite"), "--case", "ROWS", "--out", join(root, "cli")], (error) => {
      if (error === null) resolve(0);
      else if (typeof error.code === "number") resolve(error.code);
      else reject(error);
    });
  });
  expect(code).toBe(1);
  expect(outcomes()).toEqual([expected, expected, expected]);
});

test("a relative start without a project URL is refused by the editor and CLI, then runs once one is set", async ({ page }) => {
  editor = await startEditor({ store });
  const uuid = store.createCase(editor.workspaceId, "RELATIVE", "Relative start");
  store.saveSnapshot(uuid, {
    schemaVersion: 1,
    kind: "case",
    uuid,
    id: "RELATIVE",
    name: "Relative start",
    revisionId: randomUUID(),
    sections: [{ id: "main", name: "Main", steps: [
      { id: "open", kind: "action", action: "goto", value: "/login" },
      { id: "button", kind: "assert", property: "visibility", operator: "visible", target: { role: "button", name: "Sign in" } },
    ] }],
  });
  const { spawnSync } = await import("node:child_process");
  const cli = () => spawnSync(process.execPath, ["packages/backend/dist/cli.js", "run", "--workspace", join(root, "workspace.sqlite"), "--case", "RELATIVE", "--out", join(root, "cli")], { encoding: "utf8" });

  await page.goto(editor.url);
  await go(page, "Library");
  await page.getByRole("button", { name: "Open RELATIVE" }).click();
  await page.getByRole("button", { name: "Run", exact: true }).click();
  await expect(page.getByText(/Needs destination: give this case a start page/)).toBeVisible();
  const refused = cli();
  expect(refused.status, refused.stdout + refused.stderr).toBe(2);
  expect(store.listRuns(uuid).filter((run) => run.outcome !== "blocked")).toEqual([]);

  await page.reload();
  store.setWorkspaceStartUrl(editor.workspaceId, VITE_URL);
  const before = store.listRuns(uuid).length;
  await go(page, "Library");
  await page.getByRole("button", { name: "Open RELATIVE" }).click();
  await page.getByRole("button", { name: "Run", exact: true }).click();
  await expect.poll(() => store.listRuns(uuid).length, { timeout: 45_000 }).toBe(before + 1);
  expect(store.listRuns(uuid)[0]?.outcome).toBe("passed");
  expect(cli().status).toBe(0);
});
