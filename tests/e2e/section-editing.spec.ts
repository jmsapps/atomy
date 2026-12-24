import { expect, test, type Locator, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WorkspaceStore } from "@atomy/backend";
import type { CaseDefinition } from "@atomy/core";
import { startEditor, type RunningEditor } from "../support/editor.js";
import {
  chooseFromMenu,
  clickStep,
  editCase,
  openProject,
  saveCase,
  seedCase,
  stepAction,
  stepRows,
  visibleStep,
} from "../support/manager.js";

let editor: RunningEditor;

const THREE_STEPS = [clickStep("first", "First"), clickStep("second", "Second"), visibleStep("third", "Third")];

function selectedId(page: Page): Promise<string | null> {
  return page.locator("#selected-step-id").getAttribute("data-step-id");
}

function numberedSteps(page: Page): Locator {
  return stepRows(page).filter({ has: page.locator(".number", { hasText: /^\d+$/ }) });
}

function storedStepIds(uuid: string): readonly (readonly string[])[] {
  return editor.store.readActive(uuid)!.sections.map((section) => section.steps.map((step) => step.id));
}

test.afterEach(async () => {
  await editor?.stop();
});

test.describe("sections and step editing (ST-10.2)", () => {
  let caseUuid: string;

  test.beforeEach(async ({ page }) => {
    editor = await startEditor();
    caseUuid = seedCase(editor, { tcid: "EDIT-001", name: "Edit steps", steps: THREE_STEPS });
    await openProject(page, editor);
    await editCase(page, "EDIT-001");
    await expect(stepRows(page)).toHaveCount(3);
  });

  test("moves a step to another section without changing its identity", async ({ page }) => {
    await stepRows(page).filter({ hasText: "First" }).click();
    await stepAction(page, "Add section");
    await page.getByLabel("Name of section 2").fill("Verify");

    await stepRows(page).filter({ hasText: "First" }).click();
    await stepAction(page, "Move to Verify");

    expect(await selectedId(page)).toBe("first");
    await expect(page.getByRole("group", { name: "Verify" }).getByRole("option")).toContainText("First");
    await expect(stepRows(page).last()).toContainText("First");
    await expect(stepRows(page)).toHaveCount(3);
    await saveCase(page);
    expect(storedStepIds(caseUuid)).toEqual([["second", "third"], ["first"]]);
  });

  test("undo and redo restore the draft exactly", async ({ page }) => {
    const before = await stepRows(page).allInnerTexts();

    await stepRows(page).filter({ hasText: "Second" }).click();
    await stepAction(page, "Delete step");
    await expect(stepRows(page)).toHaveCount(2);

    await page.getByRole("button", { name: "Undo" }).click();
    await expect(stepRows(page)).toHaveCount(3);
    expect(await stepRows(page).allInnerTexts()).toEqual(before);

    await page.getByRole("button", { name: "Redo" }).click();
    await expect(stepRows(page)).toHaveCount(2);

    await page.getByRole("button", { name: "Undo" }).click();
    await expect(stepRows(page)).toHaveCount(3);
  });

  test("a duplicate gets a fresh id and the source keeps its own", async ({ page }) => {
    await stepRows(page).filter({ hasText: "First" }).click();
    await stepAction(page, "Duplicate step");
    await expect(stepRows(page)).toHaveCount(4);
    expect(await selectedId(page)).not.toBe("first");

    await stepRows(page).first().click();
    expect(await selectedId(page)).toBe("first");
    await saveCase(page);
    const [ids] = storedStepIds(caseUuid);
    expect(new Set(ids).size).toBe(4);
  });

  test("renames, collapses and turns off a section", async ({ page }) => {
    await stepRows(page).first().click();
    await stepAction(page, "Add section");
    await page.getByLabel("Name of section 1").fill("Setup");
    await expect(page.getByLabel("Name of section 1")).toHaveValue("Setup");

    await page.getByRole("button", { name: "Collapse Setup" }).click();
    await expect(page.getByRole("group", { name: "Setup" })).toContainText("3 steps");
    await expect(stepRows(page)).toHaveCount(0);

    await page.getByRole("button", { name: "Expand Setup" }).click();
    await expect(stepRows(page)).toHaveCount(3);

    const off = stepRows(page).first().getByText("Off", { exact: true });
    await chooseFromMenu(page, "Section Setup", "Turn section off");
    await expect(off).toBeVisible();
    await chooseFromMenu(page, "Section Setup", "Turn section on");
    await expect(off).toHaveCount(0);
  });

  test("keyboard navigation keeps focus on the selected row", async ({ page }) => {
    await stepRows(page).nth(2).focus();
    await page.keyboard.press("ArrowUp");
    await expect(stepRows(page).nth(1)).toHaveAttribute("aria-selected", "true");
    await expect(stepRows(page).nth(1)).toBeFocused();

    await page.keyboard.press("ArrowUp");
    await expect(stepRows(page).nth(0)).toBeFocused();
    await page.keyboard.press("ArrowUp");
    await expect(stepRows(page).nth(0)).toBeFocused();
  });
});

