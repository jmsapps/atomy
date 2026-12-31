import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WorkspaceStore } from "@atomy/backend";
import type { BlockDefinition, CaseDefinition } from "@atomy/core";
import { startEditor, type RunningEditor } from "../support/editor.js";
import { downloadRun, expectOutcome, openProject, runCase } from "../support/manager.js";
import { PRACTICE_ACCOUNT, VITE_URL } from "../support/practice.js";
import { readRunWorkbook } from "../support/run-workbook.js";
import { useEnvironment } from "../support/environments.js";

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
  editor = await startEditor({ store });
  useEnvironment(store, editor.workspaceId, `${VITE_URL}/login`);
  editor.recorder.setCredentials({ username: PRACTICE_ACCOUNT.email, password: PRACTICE_ACCOUNT.password });
});

test.afterEach(async () => {
  await editor?.stop();
  store.close();
  rmSync(root, { recursive: true, force: true });
});

test("UI, run events and the downloaded workbook agree on a nested case (ST-17.1, AT-16)", async ({ page }) => {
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

  await openProject(page, editor);
  await runCase(page, "LOGIN-001");
  await expectOutcome(page, "Passed");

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
  const stored = store.readRun(store.latestRun(caseUuid, editor.environmentId)!.runId)!;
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

  const workbook = await readRunWorkbook((await downloadRun(page)).path);
  expect(workbook.steps.map(([, , action]) => action)).toEqual(eventInstructions);
  expect(workbook.steps.map(([number]) => number)).toEqual(["1.1", "1.2.1", "1.2.2", "1.3", "2"]);
  expect(workbook.summary[0]).toBe("LOGIN-001");
  expect(workbook.summary[5]).toContain("2. Confirm the analyst lands on the dashboard.");
  expect(workbook.summary[7]).toContain("Passed");
  for (const secret of Object.values(PRACTICE_ACCOUNT)) expect(workbook.everything.includes(secret)).toBe(false);
});
