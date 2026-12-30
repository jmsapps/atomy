import { expect, test, type Locator, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WorkspaceStore } from "@atomy/backend";
import type { BlockDefinition, CaseDefinition } from "@atomy/core";
import { startEditor, type RunningEditor } from "../support/editor.js";
import {
  editCase,
  expectOutcome,
  goBack,
  openProject,
  runCase,
  saveCase,
  showCollection,
  stepRows,
} from "../support/manager.js";
import { PRACTICE_ACCOUNT, VITE_URL } from "../support/practice.js";
import { useEnvironment } from "../support/environments.js";

let editor: RunningEditor;
let root: string;
let store: WorkspaceStore;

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

function loginBlock(
  uuid: string,
  inner: { uuid: string; revisionId: string },
): Omit<BlockDefinition, "revisionId"> {
  return {
    schemaVersion: 1,
    kind: "block",
    uuid,
    id: "BLK-LOGIN",
    name: "Sign in",
    inputs: [
      { name: "username", type: "credential", required: true },
      { name: "password", type: "credential", required: true },
      { name: "landing", type: "choice", required: false, allowed: ["Dashboard", "Customers"], default: "Dashboard" },
    ],
    steps: [
      { id: "open", kind: "action", enabled: true, action: "goto", value: "/login" },
      {
        id: "credentials",
        kind: "block",
        enabled: true,
        occurrenceId: "credentials",
        blockRef: { uuid: inner.uuid, revisionId: inner.revisionId, id: "BLK-CREDENTIALS", name: "Enter the session credentials" },
        bindings: { username: "{input: username}", password: "{input: password}" },
      },
      { id: "submit", kind: "action", enabled: true, action: "click", target: { role: "button", name: "Sign in" } },
      {
        id: "landed",
        kind: "assert",
        enabled: true,
        property: "visibility",
        operator: "visible",
        target: { role: "heading", name: "{input: landing}" },
      },
    ],
  };
}

function caseUsing(uuid: string, outer: { uuid: string; revisionId: string }): CaseDefinition {
  return {
    schemaVersion: 1,
    kind: "case",
    uuid,
    id: "LOGIN-001",
    name: "Successful login",
    revisionId: randomUUID(),
    sections: [
      {
        id: "main",
        name: "Main",
        steps: [
          {
            id: "flow-1",
            kind: "block",
            enabled: true,
            occurrenceId: "flow-1",
            blockRef: { uuid: outer.uuid, revisionId: outer.revisionId, id: "BLK-LOGIN", name: "Sign in" },
            bindings: {
              username: "{credential: qa.username}",
              password: "{credential: qa.password}",
            },
          },
        ],
      },
    ],
  };
}

function seed(): { innerUuid: string; outerUuid: string; caseUuid: string; innerRevision: string } {
  const innerUuid = store.createBlock(editor.workspaceId, "BLK-CREDENTIALS", "Enter the session credentials");
  const inner = store.saveBlock(innerUuid, { ...credentialsBlock(innerUuid), revisionId: randomUUID() });

  const outerUuid = store.createBlock(editor.workspaceId, "BLK-LOGIN", "Sign in");
  const outer = store.saveBlock(outerUuid, {
    ...loginBlock(outerUuid, { uuid: innerUuid, revisionId: inner.revisionId }),
    revisionId: randomUUID(),
  });

  const caseUuid = store.createCase(editor.workspaceId, "LOGIN-001", "Successful login");
  store.saveSnapshot(caseUuid, caseUsing(caseUuid, { uuid: outerUuid, revisionId: outer.revisionId }));
  return { innerUuid, outerUuid, caseUuid, innerRevision: inner.revisionId };
}

async function openPreview(page: Page): Promise<Locator> {
  await openProject(page, editor);
  await editCase(page, "LOGIN-001");
  await expect(stepRows(page)).toHaveCount(1);
  await page.getByRole("button", { name: "Expand step 1" }).click();
  return page.locator("[data-occurrence]");
}

