import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WorkspaceStore } from "@atomy/backend";
import type { BlockDefinition, CaseDefinition } from "@atomy/core";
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

/** The outer half: open the page, fill through the inner block, submit and check. */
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
        // Written in terms of this block's own inputs.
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

test.beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "atomy-nested-"));
  store = new WorkspaceStore(join(root, "workspace.sqlite"));
});

test.afterEach(async () => {
  await editor?.stop();
  store.close();
  rmSync(root, { recursive: true, force: true });
});

for (const target of TARGETS) {
  test.describe(`${target.name} nested reuse (ST-14.2, BLK-02)`, () => {
    test("detaches a nested login sequence and leaves both sources alone", async ({ page }) => {
      editor = await startEditor({ store, prefillUrl: `${target.url}/login` });
      const seeded = seed();
      const innerBefore = JSON.stringify(store.readActiveBlock(seeded.innerUuid));
      const outerBefore = JSON.stringify(store.readActiveBlock(seeded.outerUuid));

      await page.goto(editor.url);
      await go(page, "Library");
      await page.getByRole("button", { name: "Open LOGIN-001" }).click();

      // --- the reference reads as the order it will run, through both levels ----
      const steps = page.getByRole("listbox", { name: "Case steps" }).getByRole("option");
      await expect(steps).toHaveCount(1);
      await steps.first().click();
      const expanded = page.locator("#block-expanded").getByRole("listitem");
      await expect(expanded).toHaveCount(5);
      await expect(expanded.nth(0)).toContainText("Open /login.");
      await expect(expanded.nth(1)).toContainText("the session username");
      await expect(expanded.nth(2)).toContainText("the session password");
      await expect(expanded.nth(3)).toContainText("Sign in");
      await expect(expanded.nth(4)).toContainText("Dashboard");
      // FORM-05: the preview names aliases, never values or unresolved references.
      await expect(page.locator("#block-expanded")).not.toContainText(PRACTICE_ACCOUNT.password);
      await expect(page.locator("#block-expanded")).not.toContainText("{input:");

      // --- the usage graph counts the nested block too -------------------------
      await go(page, "Blocks");
      await page.getByRole("button", { name: "Open BLK-CREDENTIALS" }).click();
      await expect(page.locator("#block-usage")).toContainText("LOGIN-001");
      const nested = store.blockUsage(editor.workspaceId, seeded.innerUuid);
      expect(nested[0]?.occurrences[0]?.direct).toBe(false);
      expect(nested[0]?.occurrences[0]?.path).toBe("flow-1 → credentials");

      // --- detaching flattens the whole graph into independent steps -----------
      await go(page, "Case");
      await steps.first().click();
      await page.getByRole("button", { name: "Detach this occurrence" }).click();

      // PROJ-02 / BLK-02: the whole graph became independent operations inside the
      // step the reference stood in, and none of them is a reference any more.
      await expect(steps).toHaveCount(1);
      await page.getByRole("button", { name: "Expand step 1" }).click();
      const kinds = await steps.evaluateAll((nodes) =>
        nodes
          .filter((node) => node.classList.contains("operation-row"))
          .map((node) => node.querySelector(".step-kind")!.textContent),
      );
      expect(kinds).toHaveLength(5);
      expect(kinds).not.toContain("Block");

      // The copy carries the values it was bound with and names its true source.
      await page.getByRole("button", { name: "Save", exact: true }).click();
      await expect(page.getByText("Unsaved changes")).toHaveCount(0);

      const detached = store.readActive(seeded.caseUuid)!;
      const copies = detached.sections.flatMap((section) => section.steps);
      expect(copies).toHaveLength(5);
      expect(copies.every((step) => step.detachedFrom !== undefined)).toBe(true);
      // The two steps that came from the inner block say so.
      expect(copies.filter((step) => step.detachedFrom?.uuid === seeded.innerUuid)).toHaveLength(2);
      expect(copies.filter((step) => step.detachedFrom?.uuid === seeded.outerUuid)).toHaveLength(3);
      expect(JSON.stringify(copies)).not.toContain("{input:");

      // --- edit one of the copies ---------------------------------------------
      // The step stays open, so row 0 is the step and rows 1-5 are its operations.
      await steps.nth(5).click();
      await page.locator("#step-description").fill("Check the dashboard is the landing page.");
      await page.getByRole("button", { name: "Save", exact: true }).click();
      await expect(page.getByText("Unsaved changes")).toHaveCount(0);

      // --- both sources are byte-identical to what they were -------------------
      expect(JSON.stringify(store.readActiveBlock(seeded.innerUuid))).toBe(innerBefore);
      expect(JSON.stringify(store.readActiveBlock(seeded.outerUuid))).toBe(outerBefore);
      expect(store.history(seeded.innerUuid)).toHaveLength(1);
      expect(store.history(seeded.outerUuid)).toHaveLength(1);

      // --- the edited copy runs, in the order the preview showed ---------------
      await page.getByLabel("Username / Email").fill(PRACTICE_ACCOUNT.email);
      await page.getByLabel("Password", { exact: true }).fill(PRACTICE_ACCOUNT.password);
      await page.getByRole("button", { name: "Use these credentials" }).click();
      await page.getByRole("button", { name: "Open browser" }).click();
      await expect(page.getByText("Target open", { exact: true })).toBeVisible();
      await page.getByRole("button", { name: "Run", exact: true }).click();
      await expect(page.locator("#run-outcome")).toContainText("Passed", { timeout: 90_000 });

      const results = page.getByRole("table", { name: "Run results" });
      await expect(results).toContainText("Check the dashboard is the landing page.");
    });

    test("a case keeps running the graph it pinned while the source moves on", async ({ page }) => {
      editor = await startEditor({ store, prefillUrl: `${target.url}/login` });
      const seeded = seed();

      // The inner block gains a step after the case pinned it.
      const inner = store.readActiveBlock(seeded.innerUuid)!;
      store.saveBlock(
        seeded.innerUuid,
        {
          ...inner,
          steps: [
            ...inner.steps,
            { id: "extra", kind: "manual", enabled: true, description: "Added after the pin." },
          ],
        },
        { expectedActiveRevisionId: seeded.innerRevision },
      );

      await page.goto(editor.url);
      await go(page, "Library");
      await page.getByRole("button", { name: "Open LOGIN-001" }).click();
      await page.getByRole("listbox", { name: "Case steps" }).getByRole("option").first().click();

      // BLK-02: five steps, not six — the case runs the revision it pinned.
      await expect(page.locator("#block-expanded").getByRole("listitem")).toHaveCount(5);
      await expect(page.locator("#block-expanded")).not.toContainText("Added after the pin.");
    });
  });
}