test("warns before a deletion that would break a linked step", async ({ page }) => {
  editor = await startEditor();
  seedCase(editor, {
    tcid: "LINK-001",
    name: "Linked evidence",
    steps: [visibleStep("dashboard", "Dashboard"), { id: "shot", kind: "screenshot", caption: "the dashboard" }],
  });
  await openProject(page, editor);
  await editCase(page, "LINK-001");
  await stepRows(page).nth(1).click();
  await page.getByLabel("Shows the result of").selectOption("dashboard");
  await expect(page.getByLabel("Shows the result of")).toHaveValue("dashboard");

  await stepRows(page).first().click();
  await stepAction(page, "Delete step");
  const warning = page.locator("#broken-links");
  await expect(warning).toContainText("Step 2 shows the result of this step and will need a new link.");
  await expect(stepRows(page)).toHaveCount(2);

  await page.getByRole("button", { name: "Keep step" }).click();
  await expect(warning).toHaveCount(0);
  await expect(stepRows(page)).toHaveCount(2);

  await stepAction(page, "Delete step");
  await warning.getByRole("button", { name: "Delete step" }).click();
  await expect(stepRows(page)).toHaveCount(1);
});

function accountTypesCase(uuid: string, blockUuid: string): CaseDefinition {
  return {
    schemaVersion: 1,
    kind: "case",
    uuid,
    id: "ACC-001",
    name: "Check account types",
    revisionId: randomUUID(),
    sections: [
      {
        id: "steps",
        name: "Steps",
        steps: [
          {
            id: "login-1",
            kind: "block",
            enabled: true,
            occurrenceId: "login-1",
            blockRef: { uuid: blockUuid, revisionId: "seed-revision", id: "BLK-LOGIN", name: "Login" },
          },
          {
            id: "open-settings",
            kind: "action",
            enabled: true,
            action: "click",
            target: { name: "Account settings" },
          },
          {
            id: "types-visible",
            kind: "assert",
            enabled: true,
            target: { role: "heading", name: "Account types" },
            property: "visibility",
            operator: "visible",
          },
          { id: "types-shot", kind: "screenshot", enabled: true, caption: "Account type options" },
        ],
        instructions: [
          { id: "step-login", operationIds: ["login-1"], text: "Sign in with an administrator account." },
          {
            id: "step-types",
            operationIds: ["open-settings", "types-visible", "types-shot"],
            text: "Open account settings and read the available types.",
            expectedResult: "The only options are Administrator and Member.",
          },
        ],
      },
    ],
  };
}