test.beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "atomy-nested-"));
  store = new WorkspaceStore(join(root, "workspace.sqlite"));
  editor = await startEditor({ store });
  useEnvironment(store, editor.workspaceId, `${VITE_URL}/login`);
});

test.afterEach(async () => {
  await editor?.stop();
  store.close();
  rmSync(root, { recursive: true, force: true });
});

test.describe("nested reuse (ST-14.2, BLK-02)", () => {
  test("detaches a nested login sequence and leaves both sources alone", async ({ page }) => {
    const seeded = seed();
    const innerBefore = JSON.stringify(store.readActiveBlock(seeded.innerUuid));
    const outerBefore = JSON.stringify(store.readActiveBlock(seeded.outerUuid));

    const children = await openPreview(page);
    await expect(children).toHaveCount(5);
    for (const [at, text] of ["Open /login.", "the session username", "the session password", "Sign in", "Dashboard"].entries()) {
      await expect(children.nth(at)).toContainText(text);
    }
    const preview = (await children.allInnerTexts()).join(" ");
    expect(preview).not.toContain(PRACTICE_ACCOUNT.password);
    expect(preview).not.toContain("{input:");

    await goBack(page);
    await showCollection(page, "Blocks");
    await page.getByRole("button", { name: "Details for Enter the session credentials" }).click();
    await expect(page.locator(`[data-block="${seeded.innerUuid}"]`)).toContainText("LOGIN-001");
    const nested = store.blockUsage(editor.workspaceId, seeded.innerUuid);
    expect(nested[0]?.occurrences[0]?.direct).toBe(false);
    expect(nested[0]?.occurrences[0]?.path).toBe("flow-1 → credentials");

    await showCollection(page, "Cases");
    await editCase(page, "LOGIN-001");
    await stepRows(page).first().click();
    await page.getByRole("button", { name: "Detach from block" }).click();
    await expect(stepRows(page)).toHaveCount(5);
    await expect(stepRows(page).filter({ hasText: "Block ·" })).toHaveCount(0);
    await saveCase(page);

    const copies = store.readActive(seeded.caseUuid)!.sections.flatMap((section) => section.steps);
    expect(copies).toHaveLength(5);
    expect(copies.every((step) => step.kind !== "block" && step.detachedFrom !== undefined)).toBe(true);
    expect(copies.filter((step) => step.detachedFrom?.uuid === seeded.innerUuid)).toHaveLength(2);
    expect(copies.filter((step) => step.detachedFrom?.uuid === seeded.outerUuid)).toHaveLength(3);
    expect(JSON.stringify(copies)).not.toContain("{input:");

    await stepRows(page).nth(4).click();
    await page.getByRole("textbox", { name: "Instruction", exact: true }).fill("Check the dashboard is the landing page.");
    await saveCase(page);
    expect(JSON.stringify(store.readActiveBlock(seeded.innerUuid))).toBe(innerBefore);
    expect(JSON.stringify(store.readActiveBlock(seeded.outerUuid))).toBe(outerBefore);
    expect(store.history(seeded.innerUuid)).toHaveLength(1);
    expect(store.history(seeded.outerUuid)).toHaveLength(1);

    editor.recorder.setCredentials({ username: PRACTICE_ACCOUNT.email, password: PRACTICE_ACCOUNT.password });
    await goBack(page);
    await runCase(page, "LOGIN-001");
    await expectOutcome(page, "Passed");
    await expect(page.getByRole("table", { name: "Run results" })).toContainText(
      "Check the dashboard is the landing page.",
    );
  });

  test("a case keeps running the graph it pinned while the source moves on", async ({ page }) => {
    const seeded = seed();
    const inner = store.readActiveBlock(seeded.innerUuid)!;
    store.saveBlock(
      seeded.innerUuid,
      {
        ...inner,
        steps: [...inner.steps, { id: "extra", kind: "manual", enabled: true, description: "Added after the pin." }],
      },
      { expectedActiveRevisionId: seeded.innerRevision },
    );

    const children = await openPreview(page);
    await expect(children).toHaveCount(5);
    await expect(children.filter({ hasText: "Added after the pin." })).toHaveCount(0);
  });
});
