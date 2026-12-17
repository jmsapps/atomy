import { expect, test, type Page } from "@playwright/test";
import { WorkspaceStore } from "@atomy/backend";
import { freezePlan } from "@atomy/core";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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

/** Records a sign-in into a new case and leaves it saved. */
async function recordLogin(page: Page, targetUrl: string): Promise<void> {
  await page.goto(editor.url);
  await go(page, "Library");
  await page.getByLabel("Case ID").fill("LOGIN-001");
  await page.getByLabel("Title").fill("Successful login");
  await page.getByRole("button", { name: "Create case" }).click();
  await page.getByRole("button", { name: "Open LOGIN-001" }).click();

  await page.getByLabel("Username / Email").fill(PRACTICE_ACCOUNT.email);
  await page.getByLabel("Password", { exact: true }).fill(PRACTICE_ACCOUNT.password);
  await page.getByRole("button", { name: "Use these credentials" }).click();
  await page.getByLabel("Target URL").fill(`${targetUrl}/login`);
  await page.getByRole("button", { name: "Open target" }).click();
  await expect(page.getByText("Target open", { exact: true })).toBeVisible();

  await page.getByRole("button", { name: "Record", exact: true }).click();
  await page.getByRole("button", { name: "Find form fields" }).click();
  await page.getByRole("checkbox", { name: "Confirm Email" }).check();
  await page.getByRole("checkbox", { name: "Confirm Password" }).check();
  await page.getByRole("button", { name: "Fill selected fields" }).click();

  const targetPage = editor.controller.page!;
  await expect(targetPage.getByLabel("Email", { exact: true })).toHaveValue(PRACTICE_ACCOUNT.email);
  await targetPage.getByRole("button", { name: "Sign in" }).click();
  await targetPage.getByRole("heading", { name: "Dashboard" }).waitFor();
  await page.getByRole("button", { name: "Finish" }).click();
  await page.getByRole("button", { name: "Insert recorded steps" }).click();

  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Unsaved changes")).toHaveCount(0);
}

test.beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "atomy-blocks-"));
  store = new WorkspaceStore(join(root, "workspace.sqlite"));
  editor = await startEditor({ store });
});

test.afterEach(async () => {
  await editor?.stop();
  store.close();
  rmSync(root, { recursive: true, force: true });
});

