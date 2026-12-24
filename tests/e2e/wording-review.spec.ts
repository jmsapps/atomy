import { WorkspaceStore } from "@atomy/backend";
import type { CaseDefinition, Step } from "@atomy/core";
import { expect, test, type Page } from "@playwright/test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startEditor, type RunningEditor } from "../support/editor.js";
import { editCase, openProject, openTool, saveCase, stepAction, stepRows } from "../support/manager.js";

const FILL_EMAIL: Step = {
  id: "fill-email",
  kind: "action",
  enabled: true,
  action: "fill",
  target: { label: "Email" },
  value: "qa@example.test",
};
const HEADING_CHECK: Step = {
  id: "heading",
  kind: "assert",
  enabled: true,
  target: { role: "heading", name: "Dashboard" },
  property: "visibility",
  operator: "visible",
};
const WELCOME_CHECK: Step = {
  id: "welcome",
  kind: "assert",
  enabled: true,
  target: { role: "status", name: "Welcome" },
  property: "text",
  operator: "equals",
  expected: "Hello Ada",
};
const EVIDENCE: Step = { id: "shot", kind: "screenshot", enabled: true, caption: "the dashboard", after: "heading" };
const IMPORTED = [FILL_EMAIL, HEADING_CHECK, EVIDENCE];

let editor: RunningEditor;
let root: string;
let store: WorkspaceStore;
let caseUuid: string;

function seed(steps: readonly Step[]): void {
  caseUuid = store.createCase(editor.workspaceId, "LOGIN-001", "Successful login");
  store.saveSnapshot(
    caseUuid,
    {
      schemaVersion: 1,
      kind: "case",
      uuid: caseUuid,
      id: "LOGIN-001",
      name: "Successful login",
      revisionId: "00000000-0000-4000-8000-000000000001",
      preconditions: ["An active test account is available."],
      sections: [{ id: "imported", name: "Imported steps", steps }],
    },
    { expectedActiveRevisionId: null },
  );
}

async function openSeeded(page: Page, steps: readonly Step[] = IMPORTED): Promise<void> {
  seed(steps);
  await reopen(page);
  await expect(stepRows(page)).toHaveCount(steps.length);
}

async function reopen(page: Page): Promise<void> {
  await openProject(page, editor);
  await editCase(page, "LOGIN-001");
}

function savedCase(): CaseDefinition {
  return store.readActive(caseUuid)!;
}

function savedSteps(): readonly Step[] {
  return savedCase().sections.flatMap((section) => section.steps);
}

function executableSteps(): readonly Partial<Step>[] {
  return savedSteps().map(({ description: _description, descriptionBasis: _basis, ...executable }) => executable);
}

const instruction = (page: Page) => page.getByRole("textbox", { name: "Instruction", exact: true });
const elementField = (page: Page) => page.getByLabel("Element", { exact: true });
const staleNotice = (page: Page) => page.locator("#stale-wording");

async function makeWordingStale(page: Page): Promise<void> {
  await stepRows(page).first().click();
  await instruction(page).fill("Enter the practice account");
  await expect(staleNotice(page)).toHaveCount(0);
  await page.getByLabel("Text", { exact: true }).fill("someone.else@example.test");
  await expect(staleNotice(page)).toBeVisible();
  await saveCase(page);
  await reopen(page);
  await stepRows(page).first().click();
  await expect(staleNotice(page)).toBeVisible();
  await expect(stepRows(page).first()).toContainText("Review wording");
}

test.beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "atomy-wording-"));
  store = new WorkspaceStore(join(root, "workspace.sqlite"));
  editor = await startEditor({ store });
});

test.afterEach(async () => {
  await editor?.stop();
  store.close();
  rmSync(root, { recursive: true, force: true });
});

