import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ExcelJS from "exceljs";
import { exportRunFolder, WorkspaceStore } from "@atomy/backend";
import type { BlockDefinition, CaseDefinition } from "@atomy/core";
import { startEditor, type RunningEditor } from "../support/editor.js";
import { PRACTICE_ACCOUNT, VITE_URL } from "../support/practice.js";

let editor: RunningEditor;
let root: string;
let store: WorkspaceStore;

/** The inner half of the graph: the credentials go in here. */
function credentialsBlock(uuid: string): Omit<BlockDefinition, "revisionId"> {
  return {
    schemaVersion: 1,
    kind: "block",
    uuid,
    id: "BLK-CREDENTIALS",
    name: "Enter the session credentials",
    inputs: [
      { name: "username", type: "credential", required: true },
      { name: "password", type: "credential", required: true },
    ],
    steps: [
      {
        id: "user",
        kind: "action",
        enabled: true,
        action: "fill",
        target: { label: "Email" },
        value: "{input: username}",
      },
      {
        id: "secret",
        kind: "action",
        enabled: true,
        action: "fill",
        target: { label: "Password" },
        value: "{input: password}",
      },
    ],
  };
}

function loginBlock(uuid: string, inner: { uuid: string; revisionId: string }): Omit<BlockDefinition, "revisionId"> {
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
      { id: "open", kind: "action", enabled: true, action: "goto", value: "/login" },
      {
        id: "credentials",
        kind: "block",
        enabled: true,
        occurrenceId: "credentials",
        blockRef: { uuid: inner.uuid, revisionId: inner.revisionId, id: "BLK-CREDENTIALS" },
        bindings: { username: "{input: username}", password: "{input: password}" },
      },
      { id: "submit", kind: "action", enabled: true, action: "click", target: { role: "button", name: "Sign in" } },
    ],
  };
}

/** An imported case whose manual prose survives automation (LIB-04). */
function importedCase(uuid: string, pin: { uuid: string; revisionId: string }): CaseDefinition {
  return {
    schemaVersion: 1,
    kind: "case",
    uuid,
    id: "LOGIN-001",
    name: "Successful login",
    revisionId: randomUUID(),
    reqId: "DRS-2001",
    sections: [
      {
        id: "imported",
        name: "Imported steps",
        steps: [
          {
            id: "login-1",
            kind: "block",
            enabled: true,
            occurrenceId: "login-1",
            blockRef: { uuid: pin.uuid, revisionId: pin.revisionId, id: "BLK-LOGIN", name: "Sign in" },
            bindings: {
              username: "{credential: qa.username}",
              password: "{credential: qa.password}",
            },
          },
          {
            id: "landed",
            kind: "assert",
            enabled: true,
            property: "visibility",
            operator: "visible",
            target: { role: "heading", name: "Dashboard" },
            // EDIT-03: a custom description the report must use, not the generated one.
            description: "Confirm the analyst lands on the dashboard.",
          },
        ],
      },
    ],
  };
}

test.beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "atomy-agree-"));
  store = new WorkspaceStore(join(root, "workspace.sqlite"));
  editor = await startEditor({ store, reportsRoot: join(root, "reports"), prefillUrl: `${VITE_URL}/login` });
});

test.afterEach(async () => {
  await editor?.stop();
  store.close();
  rmSync(root, { recursive: true, force: true });
});

