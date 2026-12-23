import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { WorkspaceStore } from "@atomy/backend";
import {
  detachOccurrence,
  expandCase,
  freezePlan,
  newUuid,
  setBlockPolicy,
  type BlockDefinition,
  type CaseDefinition,
  type Step,
} from "@atomy/core";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startEditor, type RunningEditor, stopRecording } from "../support/editor.js";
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
  await page.getByRole("button", { name: "Open browser" }).click();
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
  await stopRecording(page, "Sign in with the practice account.");
  await page.getByRole("button", { name: "Insert recorded steps" }).click();

  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Unsaved changes")).toHaveCount(0);
}

/**
 * PROJ-02: the list reads as numbered steps, so a block is made from whole steps.
 * Ticking a step includes every operation it runs.
 */
async function chooseEveryStep(page: Page): Promise<number> {
  const rows = page.getByRole("listbox", { name: "Case steps" }).getByRole("option");
  const ids = await rows.evaluateAll((nodes) =>
    nodes.map(
      (node) => node.getAttribute("data-step-id") ?? node.getAttribute("data-instruction-id")!,
    ),
  );
  for (const id of ids) {
    await page.getByRole("checkbox", { name: `Include ${id} in a block` }).check();
  }
  return ids.length;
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
      // REC-03: the recording confirmed one numbered step, and it runs several
      // operations. Opening it shows them.
      await expect(steps).toHaveCount(1);
      await page.getByRole("button", { name: "Expand step 1" }).click();
      expect(await steps.count()).toBeGreaterThan(3);
      await page.getByRole("button", { name: "Collapse step 1" }).click();

      expect(await chooseEveryStep(page)).toBe(1);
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
      expect(firstPin).toContain("Runs the latest published revision");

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
      // PROJ-05: both insertions are new references, so both follow the block.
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
      await chooseEveryStep(page);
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
      for (const row of store.listCases(workspaceId, { kind: "case" })) {
        let definition = store.readActive(row.uuid)!;
        for (const step of definition.sections.flatMap((section) => section.steps)) {
          if (step.kind !== "block") continue;
          definition = setBlockPolicy(definition, step.occurrenceId!, store.readActiveBlock(blockUuid)!, "pinned").definition;
        }
        store.saveSnapshot(row.uuid, { ...definition, revisionId: newUuid() }, {
          expectedActiveRevisionId: row.activeRevisionId,
        });
      }
      // What a detached copy of this revision is made of.
      const blockOperations = store.readActiveBlock(blockUuid)!.steps.length;

      // --- detach the first occurrence of LOGIN-001 --------------------------
      await go(page, "Library");
      await page.getByRole("button", { name: "Open LOGIN-001" }).click();
      await steps.first().click();
      await expect(page.locator("#block-expanded")).toBeVisible();
      await page.getByRole("button", { name: "Detach from block" }).click();

      // PROJ-05: the whole block row became the copied steps, each numbered in its
      // own right; the other occurrence is untouched.
      await expect(steps).toHaveCount(blockOperations + 1);
      const detachedRows = await steps.evaluateAll((nodes) =>
        nodes.slice(0, -1).map((node) => node.querySelector(".step-kind")!.textContent),
      );
      expect(detachedRows).toHaveLength(blockOperations);
      expect(detachedRows).not.toContain("Block");
      // The last step is still the shared block, exactly as it was.
      await expect(steps.last()).toContainText("Block");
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

      await expect(page.locator("#block-upgrade-result")).toContainText("LOGIN-002 to v3");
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
      expect(byTcid.get("LOGIN-002")!.caseRevisionNumber).toBe(3);

      const detached = store.readActive(byTcid.get("LOGIN-001")!.caseUuid)!;
      const copies = detached.sections
        .flatMap((section) => section.steps)
        .filter((step) => step.detachedFrom !== undefined);
      expect(copies).toHaveLength(blockOperations);
      // The copy stayed where it was: the block's new step is not in it.
      expect(copies.some((step) => step.id === "confirm-landing")).toBe(false);
    });

    test("opens the source block from a reference and swaps it in place (BLK-03)", async ({
      page,
    }) => {
      await recordLogin(page, target.url);

      const steps = page.getByRole("listbox", { name: "Case steps" }).getByRole("option");
      await chooseEveryStep(page);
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
      await chooseEveryStep(page);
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
      await chooseEveryStep(page);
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

// ---------------------------------------------------------------------------
// ST-9.1: a block inserted while recording runs at the live page first.
// ---------------------------------------------------------------------------

/** NAV-01: a self-starting block that opens its own absolute page. */
function loginBlockDefinition(uuid: string, url: string): Omit<BlockDefinition, "revisionId"> {
  return {
    schemaVersion: 1,
    kind: "block",
    uuid,
    id: "BLK-LOGIN",
    name: "Login",
    description: "Sign in with the practice account.",
    inputs: [
      { name: "qa-username", type: "credential", required: true },
      { name: "qa-password", type: "credential", required: true },
    ],
    steps: [
      { id: "open", kind: "action", enabled: true, action: "goto", value: `${url}/login` },
      {
        id: "user",
        kind: "action",
        enabled: true,
        action: "fill",
        target: { label: "Email" },
        value: "{input: qa-username}",
      },
      {
        id: "secret",
        kind: "action",
        enabled: true,
        action: "fill",
        target: { label: "Password" },
        value: "{input: qa-password}",
      },
      {
        id: "submit",
        kind: "action",
        enabled: true,
        action: "click",
        target: { role: "button", name: "Sign in" },
      },
      {
        id: "landed",
        kind: "assert",
        enabled: true,
        property: "visibility",
        operator: "visible",
        target: { role: "heading", name: "Dashboard" },
      },
    ],
  };
}

/** NAV-01: a current-page block. It has no opening navigation of its own. */
function detailsBlockDefinition(uuid: string): Omit<BlockDefinition, "revisionId"> {
  return {
    schemaVersion: 1,
    kind: "block",
    uuid,
    id: "BLK-DETAILS",
    name: "Fill customer details",
    description: "Put the customer on the premium plan with weekly updates.",
    inputs: [
      {
        name: "plan",
        type: "choice",
        required: true,
        allowed: ["Starter", "Standard", "Premium"],
        default: "Premium",
      },
    ],
    steps: [
      {
        id: "plan",
        kind: "action",
        enabled: true,
        action: "select",
        target: { label: "Plan" },
        value: "{input: plan}",
      },
      {
        id: "updates",
        kind: "action",
        enabled: true,
        action: "check",
        target: { label: "Send product updates" },
      },
      {
        id: "frequency",
        kind: "action",
        enabled: true,
        action: "select",
        target: { label: "Notification frequency" },
        value: "Weekly",
      },
    ],
  };
}

async function insertBlock(page: Page, blockId: string): Promise<void> {
  await go(page, "Blocks");
  await page.getByRole("button", { name: `Open ${blockId}` }).click();
  await page.getByRole("button", { name: "Insert this block" }).click();
}

test.describe("inserting a block into a live recording (ST-9.1, MVP-26)", () => {
  test("Login supplies the one start, and a current-page block reuses the open form", async ({
    page,
  }) => {
    const loginUuid = store.createBlock(editor.workspaceId, "BLK-LOGIN", "Login");
    store.saveBlock(loginUuid, {
      ...loginBlockDefinition(loginUuid, VITE_URL),
      revisionId: randomUUID(),
    });
    const detailsUuid = store.createBlock(editor.workspaceId, "BLK-DETAILS", "Fill customer details");
    store.saveBlock(detailsUuid, {
      ...detailsBlockDefinition(detailsUuid),
      revisionId: randomUUID(),
    });

    await page.goto(editor.url);
    await page.getByLabel("Username / Email").fill(PRACTICE_ACCOUNT.email);
    await page.getByLabel("Password", { exact: true }).fill(PRACTICE_ACCOUNT.password);
    await page.getByRole("button", { name: "Use these credentials" }).click();
    await page.getByLabel("Target URL").fill(`${VITE_URL}/customers`);
    await page.getByRole("button", { name: "Open browser" }).click();
    await expect(page.getByText("Target open", { exact: true })).toBeVisible();

    await page.getByRole("button", { name: "Record", exact: true }).click();
    await expect.poll(() => editor.recorder.mode).toBe("recording");
    const targetPage = editor.controller.page!;

    // --- Login goes in first, and the block runs rather than being copied -----
    await insertBlock(page, "BLK-LOGIN");
    await expect.poll(() => editor.recorder.pendingOperations).toBe(1);
    await targetPage.getByRole("heading", { name: "Dashboard" }).waitFor();

    // NAV-01: the block opened its own page, so the start suggested when recording
    // began gives way to it. One reference, and no navigation beside it.
    const afterLogin = editor.recorder.steps();
    expect(afterLogin).toHaveLength(1);
    expect(afterLogin[0]!.step.kind).toBe("block");

    // PROJ-05: Save Step offers the wording saved with the block.
    await page.locator("#save-step").click();
    await expect(page.locator("#step-instruction")).toHaveValue(
      "Sign in with the practice account.",
    );
    await page.locator("#confirm-save-step").click();
    await expect.poll(() => editor.recorder.boundaries.length).toBe(1);

    // --- the same current-page block on two different customers --------------
    for (const customer of ["Ada Fairweather", "Bruno Castellan"]) {
      await targetPage.getByRole("button", { name: "Customers", exact: true }).click();
      await targetPage.getByRole("button", { name: `View ${customer}` }).click();
      await targetPage.getByRole("heading", { name: customer }).waitFor();
      const opened = targetPage.url();

      await insertBlock(page, "BLK-DETAILS");
      await expect
        .poll(() => editor.recorder.steps().filter((entry) => entry.step.kind === "block").length)
        .toBe(customer === "Ada Fairweather" ? 2 : 3);

      // MVP-26: the block used the form this case had already opened. It never
      // sent the browser back to the customer it was recorded against.
      expect(targetPage.url()).toBe(opened);
      await expect(targetPage.getByLabel("Plan", { exact: true })).toHaveValue("Premium");

      // PROJ-05: this step is navigation as well as the block, so it keeps the
      // analyst's own wording rather than the block's.
      await page.locator("#save-step").click();
      await expect(page.locator("#step-instruction")).toHaveValue("");
      await page.locator("#step-instruction").fill(`Set up ${customer}.`);
      await page.locator("#confirm-save-step").click();
    }

    // --- the recording becomes a case, and each use stays its own ------------
    await stopRecording(page, "Finish up.");
    await page.getByRole("button", { name: "Insert recorded steps" }).click();

    await page.locator("#publish-title").fill("Set up two customers");
    await page.locator("#publish-tcid").fill("M3-009");
    await page.locator("#publish-recording").click();
    await expect.poll(() => store.listCases(editor.workspaceId, {}).length).toBe(1);

    const saved = store.listCases(editor.workspaceId, {})[0]!;
    const definition = store.readActive(saved.uuid)!;
    const steps = definition.sections.flatMap((section) => section.steps);
    const references = steps.filter((step) => step.kind === "block");
    expect(references).toHaveLength(3);
    // BLK-03: three uses, three occurrences, two of them the same block.
    expect(new Set(references.map((step) => step.occurrenceId)).size).toBe(3);
    expect(references.filter((step) => step.blockRef?.id === "BLK-DETAILS")).toHaveLength(2);
    // NAV-01: exactly one opening navigation, and the block is the one that has it.
    expect(steps.filter((step) => step.action === "goto")).toHaveLength(0);

    // --- replayed, every operation runs once ---------------------------------
    await page.getByRole("button", { name: "Run", exact: true }).click();
    await expect(page.locator("#run-outcome")).toContainText("Passed", { timeout: 120_000 });
    const results = page.getByRole("table", { name: "Run results" });
    // RUN-01: every operation of the resolved graph ran, and each of them once.
    const expanded = expandCase(definition, store.blockResolver());
    await expect(results.getByRole("row")).toHaveCount(expanded.length + 1);
    await expect(results).not.toContainText(PRACTICE_ACCOUNT.password);
  });

  test("an unbound required input is refused before the browser is touched", async ({ page }) => {
    const detailsUuid = store.createBlock(editor.workspaceId, "BLK-DETAILS", "Fill customer details");
    store.saveBlock(detailsUuid, {
      ...detailsBlockDefinition(detailsUuid),
      revisionId: randomUUID(),
    });

    await page.goto(editor.url);
    await page.getByLabel("Target URL").fill(`${VITE_URL}/login`);
    await page.getByRole("button", { name: "Open browser" }).click();
    await expect(page.getByText("Target open", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Record", exact: true }).click();
    await expect.poll(() => editor.recorder.mode).toBe("recording");

    await go(page, "Blocks");
    await page.getByRole("button", { name: "Open BLK-DETAILS" }).click();
    await page.getByLabel("plan (required)").selectOption("");
    await expect(page.locator("#block-binding-error")).toContainText("plan");
    await expect(page.getByRole("button", { name: "Insert this block" })).toBeDisabled();

    // Nothing ran, so the recording is exactly as it was.
    expect(editor.recorder.pendingOperations).toBe(0);
    expect(editor.recorder.mode).toBe("recording");
  });
});

test.describe("Save as Block from the editor (ST-10.2, PROJ-05)", () => {
  test("stages a block built in the editor, drops it on undo and publishes it once", async ({
    page,
  }) => {
    await page.goto(editor.url);

    // A first ordinary step, so the case still exists once the block step is undone.
    await page.locator("#add-after").click();
    await page.locator("#builder-add-action").click();
    await page.locator("#builder-save-step").click();
    await page.getByRole("dialog", { name: "Save Step" }).waitFor();
    await page.locator("#step-instruction").fill("Open the customer list.");
    await page.locator("#confirm-save-step").click();

    await page.locator("#add-after").click();
    await page.locator("#builder-add-action").click();
    await page.locator("#builder-add-check").click();
    await page.locator("#builder-save-step").click();
    await page.getByRole("dialog", { name: "Save Step" }).waitFor();
    await page.locator("#step-instruction").fill("Open the customer form.");
    await page.locator("#save-as-block").check();
    await page.locator("#block-name").fill("Open the form");
    await page.locator("#confirm-save-step").click();

    // PROJ-05: the second step is now one reference, and the definition is staged.
    const rows = page.getByRole("listbox", { name: "Case steps" }).getByRole("option");
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(1)).toContainText("Block");
    await expect(page.locator("#publish-count")).toContainText("1 case and 1 new block");

    // Undoing takes the staged definition with it: nothing is published for a step
    // that is no longer there.
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(rows).toHaveCount(1);
    await expect(page.locator("#publish-count")).not.toContainText("new block");
    await page.getByRole("button", { name: "Redo" }).click();
    await expect(page.locator("#publish-count")).toContainText("1 case and 1 new block");

    await page.locator("#publish-title").fill("Open and check the form");
    await page.locator("#publish-tcid").fill("M4-001");
    await page.locator("#publish-recording").click();

    await expect.poll(() => store.listCases(editor.workspaceId, {}).length).toBe(1);
    const blocks = store.listCases(editor.workspaceId, { kind: "block" });
    expect(blocks.map((row) => row.name)).toEqual(["Open the form"]);
    expect(store.readActiveBlock(blocks[0]!.uuid)?.steps).toHaveLength(2);
    // The published case keeps the reference and the step it was built from.
    const saved = store.readActive(store.listCases(editor.workspaceId, {})[0]!.uuid)!;
    const steps = saved.sections.flatMap((section) => section.steps);
    expect(steps.filter((step) => step.kind === "block")).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// ST-12.1: a block use is read in the case and separated from its source there.
// ---------------------------------------------------------------------------

/** A two-step block, used twice by the case below. */
function billingBlock(uuid: string): Omit<BlockDefinition, "revisionId"> {
  return {
    schemaVersion: 1,
    kind: "block",
    uuid,
    id: "BLK-BILLING",
    name: "Fill customer details",
    inputs: [],
    steps: [
      {
        id: "contact",
        kind: "action",
        enabled: true,
        action: "fill",
        target: { label: "Email" },
        value: "ada@example.test",
      },
      {
        id: "billing",
        kind: "action",
        enabled: true,
        action: "fill",
        target: { label: "Billing address" },
        value: "12 Market Street",
      },
    ],
  };
}

function caseUsingTwice(uuid: string, block: { uuid: string; revisionId: string }): CaseDefinition {
  const use = (occurrenceId: string): Step => ({
    id: occurrenceId,
    kind: "block",
    enabled: true,
    occurrenceId,
    blockRef: {
      uuid: block.uuid,
      revisionId: block.revisionId,
      id: "BLK-BILLING",
      name: "Fill customer details",
      follow: "latest",
    },
  });
  return {
    schemaVersion: 1,
    kind: "case",
    uuid,
    id: "CUST-001",
    name: "Register a customer",
    revisionId: randomUUID(),
    sections: [
      {
        id: "main",
        name: "Main",
        steps: [
          { id: "open", kind: "action", enabled: true, action: "goto", value: `${VITE_URL}/login` },
          use("details-1"),
          use("details-2"),
          { id: "submit", kind: "manual", enabled: true, description: "Submit the registration." },
        ],
      },
    ],
  };
}

test.describe("reading and separating one block use (ST-12.1, MVP-11)", () => {
  let blockUuid: string;
  let caseUuid: string;

  test.beforeEach(async () => {
    blockUuid = store.createBlock(editor.workspaceId, "BLK-BILLING", "Fill customer details");
    const block = store.saveBlock(blockUuid, {
      ...billingBlock(blockUuid),
      revisionId: randomUUID(),
    });
    caseUuid = store.createCase(editor.workspaceId, "CUST-001", "Register a customer");
    store.saveSnapshot(
      caseUuid,
      caseUsingTwice(caseUuid, { uuid: blockUuid, revisionId: block.revisionId }),
    );
  });

  test("shows the boundary, the owner and the policy, and separates one use only", async ({
    page,
  }) => {
    const before = JSON.stringify(store.readActiveBlock(blockUuid));
    await page.goto(editor.url);
    await go(page, "Library");
    await page.getByRole("button", { name: "Open CUST-001" }).click();

    const steps = page.getByRole("listbox", { name: "Case steps" }).getByRole("option");
    await expect(steps).toHaveCount(4);

    // --- PROJ-05: a collapsed use still says what it stands for ---------------
    const secondUse = steps.nth(2);
    await expect(secondUse).toContainText("Fill customer details");
    await expect(secondUse).toContainText("Block · 2 steps");

    // --- it expands in place, numbered under the step it belongs to -----------
    await page.getByRole("button", { name: "Expand block 3" }).click();
    await expect(steps).toHaveCount(6);
    const children = page.locator(".block-child");
    await expect(children).toHaveCount(2);
    await expect(children.nth(0)).toContainText("3.1");
    await expect(children.nth(1)).toContainText("3.2");
    // The first use is untouched by opening the second.
    await expect(page.locator('[data-occurrence^="' + caseUuid + '/main/details-1"]')).toHaveCount(0);

    // --- a child reads as the block's, not the case's ------------------------
    await children.nth(1).click();
    await expect(page.locator("#block-child-owner")).toContainText("Fill customer details");
    await expect(page.locator("#block-child-owner")).toContainText("Used by 1 case");
    await expect(page.locator("#block-child-policy")).toContainText("follows the latest version");
    await expect(page.locator("#block-child-readonly")).toBeVisible();
    // MVP-11: a child offers no editable property of its own.
    await expect(page.getByLabel("Target element")).toHaveCount(0);

    // --- a duplicate is a new use of the same block --------------------------
    await page.getByRole("button", { name: "Collapse block 3" }).click();
    await expect(steps).toHaveCount(4);
    await secondUse.click();
    await expect(page.locator("#block-usage-count")).toContainText("Used by 1 case");
    await expect(page.locator("#block-policy")).toContainText("follows the latest version");
    await page.getByRole("button", { name: "Duplicate step" }).click();
    await expect(steps).toHaveCount(5);

    const occurrences = await steps.evaluateAll((nodes) =>
      nodes.map((node) => node.getAttribute("data-step-id")),
    );
    expect(new Set(occurrences.filter((id) => id !== null)).size).toBe(occurrences.length);
    await expect(steps.nth(3)).toContainText("Block · 2 steps");

    // Deleting that use leaves the definition and the other uses alone.
    await page.getByRole("button", { name: "Delete step" }).click();
    await expect(steps).toHaveCount(4);
    expect(JSON.stringify(store.readActiveBlock(blockUuid))).toBe(before);

    // --- detach the second use, and only the second --------------------------
    await steps.nth(2).click();
    await page.getByRole("button", { name: "Detach from block" }).click();
    // PROJ-05: the row became the two copied steps, renumbered in place.
    await expect(steps).toHaveCount(5);

    // The first use is still a reference; the second is two ordinary steps.
    await expect(steps.nth(1)).toContainText("Block · 2 steps");
    await expect(steps.nth(2)).not.toContainText("Block ·");
    await expect(steps.nth(3)).not.toContainText("Block ·");
    // The copies took the numbers the row held, and the case renumbered around them.
    await expect(steps.nth(2)).toContainText("3");
    await expect(steps.nth(3)).toContainText("4");
    await expect(steps.nth(4)).toContainText("5");

    // --- editing the copy leaves the block and the other use alone -----------
    await steps.nth(3).click();
    await page.locator("#step-description").fill("Enter the new billing address.");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByText("Unsaved changes")).toHaveCount(0);

    expect(JSON.stringify(store.readActiveBlock(blockUuid))).toBe(before);
    const saved = store.readActive(caseUuid)!;
    const written = saved.sections.flatMap((section) => section.steps);
    const copies = written.filter((step) => step.detachedFrom !== undefined);
    expect(copies).toHaveLength(2);
    // BLK-02: the copies have their own identities, and the other use still links.
    expect(new Set(copies.map((step) => step.id)).size).toBe(2);
    expect(copies.some((step) => step.id === "contact" || step.id === "billing")).toBe(false);
    expect(copies[1]?.description).toBe("Enter the new billing address.");
    expect(written.filter((step) => step.kind === "block").map((step) => step.occurrenceId)).toEqual([
      "details-1",
    ]);
  });
});

function sharedLogin(uuid: string, baseUrl: string): BlockDefinition {
  return {
    schemaVersion: 1,
    kind: "block",
    uuid,
    id: "BLK-LOGIN",
    name: "Login",
    revisionId: newUuid(),
    inputs: [],
    steps: [
      { id: "open", kind: "action", enabled: true, action: "goto", value: `${baseUrl}/login` },
      { id: "press", kind: "action", enabled: true, action: "click", target: { role: "button", name: "Sign in" } },
    ],
  };
}

function caseOn(uuid: string, tcid: string, blockRef: NonNullable<Step["blockRef"]>): CaseDefinition {
  return {
    schemaVersion: 1,
    kind: "case",
    uuid,
    id: tcid,
    name: tcid,
    revisionId: newUuid(),
    sections: [
      {
        id: "main",
        name: "Main",
        steps: [{ id: "use", kind: "block", enabled: true, occurrenceId: "use", blockRef }],
      },
    ],
  };
}

test.describe("publishing a shared fix from a case (ST-12.3, MVP-28)", () => {
  function seed(followers: number, pinned: number) {
    const workspaceId = store.listWorkspaces()[0]!.id;
    const blockUuid = store.createBlock(workspaceId, "BLK-LOGIN", "Login");
    const revisionId = store.saveBlock(blockUuid, sharedLogin(blockUuid, VITE_URL)).revisionId;
    const add = (tcid: string, follow: "latest" | "pinned") => {
      const uuid = store.createCase(workspaceId, tcid, tcid);
      store.saveSnapshot(uuid, caseOn(uuid, tcid, { uuid: blockUuid, revisionId, id: "BLK-LOGIN", name: "Login", follow }));
      return uuid;
    };
    for (let index = 1; index <= followers; index += 1) add(`F-${String(index).padStart(2, "0")}`, "latest");
    for (let index = 1; index <= pinned; index += 1) add(`P-${index}`, "pinned");
    return { workspaceId, blockUuid, revisionId, add };
  }

  async function openChild(page: Page): Promise<void> {
    await page.goto(editor.url);
    await go(page, "Library");
    await page.getByRole("button", { name: "Open F-01" }).click();
    await page.getByRole("button", { name: "Expand block 1" }).click();
    await page.getByRole("listbox", { name: "Case steps" }).getByRole("option").nth(2).click();
  }

  test("previews the impact, refuses a stale review and moves only followers", async ({ page }) => {
    const { workspaceId, blockUuid, revisionId, add } = seed(34, 3);
    const detached = store.createCase(workspaceId, "D-1", "D-1");
    store.saveSnapshot(
      detached,
      detachOccurrence(
        caseOn(detached, "D-1", { uuid: blockUuid, revisionId, id: "BLK-LOGIN", name: "Login", follow: "latest" }),
        "use",
        store.blockResolver(),
      ),
    );
    const detachedBefore = JSON.stringify(store.readActive(detached));
    await openChild(page);
    await page.locator("#edit-shared-block").click();
    await expect(page.getByRole("heading", { name: "Editing shared block · Login" })).toBeVisible();
    await expect(page.locator("#save-case")).toHaveCount(0);

    const rename = async (): Promise<void> => {
      await page.getByRole("listbox", { name: "Case steps" }).getByRole("option").nth(1).click();
      await page.getByLabel("Target element").fill("Continue");
    };
    await rename();
    await page.locator("#save-shared-block").click();
    await expect(page.locator("#block-review-following")).toContainText("34 cases follow");
    await expect(page.locator("#block-review-pinned")).toContainText("3 cases are pinned");
    await page.getByRole("button", { name: "View affected cases" }).click();
    await expect(page.locator("#block-review-cases li")).toHaveCount(37);
    await page.locator("#block-review").getByRole("button", { name: "Cancel" }).click();
    expect(store.readActiveBlock(blockUuid)?.revisionId).toBe(revisionId);

    await page.locator("#save-shared-block").click();
    await expect(page.locator("#block-review")).toBeVisible();
    add("F-35", "latest");
    await page.locator("#confirm-shared-block").click();
    await expect(page.locator("#shared-block-error")).toContainText("Review the block again");
    expect(store.readActiveBlock(blockUuid)?.revisionId).toBe(revisionId);

    await page.locator("#save-shared-block").click();
    await expect(page.locator("#block-review-following")).toContainText("35 cases follow");
    await page.locator("#confirm-shared-block").click();
    await expect(page.getByRole("heading", { name: /Editing shared block/ })).toHaveCount(0);

    const resolve = store.blockResolver();
    const labelOf = (follow: "latest" | "pinned") =>
      resolve({ uuid: blockUuid, revisionId, follow })?.steps[1]?.target?.name;
    expect(labelOf("latest")).toBe("Continue");
    expect(labelOf("pinned")).toBe("Sign in");
    expect(store.history(blockUuid)).toHaveLength(2);
    expect(JSON.stringify(store.readActive(detached))).toBe(detachedBefore);
  });

  test("pins one use and returns it to latest", async ({ page }) => {
    const { workspaceId, revisionId } = seed(1, 0);
    await page.goto(editor.url);
    await go(page, "Library");
    await page.getByRole("button", { name: "Open F-01" }).click();
    await page.getByRole("listbox", { name: "Case steps" }).getByRole("option").first().click();

    const saved = () =>
      store.readActive(store.listCases(workspaceId, { kind: "case" })[0]!.uuid)!.sections[0]!.steps[0]!.blockRef;
    await page.getByLabel("Block version").selectOption(revisionId);
    await expect(page.locator("#block-policy")).toContainText("pinned");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect.poll(() => saved()?.follow).toBe("pinned");

    await page.getByLabel("Block version").selectOption("latest");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect.poll(() => saved()?.follow).toBe("latest");
  });

  test("records over a click inside the block after replaying what precedes it", async ({ page }) => {
    const { blockUuid, revisionId } = seed(1, 0);
    await page.goto(editor.url);
    await page.getByLabel("Target URL").fill(`${VITE_URL}/login`);
    await page.getByRole("button", { name: "Open browser" }).click();
    await expect(page.getByText("Target open", { exact: true })).toBeVisible();
    await go(page, "Library");
    await page.getByRole("button", { name: "Open F-01" }).click();
    await page.getByRole("button", { name: "Expand block 1" }).click();
    await page.getByRole("listbox", { name: "Case steps" }).getByRole("option").nth(2).click();
    await page.locator("#edit-shared-block").click();

    await page.getByRole("listbox", { name: "Case steps" }).getByRole("option").nth(1).click();
    await page.getByRole("button", { name: "Record over this step" }).click();
    await page.locator("#start-prepared-recording").click();
    await expect(page.getByText("Recording", { exact: true })).toBeVisible();
    const target = editor.controller.page!;
    await expect(target).toHaveURL(`${VITE_URL}/login`);
    await target.getByRole("button", { name: "Sign in" }).click();
    await page.getByRole("button", { name: "Finish" }).click();
    await page.locator("#accept-replacement").click();

    await page.locator("#save-shared-block").click();
    await page.locator("#confirm-shared-block").click();
    await expect(page.getByRole("heading", { name: /Editing shared block/ })).toHaveCount(0);
    const published = store.readActiveBlock(blockUuid)!;
    expect(published.revisionId).not.toBe(revisionId);
    expect(published.steps.map((step) => step.action)).toEqual(["goto", "click"]);
  });
});

test.describe("fixing a shared block from its failing step (ST-12.3, MVP-11)", () => {
  test("opens the nested step from a current and a past result, then edits its owner", async ({ page }) => {
    const workspaceId = store.listWorkspaces()[0]!.id;
    const inner = store.createBlock(workspaceId, "BLK-LOGIN", "Login");
    const broken = sharedLogin(inner, VITE_URL);
    const innerRevision = store.saveBlock(inner, {
      ...broken,
      steps: [broken.steps[0]!, { ...broken.steps[1]!, target: { role: "button", name: "Log on" } }],
    }).revisionId;
    const outer = store.createBlock(workspaceId, "BLK-START", "Start");
    const outerRevision = store.saveBlock(outer, {
      ...sharedLogin(outer, VITE_URL),
      id: "BLK-START",
      name: "Start",
      steps: [
        {
          id: "nested",
          kind: "block",
          enabled: true,
          occurrenceId: "nested",
          blockRef: { uuid: inner, revisionId: innerRevision, id: "BLK-LOGIN", name: "Login", follow: "latest" },
        },
      ],
    }).revisionId;
    const caseUuid = store.createCase(workspaceId, "F-01", "F-01");
    store.saveSnapshot(
      caseUuid,
      caseOn(caseUuid, "F-01", {
        uuid: outer,
        revisionId: outerRevision,
        id: "BLK-START",
        name: "Start",
        follow: "latest",
      }),
    );

    await page.goto(editor.url);
    await page.getByLabel("Target URL").fill(`${VITE_URL}/login`);
    await page.getByRole("button", { name: "Open browser" }).click();
    await expect(page.getByText("Target open", { exact: true })).toBeVisible();
    await go(page, "Library");
    await page.getByRole("button", { name: "Open F-01" }).click();
    await page.getByRole("button", { name: "Run", exact: true }).click();
    await expect(page.locator("#run-outcome")).toContainText("Failed", { timeout: 60_000 });

    const failing = page.getByRole("button", { name: /^Go to failing step/ });
    await failing.click();
    await expect(page.locator("#block-child")).toContainText("Log on");
    await expect(page.locator("#block-child-owner")).toContainText("Login");
    await expect(page.locator("#edit-shared-block")).toBeFocused();

    await go(page, "Library");
    await page.getByRole("button", { name: "Open F-01" }).click();
    await expect(failing).toHaveCount(0);
    await go(page, "Library");
    await page.getByRole("button", { name: /^Open run from/ }).click();
    await expect(page.locator("#run-readonly")).toBeVisible();
    await go(page, "Case");
    await failing.click();
    await expect(page.locator("#block-child")).toContainText("Log on");

    await page.locator("#edit-shared-block").click();
    await expect(page.getByRole("heading", { name: "Editing shared block · Login" })).toBeVisible();
    await expect(page.getByLabel("Target element")).toHaveValue("Log on");
    await page.getByLabel("Target element").fill("Sign in");
    await page.locator("#save-shared-block").click();
    await page.locator("#confirm-shared-block").click();
    await expect(page.getByRole("heading", { name: /Editing shared block/ })).toHaveCount(0);
    expect(store.readActiveBlock(inner)!.steps[1]!.target?.name).toBe("Sign in");
    expect(store.readActiveBlock(outer)!.revisionId).toBe(outerRevision);
  });
});