test.describe("reviewed instruction wording (ST-10.5, ST-25.3)", () => {
  test("a step with generated wording follows its fields and never asks for a review", async ({ page }) => {
    await openSeeded(page);
    for (const at of [0, 1, 2]) {
      await stepRows(page).nth(at).click();
      await expect(staleNotice(page)).toHaveCount(0);
    }
    await expect(stepRows(page).first()).toContainText("qa@example.test");

    await stepRows(page).first().click();
    await page.getByLabel("Text", { exact: true }).fill("changed@example.test");
    await expect(stepRows(page).first()).toContainText("changed@example.test");
    await expect(instruction(page)).toHaveValue("Enter “changed@example.test” in “Email”.");
    await stepRows(page).nth(1).click();
    await elementField(page).fill("Overview");
    await expect(instruction(page)).toHaveValue("Check that the heading “Overview” is visible.");

    await expect(staleNotice(page)).toHaveCount(0);
    await expect(page.getByText("Review wording")).toHaveCount(0);
    await saveCase(page);
    await reopen(page);
    await expect(page.getByText("Review wording")).toHaveCount(0);
    await expect(staleNotice(page)).toHaveCount(0);
  });

  const generated = "Enter “someone.else@example.test” in “Email”.";
  for (const { decision, decide, wording } of [
    {
      decision: "Keep wording",
      decide: async (page: Page) => page.getByRole("button", { name: "Keep wording" }).click(),
      wording: "Enter the practice account",
    },
    {
      decision: "Confirm wording after an edit",
      decide: async (page: Page) => {
        await instruction(page).fill("Enter the second account");
        await expect(staleNotice(page)).toBeVisible();
        await page.getByRole("button", { name: "Confirm wording" }).click();
      },
      wording: "Enter the second account",
    },
    {
      decision: "Reset wording",
      decide: async (page: Page) => page.getByRole("button", { name: "Reset wording" }).click(),
      wording: generated,
    },
  ]) {
    test(`${decision} settles stale wording, survives a reload and changes nothing that runs`, async ({ page }) => {
      await openSeeded(page);
      await makeWordingStale(page);
      await expect(stepRows(page).first()).toContainText("Enter the practice account");
      await expect(page.locator("#suggested-wording")).toHaveText(generated);
      const before = executableSteps();
      expect(before[0]).toMatchObject({ action: "fill", value: "someone.else@example.test" });

      await decide(page);
      await expect(staleNotice(page)).toHaveCount(0);
      await expect(instruction(page)).toHaveValue(wording);
      await saveCase(page);
      expect(executableSteps()).toEqual(before);

      await reopen(page);
      await stepRows(page).first().click();
      await expect(staleNotice(page)).toHaveCount(0);
      await expect(page.getByText("Review wording")).toHaveCount(0);
      await expect(instruction(page)).toHaveValue(wording);
      await expect(stepRows(page).first()).toContainText(wording);
    });
  }

  for (const { field, change, check } of [
    { field: "Element", change: "Greeting", check: HEADING_CHECK },
    { field: "Element", change: "Greeting", check: WELCOME_CHECK },
    { field: "Expected value", change: "Hello Bruno", check: WELCOME_CHECK },
  ]) {
    test(`changing the ${field} of a confirmed ${check.operator} check reopens the review`, async ({ page }) => {
      await openSeeded(page, [check]);
      await stepRows(page).first().click();
      await instruction(page).fill("Look at the greeting");
      await elementField(page).fill("Banner");
      await page.getByRole("button", { name: "Confirm wording" }).click();
      await expect(staleNotice(page)).toHaveCount(0);
      await saveCase(page);
      await reopen(page);
      await stepRows(page).first().click();
      await expect(staleNotice(page)).toHaveCount(0);

      await page.getByLabel(field, { exact: true }).fill(change);
      await expect(staleNotice(page)).toBeVisible();
      await expect(page.locator("#suggested-wording")).toContainText(change);
      await expect(instruction(page)).toHaveValue("Look at the greeting");
    });
  }

  test("reviewed wording survives saving, reopening and a restart", async ({ page }) => {
    await openSeeded(page);
    await stepRows(page).first().click();
    await instruction(page).fill("Enter the practice account");
    await saveCase(page);

    await editor.stop();
    editor = await startEditor({ store });
    await reopen(page);

    await expect(stepRows(page).first()).toContainText("Enter the practice account");
    await stepRows(page).first().click();
    await expect(instruction(page)).toHaveValue("Enter the practice account");
  });

  test("the imported source snapshot is independent of the reviewed wording", async ({ page }) => {
    await openSeeded(page);
    store.setSourceSnapshot(
      caseUuid,
      JSON.stringify({ sheet: "Login", sheetIndex: 1, row: 2, values: ["LOGIN-001"] }),
    );

    await stepRows(page).first().click();
    await instruction(page).fill("Completely different wording");
    await saveCase(page);

    const snapshot = JSON.parse(store.findByTcid(editor.workspaceId, "LOGIN-001")!.sourceSnapshot!);
    expect(snapshot.sheet).toBe("Login");
    expect(snapshot.row).toBe(2);
  });

  test("the instructions carry preconditions, evidence links and steps that are off", async ({ page }) => {
    await openSeeded(page);
    await stepRows(page).first().click();
    await stepAction(page, "Turn off");
    await expect(stepRows(page).first()).toContainText("Off");
    await saveCase(page);

    await openProject(page, editor);
    await openTool(page, "Import and export");
    await page.getByRole("checkbox", { name: "Include LOGIN-001" }).check();
    const downloading = page.waitForEvent("download");
    await page.getByRole("button", { name: "Download Instructions.md" }).click();
    const lines = readFileSync((await (await downloading).path())!, "utf8").split("\n");

    expect(lines).toContain("- An active test account is available.");
    expect(lines.find((line) => line.includes("Check that the heading"))).toContain("the dashboard");
    expect(lines.find((line) => line.includes("qa@example.test"))).toContain("(disabled)");
  });
});