test.describe("numbered steps and their operations (ST-10.1, PROJ-02)", () => {
  let root: string;
  let store: WorkspaceStore;
  let blockUuid: string;
  let caseUuid: string;

  test.beforeEach(async ({ page }) => {
    root = mkdtempSync(join(tmpdir(), "atomy-steps-"));
    store = new WorkspaceStore(join(root, "workspace.sqlite"));
    editor = await startEditor({ store });

    blockUuid = store.createBlock(editor.workspaceId, "BLK-LOGIN", "Login");
    store.saveBlock(blockUuid, {
      schemaVersion: 1,
      kind: "block",
      uuid: blockUuid,
      id: "BLK-LOGIN",
      name: "Login",
      revisionId: randomUUID(),
      inputs: [],
      steps: [
        { id: "open", kind: "action", enabled: true, action: "goto", value: "http://127.0.0.1:5174/login" },
        { id: "submit", kind: "action", enabled: true, action: "click", target: { name: "Sign in" } },
      ],
    });
    caseUuid = store.createCase(editor.workspaceId, "ACC-001", "Check account types");
    store.saveSnapshot(caseUuid, accountTypesCase(caseUuid, blockUuid));

    await openProject(page, editor);
    await editCase(page, "ACC-001");
  });

  test.afterEach(() => {
    store?.close();
    rmSync(root, { recursive: true, force: true });
  });

  test("reads as numbered steps and opens one to the operations it runs", async ({ page }) => {
    await expect(stepRows(page)).toHaveCount(2);
    await expect(stepRows(page).first()).toContainText("Sign in with an administrator account.");

    const second = stepRows(page).nth(1);
    await expect(second).toContainText("Open account settings and read the available types.");
    await expect(second).toHaveAttribute("aria-expanded", "false");

    await page.getByRole("button", { name: "Expand step 2" }).click();
    await expect(stepRows(page)).toHaveCount(5);
    await expect(stepRows(page).nth(2)).toContainText("2.1");
    await expect(stepRows(page).nth(3)).toContainText("2.2");
    await expect(stepRows(page).nth(4)).toContainText("2.3");

    await page.getByRole("button", { name: "Collapse step 2" }).click();
    await expect(stepRows(page)).toHaveCount(2);
    expect(editor.controller.page).toBeNull();
  });

  test("keeps the wording, what runs and the evidence caption apart", async ({ page }) => {
    const before = store.readActive(caseUuid)!.sections[0]!.steps;
    await stepRows(page).nth(1).click();
    await expect(page.locator("#selected-step-id")).toHaveText("Step 2");
    expect(await selectedId(page)).toBe("step-types");

    const instruction = page.getByRole("textbox", { name: "Instruction", exact: true });
    await expect(instruction).toHaveValue("Open account settings and read the available types.");
    await expect(page.getByLabel("Expected result")).toHaveValue("The only options are Administrator and Member.");

    await instruction.fill("Read the account types a new admin may pick.");
    await expect(stepRows(page).nth(1)).toContainText("Read the account types a new admin may pick.");
    await saveCase(page);
    expect(store.readActive(caseUuid)!.sections[0]!.steps).toEqual(before);

    await page.getByLabel("Evidence caption").fill("The two account types");
    await expect(page.getByLabel("Evidence caption")).toHaveValue("The two account types");

    await stepRows(page).nth(3).click();
    expect(await selectedId(page)).toBe("types-visible");
    await page.getByLabel("Element", { exact: true }).fill("Account type");
    await expect(stepRows(page).nth(3)).toContainText("Account type");
    await saveCase(page);

    const saved = store.readActive(caseUuid)!.sections[0]!;
    expect(saved.instructions![1]).toMatchObject({
      text: "Read the account types a new admin may pick.",
      expectedResult: "The only options are Administrator and Member.",
    });
    expect(saved.steps.find((step) => step.id === "types-visible")?.target?.name).toBe("Account type");
    expect(saved.steps.find((step) => step.id === "types-shot")?.caption).toBe("The two account types");
  });

  test("moves, duplicates and deletes the whole step, renumbering as it goes", async ({ page }) => {
    const operations = ["open-settings", "types-visible", "types-shot"];
    await stepRows(page).nth(1).click();
    await page.getByRole("button", { name: "Collapse step 2" }).click();
    await page.getByRole("button", { name: "Move up" }).click();

    await expect(stepRows(page).first()).toContainText("Open account settings");
    await expect(stepRows(page).nth(1)).toContainText("Sign in with an administrator account.");
    await saveCase(page);
    expect(storedStepIds(caseUuid)).toEqual([[...operations, "login-1"]]);

    await stepRows(page).first().focus();
    await page.keyboard.press("Alt+ArrowDown");
    await expect(stepRows(page).nth(1)).toContainText("Open account settings");
    await expect(stepRows(page).nth(1)).toBeFocused();

    await stepAction(page, "Duplicate step");
    await expect(numberedSteps(page)).toHaveCount(3);
    expect(operations).not.toContain(await selectedId(page));
    await saveCase(page);
    const [ids] = storedStepIds(caseUuid);
    expect(ids!.slice(0, 4)).toEqual(["login-1", ...operations]);
    expect(new Set(ids).size).toBe(7);

    await stepAction(page, "Delete step");
    await expect(numberedSteps(page)).toHaveCount(2);
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(numberedSteps(page)).toHaveCount(3);
    await page.getByRole("button", { name: "Redo" }).click();
    await expect(numberedSteps(page)).toHaveCount(2);
  });

  test("a block's own operations stay read-only inside the case", async ({ page }) => {
    const block = JSON.stringify(store.readActiveBlock(blockUuid));
    await stepRows(page).first().click();
    await expect(stepRows(page)).toHaveCount(2);
    await expect(page.locator("#block-reference")).toContainText("Login");
    await expect(page.getByLabel("Element", { exact: true })).toHaveCount(0);

    await page.getByRole("textbox", { name: "Instruction", exact: true }).fill("Sign in as an administrator.");
    await saveCase(page);
    expect(JSON.stringify(store.readActiveBlock(blockUuid))).toBe(block);
    await expect(stepRows(page)).toHaveCount(2);
    expect(store.readActive(caseUuid)!.sections[0]!.instructions![0]!.text).toBe("Sign in as an administrator.");
  });
});
