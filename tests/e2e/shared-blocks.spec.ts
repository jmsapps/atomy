import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { WorkspaceStore } from "@atomy/backend";
import {
  detachOccurrence,
  expandCase as expandDefinition,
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
import { openAt, publishCase, reviewStep, startEditor, stopRecording, type RunningEditor } from "../support/editor.js";
import {
  clickStep,
  editCase,
  expandBlock,
  expandCase,
  expectOutcome,
  goBack,
  insertStep,
  openProject,
  runCase,
  saveCase,
  seedCase,
  showCollection,
  startPreparedRecording,
  stepAction,
  stepRows,
} from "../support/manager.js";
import { PRACTICE_ACCOUNT, VITE_URL } from "../support/practice.js";
import { useEnvironment } from "../support/environments.js";

let editor: RunningEditor;
let root: string;
let store: WorkspaceStore;

const CREDENTIALS = { username: PRACTICE_ACCOUNT.email, password: PRACTICE_ACCOUNT.password };

const blockRows = () => store.listCases(editor.workspaceId, { kind: "block" });
const caseRows = () => store.listCases(editor.workspaceId, { kind: "case" });
const caseUuidOf = (tcid: string) => store.findByTcid(editor.workspaceId, tcid)!.uuid;
const blockChildren = (page: Page) => page.locator("[data-occurrence]");
const selectedId = (page: Page) => page.locator("#selected-step-id").getAttribute("data-step-id");

async function recordLogin(page: Page): Promise<void> {
  editor.recorder.setCredentials(CREDENTIALS);
  await openAt(editor, `${VITE_URL}/login`);
  await editor.panel.press("Record");
  await expect.poll(() => editor.recorder.mode).toBe("recording");
  const target = editor.controller.page!;
  const fields = await editor.recorder.discoverFields(target);
  await editor.recorder.fillConfirmed(
    target,
    fields.flatMap(({ selector, proposed }) => (proposed === null ? [] : [{ selector, credential: proposed }])),
  );
  await expect(target.getByLabel("Email", { exact: true })).toHaveValue(PRACTICE_ACCOUNT.email);
  await expect(target.getByLabel("Password", { exact: true })).toHaveValue(PRACTICE_ACCOUNT.password);
  await target.getByRole("button", { name: "Sign in" }).click();
  await target.getByRole("heading", { name: "Dashboard" }).waitFor();
  await stopRecording(editor, page, "Sign in with the practice account.");
  await publishCase(editor, "Successful login", "LOGIN-001");
  await openEditor(page, "LOGIN-001");
}

async function openEditor(page: Page, tcid: string): Promise<void> {
  await openProject(page, editor);
  await editCase(page, tcid);
}

async function openBlock(page: Page, name: string): Promise<void> {
  await openProject(page, editor);
  await showCollection(page, "Blocks");
  await page.getByRole("button", { name: `Details for ${name}` }).click();
}

async function extractLogin(page: Page): Promise<void> {
  await stepRows(page).first().click();
  await stepAction(page, "Extract block");
  await page.getByLabel("Block name").fill("Sign in");
  await page.locator("#extraction").getByRole("button", { name: "Extract block" }).click();
  await expect(page.locator("#block-reference")).toHaveText("Sign in");
}

async function addBlockStep(page: Page, name: string): Promise<void> {
  await page.getByLabel("Insert block").selectOption({ label: name });
  await page.getByRole("button", { name: "Save Step" }).click();
  await expect(page.locator("#new-step")).toHaveCount(0);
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

test("discarding block changes restores the saved block and stays in the editor", async ({ page }) => {
  const uuid = store.createBlock(editor.workspaceId, "BLK-1", "Recovery options");
  store.saveBlock(uuid, {
    schemaVersion: 2, kind: "block", uuid, id: "BLK-1", name: "Recovery options", revisionId: newUuid(), inputs: [],
    steps: [
      { enabled: true, ...clickStep("show", "Show recovery options") },
      { enabled: true, ...clickStep("hide", "Hide recovery options") },
    ],
  });
  await openProject(page, editor);
  await showCollection(page, "Blocks");
  await (await expandBlock(page, "Recovery options")).getByRole("button", { name: "Edit Recovery options" }).click();
  await expect(stepRows(page)).toHaveCount(2);
  await expect(page.locator("#discard-changes")).toHaveCount(0);
  await stepRows(page).first().click();
  await stepAction(page, "Delete step");
  await expect(stepRows(page)).toHaveCount(1);

  await page.locator("#discard-changes").click();
  await page.getByRole("dialog").getByRole("button", { name: "Discard changes" }).click();
  await expect(stepRows(page)).toHaveCount(2);
  await expect(page.getByRole("heading", { name: "Recovery options", level: 1 })).toBeVisible();
  await expect(page.locator("#discard-changes")).toHaveCount(0);
  await goBack(page);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Details for Recovery options" })).toBeVisible();
  expect(store.history(uuid)).toHaveLength(1);
});

test.describe("shared login block (ST-13.1, BLK-01)", () => {
  test("extracts a login block and binds it twice in one case", async ({ page }) => {
    await recordLogin(page);
    await expect(page.getByRole("button", { name: "Collapse step 1" })).toBeVisible();
    await expect(page.getByRole("button", { name: /^(Collapse|Expand) step/ })).toHaveCount(1);
    expect(await stepRows(page).count()).toBeGreaterThan(3);

    await extractLogin(page);
    await expect(stepRows(page)).toHaveCount(1);
    await expect(page.locator("#properties")).toContainText("It joins the project when you save this case.");
    expect(blockRows()).toHaveLength(0);

    await insertStep(page, "Add after");
    await addBlockStep(page, "Sign in");
    await expect(stepRows(page)).toHaveCount(2);
    await stepRows(page).nth(1).click();
    await expect(page.locator("#block-reference")).toHaveText("Sign in");
    await expect(page.locator("#properties").getByLabel(/username|password/i)).toHaveCount(0);
    const occurrences = await stepRows(page).evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-step-id")!));
    expect(new Set(occurrences).size).toBe(2);
    await saveCase(page);
    expect(blockRows()).toHaveLength(1);
    await expect(page.locator("#block-version")).toHaveValue("latest");

    const saved = store.readActive(caseUuidOf("LOGIN-001"))!;
    const plan = freezePlan(saved, { baseUrl: VITE_URL, resolveBlock: store.blockResolver() });
    const paths = plan.steps.map((planned) => planned.occurrence);
    expect(new Set(paths).size).toBe(paths.length);
    expect(paths.filter((path) => path.includes(`/${occurrences[0]!}/`))).toHaveLength(paths.length / 2);
    expect(plan.requiredCredentials).toEqual(["qa.password", "qa.username"]);

    await openBlock(page, "Sign in");
    const row = page.locator("[data-block]");
    await expect(row).toContainText("Used by 1 case");
    await expect(row).toContainText("LOGIN-001");
    await expect(row).toContainText("the session username");
    await expect(row).toContainText("the session password");
    await expect(row).not.toContainText(PRACTICE_ACCOUNT.password);
    await expect(row).not.toContainText("{credential:");
    await expect(row).not.toContainText("{input:");
    expect(store.blockUsage(editor.workspaceId, blockRows()[0]!.uuid)[0]!.occurrences).toHaveLength(2);
  });

  test("detaches one occurrence and upgrades only the case that accepts (AT-05)", async ({ page }) => {
    await recordLogin(page);
    await extractLogin(page);
    await insertStep(page, "Add after");
    await addBlockStep(page, "Sign in");
    await saveCase(page);

    seedCase(editor, { tcid: "LOGIN-002", name: "Second journey" });
    await openEditor(page, "LOGIN-002");
    await insertStep(page, "Add step");
    await addBlockStep(page, "Sign in");
    await saveCase(page);

    const blockUuid = blockRows()[0]!.uuid;
    const firstRevision = store.readActiveBlock(blockUuid)!.revisionId;
    for (const row of caseRows()) {
      let definition = store.readActive(row.uuid)!;
      for (const step of definition.sections.flatMap((section) => section.steps)) {
        if (step.kind !== "block") continue;
        definition = setBlockPolicy(definition, step.occurrenceId ?? step.id, store.readActiveBlock(blockUuid)!, "pinned").definition;
      }
      store.saveSnapshot(row.uuid, { ...definition, revisionId: newUuid() }, {
        expectedActiveRevisionId: row.activeRevisionId,
      });
    }
    const blockOperations = store.readActiveBlock(blockUuid)!.steps.length;

    await openEditor(page, "LOGIN-001");
    await stepRows(page).first().click();
    await page.getByRole("button", { name: "Detach from block" }).click();
    await expect(stepRows(page)).toHaveCount(blockOperations + 1);
    await expect(stepRows(page).filter({ hasText: "Block ·" })).toHaveCount(1);
    await expect(stepRows(page).last()).toContainText("Block ·");
    await saveCase(page);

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

    await openBlock(page, "Sign in");
    await expect(page.locator("[data-block]")).toContainText("step-added");
    await page.getByRole("checkbox", { name: "Update LOGIN-002" }).check();
    await page.getByRole("button", { name: "Update the ticked cases" }).click();
    await expect(page.locator("#block-upgrade-result")).toContainText("Updated LOGIN-002 to v4.");
    await expect(page.locator("#block-upgrade-result")).toContainText("Unchanged: LOGIN-001.");

    const byTcid = new Map(store.blockUsage(editor.workspaceId, blockUuid).map((row) => [row.tcid, row]));
    expect(byTcid.get("LOGIN-002")!.occurrences.map((use) => use.pinnedRevisionId)).toEqual([secondRevision]);
    expect(byTcid.get("LOGIN-001")!.occurrences.map((use) => use.pinnedRevisionId)).toEqual([firstRevision]);
    expect(byTcid.get("LOGIN-002")!.caseRevisionNumber).toBe(4);

    const copies = store
      .readActive(caseUuidOf("LOGIN-001"))!
      .sections.flatMap((section) => section.steps)
      .filter((step) => step.detachedFrom !== undefined);
    expect(copies).toHaveLength(blockOperations);
    expect(copies.some((step) => step.id === "confirm-landing")).toBe(false);
  });

  test("opens the source block from a reference and swaps it in place (BLK-03)", async ({ page }) => {
    await recordLogin(page);
    await extractLogin(page);
    await saveCase(page);
    const { workspaceId } = editor;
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

    await openEditor(page, "LOGIN-001");
    await stepRows(page).first().click();
    await page.locator("#edit-shared-block").click();
    await expect(page.getByRole("heading", { name: "Sign in", level: 1 })).toBeVisible();
    await expect(page.locator("#open-case-id")).toHaveText("Shared block");
    await expect(stepRows(page).filter({ hasText: "the session username" })).toHaveCount(1);
    await page.getByRole("button", { name: "Back to the case" }).click();

    await stepRows(page).first().click();
    const before = await selectedId(page);
    await page.getByText("More options").click();
    await page.getByLabel("Swap for another block").selectOption({ label: "Sign in with SSO" });
    await expect(page.locator("#block-reference")).toHaveText("Sign in with SSO");
    expect(await selectedId(page)).toBe(before);
    await page.getByRole("button", { name: "Expand step 1" }).click();
    await expect(blockChildren(page).filter({ hasText: "the session username" })).toHaveCount(1);
    await expect(blockChildren(page).filter({ hasText: "{input:" })).toHaveCount(0);
  });

  test("a graph that cannot be resolved blocks the run with its path (AT-06)", async ({ page }) => {
    await recordLogin(page);
    await extractLogin(page);
    await saveCase(page);

    const { workspaceId } = editor;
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

    await openProject(page, editor);
    await runCase(page, "LOGIN-001");
    await expectOutcome(page, "Blocked");
    const reason = page.locator("#run-reason");
    await expect(reason).toContainText("refers back to itself");
    await expect(reason).toContainText("LOGIN-001 → ");
    await expect(reason).toContainText(`${blockRows()[0]!.tcid}[loop]`);
    await expect(page.getByRole("table", { name: "Run results" })).toHaveCount(0);
  });

  test("a bound block runs as the steps it stands for", async ({ page }) => {
    await recordLogin(page);
    await extractLogin(page);
    await insertStep(page, "Add after");
    await page.getByRole("button", { name: "Add check" }).click();
    await page.getByLabel("Element", { exact: true }).fill("Dashboard");
    await page.getByRole("button", { name: "Save Step" }).click();
    await saveCase(page);

    await goBack(page);
    await runCase(page, "LOGIN-001");
    await expectOutcome(page, "Passed");
    const results = page.getByRole("table", { name: "Run results" });
    await expect(results).toContainText("the session username");
    await expect(results).not.toContainText(PRACTICE_ACCOUNT.password);
  });
});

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

function saveDefinition(definition: Omit<BlockDefinition, "revisionId">): void {
  store.saveBlock(definition.uuid, { ...definition, revisionId: randomUUID() });
}

async function chooseBlock(name: string): Promise<void> {
  const { panel } = editor;
  await panel.press("Expand recorder");
  await panel.click("Insert");
  await panel.waitForScreen("insert");
  const { controls } = await panel.read();
  await panel.check(controls.find((control) => control.name.startsWith(name))!.name);
}

test.describe("inserting a block into a live recording (ST-9.1, MVP-26)", () => {
  test("Login supplies the one start, and a current-page block reuses the open form", async ({ page }) => {
    const { panel } = editor;
    saveDefinition(loginBlockDefinition(store.createBlock(editor.workspaceId, "BLK-LOGIN", "Login"), VITE_URL));
    saveDefinition(
      detailsBlockDefinition(store.createBlock(editor.workspaceId, "BLK-DETAILS", "Fill customer details")),
    );
    editor.recorder.setCredentials(CREDENTIALS);
    await openAt(editor, `${VITE_URL}/customers`);
    await panel.press("Record");
    await expect.poll(() => editor.recorder.mode).toBe("recording");
    const target = editor.controller.page!;

    await chooseBlock("Login");
    await panel.click("Insert");
    await expect.poll(() => editor.recorder.pendingOperations).toBe(1);
    await target.getByRole("heading", { name: "Dashboard" }).waitFor();
    expect(editor.recorder.steps().map((entry) => entry.step.kind)).toEqual(["block"]);

    await panel.press("Save Step");
    await panel.waitForTitle("Save Step 1");
    expect(await panel.value("Instruction")).toBe("Sign in with the practice account.");
    await panel.click("Save Step");
    await expect.poll(() => editor.recorder.boundaries.length).toBe(1);

    for (const [at, customer] of ["Ada Fairweather", "Bruno Castellan"].entries()) {
      await target.getByRole("button", { name: "Customers", exact: true }).click();
      await target.getByRole("button", { name: `View ${customer}` }).click();
      await target.getByRole("heading", { name: customer }).waitFor();
      const opened = target.url();

      await chooseBlock("Fill customer details");
      await panel.click("Insert");
      await expect
        .poll(() => editor.recorder.steps().filter((entry) => entry.step.kind === "block").length)
        .toBe(at + 2);
      expect(target.url()).toBe(opened);
      await expect(target.getByLabel("Plan", { exact: true })).toHaveValue("Premium");

      await panel.press("Save Step");
      await reviewStep(editor, { instruction: `Set up ${customer}.` });
    }

    await stopRecording(editor, page, "Finish up.");
    await publishCase(editor, "Set up two customers", "M3-009");
    const definition = store.readActive(caseUuidOf("M3-009"))!;
    const steps = definition.sections.flatMap((section) => section.steps);
    const references = steps.filter((step) => step.kind === "block");
    expect(references).toHaveLength(3);
    expect(new Set(references.map((step) => step.occurrenceId)).size).toBe(3);
    expect(references.filter((step) => step.blockRef?.id === "BLK-DETAILS")).toHaveLength(2);
    expect(steps.filter((step) => step.action === "goto")).toHaveLength(0);

    await openProject(page, editor);
    await runCase(page, "M3-009");
    await expectOutcome(page, "Passed");
    const results = page.getByRole("table", { name: "Run results" });
    const expanded = expandDefinition(definition, store.blockResolver());
    await expect(results.getByRole("row")).toHaveCount(expanded.length + 1);
    await expect(results).not.toContainText(PRACTICE_ACCOUNT.password);
  });

  test("an unbound required input is refused before the browser is touched", async () => {
    const { panel } = editor;
    saveDefinition(
      detailsBlockDefinition(store.createBlock(editor.workspaceId, "BLK-DETAILS", "Fill customer details")),
    );
    await openAt(editor, `${VITE_URL}/login`);
    await panel.press("Record");
    await expect.poll(() => editor.recorder.mode).toBe("recording");
    const before = editor.recorder.steps();

    await chooseBlock("Fill customer details");
    await panel.choose("plan", "Choose a value");
    await panel.click("Insert");
    await panel.waitForText("plan is required.");
    expect(editor.recorder.insertion).toBeNull();
    expect(editor.recorder.pendingOperations).toBe(0);
    expect(editor.recorder.steps()).toEqual(before);

    await panel.click("Cancel");
    await expect.poll(() => editor.recorder.mode).toBe("recording");
  });
});

test.describe("Save as Block from the editor (ST-10.2, PROJ-05)", () => {
  async function addStepAsBlock(page: Page): Promise<void> {
    seedCase(editor, { tcid: "M4-001", name: "Open and check the form", steps: [clickStep("list", "Customers")] });
    await openEditor(page, "M4-001");
    await stepRows(page).first().click();
    await insertStep(page, "Add after");
    await page.getByRole("button", { name: "Add action" }).click();
    await page.getByLabel("Element", { exact: true }).fill("New customer");
    await page.getByRole("button", { name: "Add check" }).click();
    await page.getByLabel("Element", { exact: true }).fill("Customer form");
    await page.getByRole("textbox", { name: "Instruction" }).fill("Open the customer form.");
    await page.getByLabel("Save as Block").check();
    await page.getByLabel("Block name").fill("Open the form");
    await page.getByRole("button", { name: "Save Step" }).click();
    await expect(stepRows(page)).toHaveCount(2);
    await expect(stepRows(page).nth(1)).toContainText("Block · 2 steps");
  }

  test("turns a step built in the editor into one reference and one block", async ({ page }) => {
    await addStepAsBlock(page);
    await expect(stepRows(page).nth(1)).toContainText("Open the customer form.");
    await saveCase(page);

    expect(blockRows().map((row) => row.name)).toEqual(["Open the form"]);
    expect(store.readActiveBlock(blockRows()[0]!.uuid)?.steps.map((step) => step.kind)).toEqual(["action", "assert"]);
    const steps = store.readActive(caseUuidOf("M4-001"))!.sections.flatMap((section) => section.steps);
    expect(steps.map((step) => step.kind)).toEqual(["action", "block"]);
    expect(steps[1]!.blockRef?.uuid).toBe(blockRows()[0]!.uuid);
  });

  test("publishes the new block only when the case is saved, and drops it on undo (MVP-27)", async ({ page }) => {
    await addStepAsBlock(page);
    expect(blockRows()).toEqual([]);

    const undo = page.getByRole("button", { name: "Undo" });
    while (await undo.isEnabled()) await undo.click();
    await expect(stepRows(page)).toHaveCount(1);
    await goBack(page);
    await expect(page.getByRole("tab", { name: "Blocks 0" })).toBeVisible();
    expect(blockRows()).toEqual([]);
  });
});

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
  test("shows the boundary, the owner and the policy, and separates one use only", async ({ page }) => {
    const blockUuid = store.createBlock(editor.workspaceId, "BLK-BILLING", "Fill customer details");
    const { revisionId } = store.saveBlock(blockUuid, { ...billingBlock(blockUuid), revisionId: randomUUID() });
    const caseUuid = store.createCase(editor.workspaceId, "CUST-001", "Register a customer");
    store.saveSnapshot(caseUuid, caseUsingTwice(caseUuid, { uuid: blockUuid, revisionId }));
    const before = JSON.stringify(store.readActiveBlock(blockUuid));
    await openEditor(page, "CUST-001");

    const steps = stepRows(page);
    await expect(steps).toHaveCount(4);
    const secondUse = steps.nth(2);
    await expect(secondUse).toContainText("Fill customer details");
    await expect(secondUse).toContainText("Block · 2 steps");

    await page.getByRole("button", { name: "Expand step 3" }).click();
    await expect(steps).toHaveCount(6);
    const children = blockChildren(page);
    await expect(children).toHaveCount(2);
    await expect(children.nth(0)).toContainText("3.1");
    await expect(children.nth(1)).toContainText("3.2");
    await expect(page.locator(`[data-occurrence^="${caseUuid}/main/details-1"]`)).toHaveCount(0);

    await children.nth(1).click();
    await expect(page.locator("#block-child-owner")).toContainText("Fill customer details");
    await expect(page.locator("#block-child-owner")).toContainText("Used by 1 case");
    await expect(page.locator("#properties")).toContainText("Editing the block changes every case that uses it.");
    await expect(page.locator("#properties").locator("input, textarea, select")).toHaveCount(0);

    await page.getByRole("button", { name: "Collapse step 3" }).click();
    await expect(steps).toHaveCount(4);
    await secondUse.click();
    await expect(page.locator("#block-usage-count")).toHaveText("Used by 1 case · Uses the latest version");
    await page.getByText("More options").click();
    await expect(page.getByLabel("Version")).toBeVisible();
    await expect(page.getByLabel("Version")).toHaveValue("latest");

    await stepAction(page, "Duplicate step");
    await expect(steps).toHaveCount(5);
    const occurrences = await steps.evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-step-id")));
    expect(new Set(occurrences.filter((id) => id !== null)).size).toBe(occurrences.length);
    await expect(steps.nth(3)).toContainText("Block · 2 steps");
    await expect(steps.nth(3)).toHaveAttribute("aria-selected", "true");
    await stepAction(page, "Delete step");
    await expect(steps).toHaveCount(4);
    expect(JSON.stringify(store.readActiveBlock(blockUuid))).toBe(before);

    await steps.nth(2).click();
    await page.getByRole("button", { name: "Detach from block" }).click();
    await expect(steps).toHaveCount(5);
    await expect(steps.nth(1)).toContainText("Block · 2 steps");
    await expect(steps.nth(2)).not.toContainText("Block ·");
    await expect(steps.nth(3)).not.toContainText("Block ·");
    await expect(steps.locator(".number")).toHaveText(["1", "2", "3", "4", "5"]);

    await steps.nth(3).click();
    await page.getByRole("textbox", { name: "Instruction", exact: true }).fill("Enter the new billing address.");
    await saveCase(page);

    expect(JSON.stringify(store.readActiveBlock(blockUuid))).toBe(before);
    const written = store.readActive(caseUuid)!.sections.flatMap((section) => section.steps);
    const copies = written.filter((step) => step.detachedFrom !== undefined);
    expect(copies).toHaveLength(2);
    expect(new Set(copies.map((step) => step.id)).size).toBe(2);
    expect(copies.some((step) => step.id === "contact" || step.id === "billing")).toBe(false);
    expect(copies[1]?.description).toBe("Enter the new billing address.");
    expect(written.filter((step) => step.kind === "block").map((step) => step.occurrenceId)).toEqual(["details-1"]);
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

const blockTitle = (page: Page) => page.getByRole("heading", { name: "Login", level: 1, exact: true });

async function saveSharedBlock(page: Page): Promise<void> {
  await page.locator("#save-shared-block").click();
  await page.locator("#confirm-shared-block").click();
  await expect(page.getByRole("heading", { name: "F-01", level: 1 })).toBeVisible();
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
    await openEditor(page, "F-01");
    await page.getByRole("button", { name: "Expand step 1" }).click();
    await blockChildren(page).nth(1).click();
    await page.locator("#edit-shared-block").click();
    await expect(blockTitle(page)).toBeVisible();
    await expect(page.locator("#open-case-id")).toHaveText("Shared block");
    expect(await selectedId(page)).toBe("press");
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
    await expect(page.locator("#save-case")).toHaveCount(0);

    await page.getByLabel("Element", { exact: true }).fill("Continue");
    const review = page.locator("#block-review");
    await page.locator("#save-shared-block").click();
    await expect(page.locator("#block-review-following")).toContainText("34 cases use this block and will change.");
    await expect(page.locator("#block-review-pinned")).toContainText("3 cases stay on an earlier version.");
    await page.getByRole("button", { name: "View affected cases" }).click();
    await expect(page.locator("#block-review-cases li")).toHaveCount(37);
    await review.getByRole("button", { name: "Cancel" }).click();
    expect(store.readActiveBlock(blockUuid)?.revisionId).toBe(revisionId);

    await page.locator("#save-shared-block").click();
    await expect(review).toBeVisible();
    add("F-35", "latest");
    await page.locator("#confirm-shared-block").click();
    await expect(page.locator("#shared-block-error")).toContainText("Review the block again");
    expect(store.readActiveBlock(blockUuid)?.revisionId).toBe(revisionId);

    await page.locator("#save-shared-block").click();
    await expect(page.locator("#block-review-following")).toContainText("35 cases use this block");
    await page.locator("#confirm-shared-block").click();
    await expect(blockTitle(page)).toHaveCount(0);

    const resolve = store.blockResolver();
    const labelOf = (follow: "latest" | "pinned") =>
      resolve({ uuid: blockUuid, revisionId, follow })?.steps[1]?.target?.name;
    expect(labelOf("latest")).toBe("Continue");
    expect(labelOf("pinned")).toBe("Sign in");
    expect(store.history(blockUuid)).toHaveLength(2);
    expect(JSON.stringify(store.readActive(detached))).toBe(detachedBefore);
  });

  test("pins one use and returns it to latest", async ({ page }) => {
    const { revisionId } = seed(1, 0);
    await openEditor(page, "F-01");
    await stepRows(page).first().click();
    const saved = () => store.readActive(caseUuidOf("F-01"))!.sections[0]!.steps[0]!.blockRef;

    await page.getByText("More options").click();
    await page.getByLabel("Version").selectOption(revisionId);
    await saveCase(page);
    expect(saved()).toMatchObject({ follow: "pinned", revisionId });

    await page.getByLabel("Version").selectOption("latest");
    await saveCase(page);
    expect(saved()?.follow).toBe("latest");
  });

  test("records over a click inside the block after replaying what precedes it", async ({ page }) => {
    const { blockUuid, revisionId } = seed(1, 0);
    await openAt(editor, `${VITE_URL}/login`);
    await openChild(page);

    await stepAction(page, "Record over");
    await startPreparedRecording(page, editor);
    const target = editor.controller.page!;
    await expect(target).toHaveURL(`${VITE_URL}/login`);
    await target.getByRole("button", { name: "Sign in" }).click();
    await editor.panel.press("Stop");
    await page.locator("#accept-replacement").click();

    await saveSharedBlock(page);
    const published = store.readActiveBlock(blockUuid)!;
    expect(published.revisionId).not.toBe(revisionId);
    expect(published.steps.map((step) => step.action)).toEqual(["goto", "click"]);
  });
});

test.describe("fixing a shared block from its failing step (ST-12.3, MVP-11)", () => {
  test("opens the nested step from a current and a past result, then edits its owner", async ({ page }) => {
    const workspaceId = editor.workspaceId;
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

    useEnvironment(store, editor.workspaceId, `${VITE_URL}/login`);
    await openProject(page, editor);
    await runCase(page, "F-01");
    await expectOutcome(page, "Failed");
    const failing = page.getByRole("button", { name: "Edit failing step" });
    await failing.click();
    await expect(page.locator("#block-child")).toContainText("Log on");
    await expect(page.locator("#block-child-owner")).toContainText("Login");
    await expect.soft(page.locator("#edit-shared-block")).toBeFocused();

    await openProject(page, editor);
    const row = await expandCase(page, "F-01");
    await row.getByRole("button", { name: "Run history" }).click();
    await page.getByRole("button", { name: /^Open run from/ }).click();
    await expect(page.locator("#run-readonly")).toBeVisible();
    await failing.click();
    await expect(page.locator("#block-child")).toContainText("Log on");

    await page.locator("#edit-shared-block").click();
    await expect(blockTitle(page)).toBeVisible();
    await expect(page.getByLabel("Element", { exact: true })).toHaveValue("Log on");
    await page.getByLabel("Element", { exact: true }).fill("Sign in");
    await saveSharedBlock(page);
    expect(store.readActiveBlock(inner)!.steps[1]!.target?.name).toBe("Sign in");
    expect(store.readActiveBlock(outer)!.revisionId).toBe(outerRevision);
  });
});