test.describe("invalid checks (ST-25.3)", () => {
  for (const { problem, check, field, message, repair, repaired } of [
    {
      problem: "a missing expected value",
      check: { ...WELCOME_CHECK, expected: "" },
      field: "Expected value",
      message: "Enter the expected value.",
      repair: async (page: Page) => page.getByLabel("Expected value", { exact: true }).fill("Hello Ada"),
      repaired: { operator: "equals", expected: "Hello Ada" },
    },
    {
      problem: "a comparison its property does not allow",
      check: { ...HEADING_CHECK, operator: "contains" as const, expected: "Dash" },
      field: "Must be",
      message: "“contains” cannot be used with visibility.",
      repair: async (page: Page) => page.getByLabel("Must be", { exact: true }).selectOption("visible"),
      repaired: { operator: "visible" },
    },
  ]) {
    test(`reports ${problem} beside its field and stays corrected after a reload`, async ({ page }) => {
      await openSeeded(page, [FILL_EMAIL, check]);
      await page.getByRole("button", { name: "Go to first issue" }).click();
      const control = page.getByLabel(field, { exact: true });
      await expect(control).toBeFocused();
      await expect(control).toHaveAttribute("aria-invalid", "true");
      const describedBy = await control.getAttribute("aria-describedby");
      await expect(page.locator(`#${describedBy}`)).toHaveText(message);
      await expect(stepRows(page).nth(1)).toContainText(message);

      await repair(page);
      await expect(control).toHaveAttribute("aria-invalid", "false");
      await expect(page.locator("#issue-bar")).toHaveCount(0);
      await saveCase(page);
      expect(savedSteps()[1]).toMatchObject(repaired);

      await reopen(page);
      await stepRows(page).nth(1).click();
      await expect(page.locator("#issue-bar")).toHaveCount(0);
      await expect(control).toHaveAttribute("aria-invalid", "false");
      await expect(stepRows(page).nth(1)).not.toContainText(message);
    });
  }
});

test.describe("extracting a block on request (ST-25.3)", () => {
  const extraction = (page: Page) => page.locator("#extraction");
  const blocks = () => store.listCases(editor.workspaceId, { kind: "block" });

  test("previews only when asked, and Cancel changes nothing", async ({ page }) => {
    await openSeeded(page);
    const before = JSON.stringify(savedCase());
    for (const at of [0, 1, 2]) {
      await stepRows(page).nth(at).click();
      await expect(extraction(page)).toHaveCount(0);
      await expect(stepRows(page).getByRole("checkbox")).toHaveCount(0);
    }

    await stepRows(page).nth(1).click();
    await stepAction(page, "Extract block");
    await expect(page.locator("#extract-preview").getByRole("listitem")).toHaveText([
      "Check that the heading “Dashboard” is visible.",
    ]);
    await expect(page.locator("#extract-links")).toContainText("Step 3 is linked to these steps");
    await page.getByRole("checkbox", { name: "Include step 3" }).check();
    await expect(page.locator("#extract-preview").getByRole("listitem")).toHaveCount(2);
    await expect(page.locator("#extract-links")).toHaveCount(0);

    await extraction(page).getByRole("button", { name: "Cancel" }).click();
    await expect(extraction(page)).toHaveCount(0);
    await expect(stepRows(page)).toHaveCount(3);
    await expect(page.locator("#unsaved-state")).toHaveCount(0);
    expect(blocks()).toEqual([]);
    expect(JSON.stringify(savedCase())).toBe(before);
  });

  test("keeps the evidence linked to its check inside the new block", async ({ page }) => {
    await openSeeded(page);
    await stepRows(page).nth(1).click();
    await stepAction(page, "Extract block");
    await page.getByRole("checkbox", { name: "Include step 3" }).check();
    await page.getByLabel("Block name").fill("Dashboard shown");
    await extraction(page).getByRole("button", { name: "Extract block" }).click();

    await expect(stepRows(page)).toHaveCount(2);
    await expect(stepRows(page).nth(1)).toContainText("Block · 2 steps");
    await expect(page.locator("#issue-bar")).toHaveCount(0);
    await saveCase(page);

    expect(blocks().map((block) => block.name)).toEqual(["Dashboard shown"]);
    const [check, evidence] = store.readActiveBlock(blocks()[0]!.uuid)!.steps;
    expect(check).toMatchObject({ ...HEADING_CHECK });
    expect(evidence).toMatchObject({ ...EVIDENCE });
    expect(savedSteps().map((step) => step.kind)).toEqual(["action", "block"]);
    expect(savedSteps()[1]!.blockRef).toMatchObject({ uuid: blocks()[0]!.uuid, follow: "latest" });
  });

  test("leaves evidence links in the case alone when other steps are extracted", async ({ page }) => {
    await openSeeded(page);
    await stepRows(page).first().click();
    await stepAction(page, "Extract block");
    await page.getByLabel("Block name").fill("Enter the email");
    await extraction(page).getByRole("button", { name: "Extract block" }).click();
    await expect(stepRows(page).first()).toContainText("Block · 1 step");
    await expect(page.locator("#issue-bar")).toHaveCount(0);
    await saveCase(page);
    expect(savedSteps().slice(1)).toMatchObject([HEADING_CHECK, EVIDENCE]);
  });
});