test("UI, run events and Markdown agree on a nested case (ST-17.1, AT-16)", async ({ page }) => {
  const innerUuid = store.createBlock(editor.workspaceId, "BLK-CREDENTIALS", "Enter the session credentials");
  const inner = store.saveBlock(innerUuid, { ...credentialsBlock(innerUuid), revisionId: randomUUID() });
  const outerUuid = store.createBlock(editor.workspaceId, "BLK-LOGIN", "Sign in");
  const outer = store.saveBlock(outerUuid, {
    ...loginBlock(outerUuid, { uuid: innerUuid, revisionId: inner.revisionId }),
    revisionId: randomUUID(),
  });

  const caseUuid = store.createCase(editor.workspaceId, "LOGIN-001", "Successful login");
  store.saveSnapshot(caseUuid, importedCase(caseUuid, { uuid: outerUuid, revisionId: outer.revisionId }));
  // LIB-04: the workbook prose this case was imported from.
  store.setSourceSnapshot(
    caseUuid,
    JSON.stringify({
      sheet: "Login",
      sheetIndex: 0,
      row: 2,
      // LIB-02 column order: TCID, Req ID, Name, Description, Precondition,
      // Test steps, Expected, Actual Result.
      values: [
        "LOGIN-001",
        "DRS-2001",
        "Successful login",
        "",
        "An active test account is available.",
        "1. Open the sign-in page.\n2. Enter the practice account.\n3. Select Sign in.",
        "The dashboard appears.",
        "",
      ],
    }),
  );

  await page.goto(editor.url);
  await page.getByRole("button", { name: "Library", exact: true }).click();
  await page.getByRole("button", { name: "Open LOGIN-001" }).click();
  await page.getByLabel("Username / Email").fill(PRACTICE_ACCOUNT.email);
  await page.getByLabel("Password", { exact: true }).fill(PRACTICE_ACCOUNT.password);
  await page.getByRole("button", { name: "Use these credentials" }).click();
  await page.getByRole("button", { name: "Open browser" }).click();
  await expect(page.getByText("Target open", { exact: true })).toBeVisible();

  await page.getByRole("button", { name: "Run", exact: true }).click();
  await expect(page.locator("#run-outcome")).toContainText("Passed", { timeout: 90_000 });

  // --- 1. the UI ------------------------------------------------------------
  const uiRows = await page
    .getByRole("table", { name: "Run results" })
    .getByRole("row")
    .evaluateAll((nodes) =>
      nodes
        .slice(1)
        .map((node) => node.querySelector("td")?.textContent?.trim() ?? "")
        .filter((text) => text !== ""),
    );

  // --- 2. the run events ----------------------------------------------------
  const stored = store.readRun(store.latestRun(caseUuid)!.runId)!;
  const eventInstructions = stored.steps.map((step) => step.instruction);

  expect(uiRows).toEqual(eventInstructions);
  // DATA-04: the expanded order runs outer-block steps around the nested ones.
  expect(stored.steps.map((step) => step.stepId)).toEqual([
    "login-1/open",
    "credentials/user",
    "credentials/secret",
    "login-1/submit",
    "landed",
  ]);
  // EDIT-03: the custom description is what every surface shows.
  expect(eventInstructions.at(-1)).toBe("Confirm the analyst lands on the dashboard.");
  // REPORT-01: the run records what it expanded.
  expect(stored.blockPins).toContain("login-1/credentials");
  expect(stored.profile).not.toBeNull();

  // --- 3. the Markdown ------------------------------------------------------
  // The export is driven through the same call the Reports panel makes, so this
  // test stays about the renderers agreeing rather than about the panel.
  const exported = await exportRunFolder(
    [
      {
        definition: store.readActive(caseUuid)!,
        source: JSON.parse(store.getCase(caseUuid)!.sourceSnapshot!) as never,
        run: stored,
        revisionNumber: store.getCase(caseUuid)!.activeNumber,
      },
    ],
    {
      destination: join(root, "reports"),
      runId: stored.runId,
      environmentLabel: stored.environmentLabel,
      secrets: [PRACTICE_ACCOUNT.email, PRACTICE_ACCOUNT.password],
    },
  );

  const moved = join(root, "moved");
  cpSync(exported.folder, moved, { recursive: true });
  rmSync(exported.folder, { recursive: true, force: true });

  const results = readFileSync(join(moved, "login/login-001", "Results.md"), "utf8");
  const markdownRows = results
    .split("\n")
    .filter((line) => line.startsWith("| ") && line.includes(`${caseUuid}/imported/`))
    .map((line) => line.split("|")[3]!.trim());
  expect(markdownRows).toEqual(eventInstructions);

  // The block boundary each step came from is named.
  expect(results).toContain("| login-1 → credentials |");
  expect(results).toContain("| login-1 |");

  // --- 4. the workbook keeps the imported prose in one row ------------------
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(join(moved, "Test-Results.xlsx"));
  const sheet = workbook.getWorksheet("Login")!;
  expect(sheet.rowCount).toBe(2);
  expect(sheet.getRow(2).getCell(1).text).toBe("LOGIN-001");
  expect(sheet.getRow(2).getCell(6).text).toContain("1. Open the sign-in page.");
  expect(sheet.getRow(2).getCell(7).text).toBe("The dashboard appears.");
  expect(sheet.getRow(2).getCell(8).text).toContain("Passed");

  // --- 5. no credential value anywhere in the folder ------------------------
  const everyFile = [
    join(moved, "Test-Results.xlsx"),
    join(moved, "login/login-001", "Results.md"),
    join(moved, "login/login-001", "Instructions.md"),
  ];
  for (const file of everyFile) {
    const bytes = readFileSync(file);
    expect(bytes.includes(Buffer.from(PRACTICE_ACCOUNT.password))).toBe(false);
    expect(bytes.includes(Buffer.from(PRACTICE_ACCOUNT.email))).toBe(false);
  }
  expect(results).toContain("the session username");
});