for (const target of TARGETS) {
  test.describe(`${target.name} shared login block (ST-13.1, BLK-01)`, () => {
    test("extracts a login block and binds it twice in one case", async ({ page }) => {
      await recordLogin(page, target.url);

      // --- the recorded sign-in becomes one named block -----------------------
      const steps = page.getByRole("listbox", { name: "Case steps" }).getByRole("option");
      const recorded = await steps.evaluateAll((nodes) =>
        nodes.map((node) => node.getAttribute("data-step-id")!),
      );
      expect(recorded.length).toBeGreaterThan(2);
      for (const id of recorded) {
        await page.getByRole("checkbox", { name: `Include ${id} in a block` }).check();
      }
      await page.getByLabel("Block ID").fill("BLK-LOGIN");
      await page.getByLabel("Block name").fill("Sign in");
      await page.getByRole("button", { name: "Make a block" }).click();

      // The editor lands on Blocks, where the new block is listed and previewed.
      await expect(page.getByRole("cell", { name: "BLK-LOGIN", exact: true })).toBeVisible();
      await page.getByRole("button", { name: "Open BLK-LOGIN" }).click();
      const preview = page.locator("#block-preview");
      await expect(preview).toContainText("the session username");
      await expect(preview).toContainText("the session password");
      // FORM-05: a preview names the alias, never the value.
      await expect(preview).not.toContainText(PRACTICE_ACCOUNT.password);
      await expect(preview).not.toContainText("{credential:");
      await expect(preview).not.toContainText("{input:");

      // --- the case now holds one reference in place of those steps -----------
      await go(page, "Case");
      await expect(steps).toHaveCount(1);
      await steps.first().click();
      await expect(page.locator("#block-reference")).toContainText("Sign in");
      const firstPin = (await page.locator("#block-pin").textContent())!;
      expect(firstPin).toContain("Pinned to revision");

      // --- a required input left unbound is reported, not accepted ------------
      await go(page, "Blocks");
      await page.getByRole("button", { name: "Open BLK-LOGIN" }).click();
      await page.getByLabel("qa-username (required)").selectOption("");
      await expect(page.locator("#block-binding-error")).toContainText("qa-username");
      await expect(page.getByRole("button", { name: "Insert this block" })).toBeDisabled();

      // --- bound properly, the same block goes in a second time ---------------
      await page.getByLabel("qa-username (required)").selectOption("{credential: qa.username}");
      await page.getByLabel("qa-password (required)").selectOption("{credential: qa.password}");
      await expect(page.locator("#block-binding-error")).toHaveCount(0);
      await page.getByRole("button", { name: "Insert this block" }).click();

      await expect(steps).toHaveCount(2);
      await steps.nth(1).click();
      const secondPin = (await page.locator("#block-pin").textContent())!;
      // BLK-02: both insertions pin the same revision, and neither says "latest".
      expect(secondPin).toBe(firstPin);

      // BLK-03: two insertions are two separate occurrences.
      const occurrences = await steps.evaluateAll((nodes) =>
        nodes.map((node) => node.getAttribute("data-step-id")!),
      );
      expect(new Set(occurrences).size).toBe(2);

      await page.getByRole("button", { name: "Save", exact: true }).click();
      await expect(page.getByText("Unsaved changes")).toHaveCount(0);

      // --- DATA-04: the saved case expands into distinct occurrence paths -----
      const saved = store.readActive(
        store.listCases(store.listWorkspaces()[0]!.id)[0]!.uuid,
      )!;
      const plan = freezePlan(saved, {
        baseUrl: target.url,
        resolveBlock: store.blockResolver(),
      });
      const paths = plan.steps.map((planned) => planned.occurrence);
      expect(new Set(paths).size).toBe(paths.length);
      expect(paths.filter((path) => path.includes(occurrences[0]!))).toHaveLength(
        paths.length / 2,
      );
      expect(plan.requiredCredentials).toEqual(["qa.password", "qa.username"]);

      // --- the usage report names the one case that depends on the block ------
      await go(page, "Blocks");
      await page.getByRole("button", { name: "Open BLK-LOGIN" }).click();
      await expect(page.locator("#block-usage")).toContainText("LOGIN-001");
      await expect(page.locator("#block-usage")).toContainText("2 occurrences");
      await expect(page.getByRole("cell", { name: "1 case" })).toBeVisible();
    });

    test("detaches one occurrence and upgrades only the case that accepts (AT-05)", async ({
      page,
    }) => {
      await recordLogin(page, target.url);

      // --- one block, bound twice in one case --------------------------------
      const steps = page.getByRole("listbox", { name: "Case steps" }).getByRole("option");
      const recorded = await steps.evaluateAll((nodes) =>
        nodes.map((node) => node.getAttribute("data-step-id")!),
      );
      for (const id of recorded) {
        await page.getByRole("checkbox", { name: `Include ${id} in a block` }).check();
      }
      await page.getByLabel("Block ID").fill("BLK-LOGIN");
      await page.getByLabel("Block name").fill("Sign in");
      await page.getByRole("button", { name: "Make a block" }).click();
      await page.getByRole("button", { name: "Open BLK-LOGIN" }).click();
      await page.getByRole("button", { name: "Insert this block" }).click();
      await expect(steps).toHaveCount(2);
      await page.getByRole("button", { name: "Save", exact: true }).click();
      await expect(page.getByText("Unsaved changes")).toHaveCount(0);

      // --- a second case binds the same block --------------------------------
      await go(page, "Library");
      await page.getByLabel("Case ID").fill("LOGIN-002");
      await page.getByLabel("Title").fill("Second journey");
      await page.getByRole("button", { name: "Create case" }).click();
      await page.getByRole("button", { name: "Open LOGIN-002" }).click();
      await go(page, "Blocks");
      await page.getByRole("button", { name: "Open BLK-LOGIN" }).click();
      await page.getByRole("button", { name: "Insert this block" }).click();
      await page.getByRole("button", { name: "Save", exact: true }).click();
      await expect(page.getByText("Unsaved changes")).toHaveCount(0);

      const workspaceId = store.listWorkspaces()[0]!.id;
      const blockUuid = store.listCases(workspaceId, { kind: "block" })[0]!.uuid;
      const firstRevision = store.readActiveBlock(blockUuid)!.revisionId;

      // --- detach the first occurrence of LOGIN-001 --------------------------
      await go(page, "Library");
      await page.getByRole("button", { name: "Open LOGIN-001" }).click();
      await steps.first().click();
      await expect(page.locator("#block-expanded")).toBeVisible();
      await page.getByRole("button", { name: "Detach this occurrence" }).click();

      // BLK-02: the copy is independent steps; the other occurrence is untouched.
      await expect(steps).toHaveCount(recorded.length + 1);
      const afterDetach = await steps.evaluateAll((nodes) =>
        nodes.map((node) => node.querySelector(".step-kind")!.textContent),
      );
      expect(afterDetach.filter((kind) => kind === "Block")).toHaveLength(1);
      await page.getByRole("button", { name: "Save", exact: true }).click();
      await expect(page.getByText("Unsaved changes")).toHaveCount(0);

      // --- publish a change to the block -------------------------------------
      const current = store.readActiveBlock(blockUuid)!;
      store.saveBlock(
        blockUuid,
        {
          ...current,
          steps: [
            ...current.steps,
            {
              id: "confirm-landing",
              kind: "assert",
              enabled: true,
              operator: "visible",
              target: { role: "heading", name: "Dashboard" },
            },
          ],
        },
        { expectedActiveRevisionId: firstRevision },
      );
      const secondRevision = store.readActiveBlock(blockUuid)!.revisionId;
      expect(secondRevision).not.toBe(firstRevision);

      // --- accept the upgrade for one case, decline it for the other ---------
      await go(page, "Blocks");
      await page.getByRole("button", { name: "Open BLK-LOGIN" }).click();
      await expect(page.locator("#block-upgrade-diff")).toContainText("step-added");
      await page.getByLabel("Upgrade LOGIN-002").check();
      await page.getByRole("button", { name: "Publish to the selected cases" }).click();

      await expect(page.locator("#block-upgrade-result")).toContainText("LOGIN-002 to v2");
      await expect(page.locator("#block-upgrade-declined")).toContainText("LOGIN-001");

      // --- the pins say exactly who moved ------------------------------------
      const usage = store.blockUsage(workspaceId, blockUuid);
      const byTcid = new Map(usage.map((row) => [row.tcid, row]));
      expect(byTcid.get("LOGIN-002")!.occurrences.every((o) => o.pinnedRevisionId === secondRevision)).toBe(
        true,
      );
      expect(byTcid.get("LOGIN-001")!.occurrences.every((o) => o.pinnedRevisionId === firstRevision)).toBe(
        true,
      );

      // LOGIN-001 keeps one reference and one independent copy; LOGIN-002 keeps its
      // single reference, moved to the newer revision as a new case revision.
      expect(byTcid.get("LOGIN-001")!.occurrences).toHaveLength(1);
      expect(byTcid.get("LOGIN-002")!.occurrences).toHaveLength(1);
      expect(byTcid.get("LOGIN-002")!.caseRevisionNumber).toBe(2);

      const detached = store.readActive(byTcid.get("LOGIN-001")!.caseUuid)!;
      const copies = detached.sections
        .flatMap((section) => section.steps)
        .filter((step) => step.detachedFrom !== undefined);
      expect(copies).toHaveLength(recorded.length);
      // The copy stayed where it was: the block's new step is not in it.
      expect(copies.some((step) => step.id === "confirm-landing")).toBe(false);
    });

    test("opens the source block from a reference and swaps it in place (BLK-03)", async ({
      page,
    }) => {
      await recordLogin(page, target.url);

      const steps = page.getByRole("listbox", { name: "Case steps" }).getByRole("option");
      const recorded = await steps.evaluateAll((nodes) =>
        nodes.map((node) => node.getAttribute("data-step-id")!),
      );
      for (const id of recorded) {
        await page.getByRole("checkbox", { name: `Include ${id} in a block` }).check();
      }
      await page.getByLabel("Block ID").fill("BLK-LOGIN");
      await page.getByLabel("Block name").fill("Sign in");
      await page.getByRole("button", { name: "Make a block" }).click();
      await expect(page.getByRole("cell", { name: "BLK-LOGIN", exact: true })).toBeVisible();

      // A second block with the same inputs, so a swap can carry them over.
      const workspaceId = store.listWorkspaces()[0]!.id;
      const original = store.readActiveBlock(
        store.listCases(workspaceId, { kind: "block" })[0]!.uuid,
      )!;
      const alternative = store.createBlock(workspaceId, "BLK-SSO", "Sign in with SSO");
      store.saveBlock(alternative, {
        ...original,
        uuid: alternative,
        id: "BLK-SSO",
        name: "Sign in with SSO",
      });

      // BLK-02: a reference opens the block it stands for.
      await go(page, "Case");
      await steps.first().click();
      await page.getByRole("button", { name: "Open the source block" }).click();
      await expect(page.getByRole("heading", { name: "Sign in", exact: true })).toBeVisible();
      await expect(page.locator("#block-preview")).toContainText("the session username");

      // BLK-03: the swap keeps the occurrence and carries compatible inputs over.
      await go(page, "Case");
      await steps.first().click();
      const before = await page.locator("#selected-step-id").textContent();
      await page.getByLabel("Swap for another block").selectOption({ label: "Sign in with SSO" });

      await expect(page.locator("#block-reference")).toContainText("Sign in with SSO");
      expect(await page.locator("#selected-step-id").textContent()).toBe(before);
      await expect(page.locator("#block-expanded")).toContainText("the session username");
      await expect(page.locator("#block-expanded")).not.toContainText("{input:");
    });

    test("a graph that cannot be resolved blocks the run with its path (AT-06)", async ({
      page,
    }) => {
      await recordLogin(page, target.url);

      const steps = page.getByRole("listbox", { name: "Case steps" }).getByRole("option");
      const recorded = await steps.evaluateAll((nodes) =>
        nodes.map((node) => node.getAttribute("data-step-id")!),
      );
      for (const id of recorded) {
        await page.getByRole("checkbox", { name: `Include ${id} in a block` }).check();
      }
      await page.getByLabel("Block ID").fill("BLK-LOGIN");
      await page.getByLabel("Block name").fill("Sign in");
      await page.getByRole("button", { name: "Make a block" }).click();
      await expect(page.getByRole("cell", { name: "BLK-LOGIN", exact: true })).toBeVisible();
      await go(page, "Case");
      await page.getByRole("button", { name: "Save", exact: true }).click();
      await expect(page.getByText("Unsaved changes")).toHaveCount(0);

      // The block the case pins is replaced by one that refers back to the case's
      // own block, closing a loop no browser should ever be launched for.
      const workspaceId = store.listWorkspaces()[0]!.id;
      const blockUuid = store.listCases(workspaceId, { kind: "block" })[0]!.uuid;
      const current = store.readActiveBlock(blockUuid)!;
      const caseUuid = store.listCases(workspaceId)[0]!.uuid;
      const saved = store.readActive(caseUuid)!;
      const pinned = saved.sections
        .flatMap((section) => section.steps)
        .find((step) => step.kind === "block")!;

      store.saveBlock(
        blockUuid,
        {
          ...current,
          revisionId: pinned.blockRef!.revisionId,
          steps: [
            ...current.steps,
            {
              id: "loop",
              kind: "block",
              enabled: true,
              occurrenceId: "loop",
              blockRef: pinned.blockRef!,
            },
          ],
        },
        { expectedActiveRevisionId: current.revisionId },
      );
      // The case still pins the first revision, so point it at the looping one.
      store.saveSnapshot(caseUuid, {
        ...saved,
        sections: saved.sections.map((section) => ({
          ...section,
          steps: section.steps.map((step) =>
            step.kind === "block"
              ? { ...step, blockRef: { ...step.blockRef!, revisionId: store.readActiveBlock(blockUuid)!.revisionId } }
              : step,
          ),
        })),
      });

      await go(page, "Library");
      await page.getByRole("button", { name: "Open LOGIN-001" }).click();
      await page.getByRole("button", { name: "Run", exact: true }).click();

      await expect(page.locator("#run-outcome")).toContainText("Blocked", { timeout: 60_000 });
      const reason = page.locator("#run-reason");
      await expect(reason).toContainText("refers back to itself");
      await expect(reason).toContainText("LOGIN-001 → ");
      await expect(reason).toContainText("BLK-LOGIN[loop]");
      // Nothing ran, so no step results were produced at all.
      await expect(page.getByRole("table", { name: "Run results" })).toHaveCount(0);
    });

    test("a bound block runs as the steps it stands for", async ({ page }) => {
      await recordLogin(page, target.url);

      const steps = page.getByRole("listbox", { name: "Case steps" }).getByRole("option");
      const recorded = await steps.evaluateAll((nodes) =>
        nodes.map((node) => node.getAttribute("data-step-id")!),
      );
      for (const id of recorded) {
        await page.getByRole("checkbox", { name: `Include ${id} in a block` }).check();
      }
      await page.getByLabel("Block ID").fill("BLK-LOGIN");
      await page.getByLabel("Block name").fill("Sign in");
      await page.getByRole("button", { name: "Make a block" }).click();
      await expect(page.getByRole("cell", { name: "BLK-LOGIN", exact: true })).toBeVisible();

      await go(page, "Case");
      await page.getByRole("button", { name: "Add check" }).click();
      await page.getByLabel("Target element").fill("Dashboard");
      await page.getByRole("button", { name: "Save", exact: true }).click();
      await expect(page.getByText("Unsaved changes")).toHaveCount(0);

      await page.getByRole("button", { name: "Run", exact: true }).click();
      await expect(page.locator("#run-outcome")).toContainText("Passed", { timeout: 90_000 });

      // The results read as the block's steps, with the alias and no secret.
      const results = page.getByRole("table", { name: "Run results" });
      await expect(results).toContainText("the session username");
      await expect(results).not.toContainText(PRACTICE_ACCOUNT.password);
    });
  });
}
