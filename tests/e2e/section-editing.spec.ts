import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WorkspaceStore } from "@atomy/backend";
import type { CaseDefinition } from "@atomy/core";
import { startEditor, type RunningEditor } from "../support/editor.js";

let editor: RunningEditor;

function steps(page: Page) {
  return page.getByRole("listbox", { name: "Case steps" }).getByRole("option");
}

async function addThreeSteps(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Add action" }).click();
  await page.getByLabel("Target element").fill("First");
  await page.getByRole("button", { name: "Add action" }).click();
  await page.getByLabel("Target element").fill("Second");
  await page.getByRole("button", { name: "Add check" }).click();
  await page.getByLabel("Target element").fill("Third");
}

test.beforeEach(async ({ page }) => {
  editor = await startEditor();
  await page.goto(editor.url);
});

test.afterEach(async () => {
  await editor?.stop();
});

test.describe("sections and step editing (ST-10.2)", () => {
  test("moves a step to another section without changing its identity", async ({ page }) => {
    await addThreeSteps(page);
    await page.getByRole("button", { name: "Add section" }).click();
    await page.getByLabel("Section name for new-section").fill("Verify");

    await steps(page).filter({ hasText: "First" }).click();
    const movedId = await page.locator("#selected-step-id").textContent();

    await page.getByLabel("Move to section").selectOption({ label: "Verify" });

    // Same id, new position: it is the last step now.
    expect(await page.locator("#selected-step-id").textContent()).toBe(movedId);
    await expect(steps(page).last()).toContainText("First");
    await expect(steps(page)).toHaveCount(3);
  });

  test("undo and redo restore the draft exactly", async ({ page }) => {
    await addThreeSteps(page);
    const before = await steps(page).allInnerTexts();

    await steps(page).filter({ hasText: "Second" }).click();
    await page.getByRole("button", { name: "Delete step" }).click();
    await expect(steps(page)).toHaveCount(2);

    await page.getByRole("button", { name: "Undo" }).click();
    await expect(steps(page)).toHaveCount(3);
    expect(await steps(page).allInnerTexts()).toEqual(before);

    await page.getByRole("button", { name: "Redo" }).click();
    await expect(steps(page)).toHaveCount(2);

    await page.getByRole("button", { name: "Undo" }).click();
    await expect(steps(page)).toHaveCount(3);
  });

  test("a duplicate gets a fresh id and the source keeps its own", async ({ page }) => {
    await addThreeSteps(page);
    await steps(page).filter({ hasText: "First" }).click();
    const sourceId = await page.locator("#selected-step-id").textContent();

    await page.getByRole("button", { name: "Duplicate step" }).click();
    const copyId = await page.locator("#selected-step-id").textContent();

    expect(copyId).not.toBe(sourceId);
    await expect(steps(page)).toHaveCount(4);
    await steps(page).first().click();
    expect(await page.locator("#selected-step-id").textContent()).toBe(sourceId);
  });

  test("renames, collapses and disables a section", async ({ page }) => {
    await addThreeSteps(page);

    await page.getByLabel("Section name for steps").fill("Setup");
    await expect(page.getByLabel("Section name for steps")).toHaveValue("Setup");

    await page.getByRole("button", { name: "Collapse Setup" }).click();
    await expect(page.getByText("3 steps hidden")).toBeVisible();
    await expect(steps(page)).toHaveCount(0);

    await page.getByRole("button", { name: "Expand Setup" }).click();
    await expect(steps(page)).toHaveCount(3);

    await page.getByRole("button", { name: "Disable Setup" }).click();
    await expect(steps(page).first()).toContainText("Disabled");
    await page.getByRole("button", { name: "Enable Setup" }).click();
    await expect(steps(page).first()).not.toContainText("Disabled");
  });

  test("warns before a deletion that would break a linked step", async ({ page }) => {
    // A check, then a checkpoint linked to it (ASSERT-03).
    await page.getByRole("button", { name: "Add check" }).click();
    await page.getByLabel("Target element").fill("Dashboard");
    const checkId = (await page.locator("#selected-step-id").textContent()) ?? "";
    expect(checkId).not.toBe("");

    await page.getByRole("button", { name: "Add screenshot" }).click();
    await page.getByLabel("Linked to check").selectOption(checkId);
    await expect(page.getByLabel("Linked to check")).toHaveValue(checkId);

    // Deleting the check is held back, naming what would break.
    await steps(page).first().click();
    expect(await page.locator("#selected-step-id").textContent()).toBe(checkId);
    await page.getByRole("button", { name: "Delete step" }).click();

    const warning = page.locator("#broken-links");
    await expect(warning).toBeVisible();
    await expect(warning).toContainText("would break");
    await expect(steps(page)).toHaveCount(2);

    // Keeping the step cancels the deletion.
    await page.getByRole("button", { name: "Keep the step" }).click();
    await expect(warning).toHaveCount(0);
    await expect(steps(page)).toHaveCount(2);

    // Deleting anyway goes through.
    await page.getByRole("button", { name: "Delete step" }).click();
    await page.getByRole("button", { name: "Delete anyway" }).click();
    await expect(steps(page)).toHaveCount(1);
  });

  test("keyboard navigation keeps focus on the selected row", async ({ page }) => {
    await addThreeSteps(page);

    await steps(page).nth(2).focus();
    await page.keyboard.press("ArrowUp");
    await expect(steps(page).nth(1)).toHaveAttribute("aria-selected", "true");
    await expect(steps(page).nth(1)).toBeFocused();

    await page.keyboard.press("ArrowUp");
    await expect(steps(page).nth(0)).toBeFocused();
    await page.keyboard.press("ArrowUp");
    await expect(steps(page).nth(0)).toBeFocused();
  });
});

// ---------------------------------------------------------------------------
// ST-10.1: numbered steps, their operations, and editing each at its own level.
// ---------------------------------------------------------------------------

/** A case as the manager reads it: a block reference, then a three-operation step. */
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

  test.beforeEach(async ({ page }) => {
    await editor?.stop();
    root = mkdtempSync(join(tmpdir(), "atomy-steps-"));
    store = new WorkspaceStore(join(root, "workspace.sqlite"));
    editor = await startEditor({ store });

    const blockUuid = store.createBlock(editor.workspaceId, "BLK-LOGIN", "Login");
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
    const caseUuid = store.createCase(editor.workspaceId, "ACC-001", "Check account types");
    store.saveSnapshot(caseUuid, accountTypesCase(caseUuid, blockUuid));

    await page.goto(editor.url);
    await page.getByRole("button", { name: "Library", exact: true }).click();
    await page.getByRole("button", { name: "Open ACC-001" }).click();
    await page.getByRole("button", { name: "Case", exact: true }).click();
  });

  test.afterEach(() => {
    store?.close();
    rmSync(root, { recursive: true, force: true });
  });

  test("reads as numbered steps and opens one to the operations it runs", async ({ page }) => {
    // PROJ-02: two numbered steps, not four operations.
    await expect(page.locator("#step-count")).toHaveText("2 steps");
    await expect(steps(page)).toHaveCount(2);
    await expect(steps(page).first()).toContainText("Sign in with an administrator account.");

    const second = steps(page).nth(1);
    await expect(second).toContainText("Open account settings and read the available types.");
    await expect(second).toContainText("3 operations");
    await expect(second).toHaveAttribute("aria-expanded", "false");

    await page.getByRole("button", { name: "Expand step 2" }).click();
    await expect(steps(page)).toHaveCount(5);
    await expect(steps(page).nth(2)).toContainText("2.1");
    await expect(steps(page).nth(3)).toContainText("2.2");
    await expect(steps(page).nth(4)).toContainText("2.3");

    await page.getByRole("button", { name: "Collapse step 2" }).click();
    await expect(steps(page)).toHaveCount(2);

    // PROJ-02: editing never opens the target.
    expect(editor.controller.page).toBeNull();
  });

  test("keeps the wording, what runs and the evidence caption apart", async ({ page }) => {
    await steps(page).nth(1).click();

    const properties = page.locator("#step-properties");
    await expect(properties).toContainText("Step 2");
    await expect(page.locator("#selected-instruction-id")).toHaveText("step-types");
    await expect(page.getByLabel("Step instruction")).toHaveValue(
      "Open account settings and read the available types.",
    );
    await expect(page.getByLabel("Step expected result")).toHaveValue(
      "The only options are Administrator and Member.",
    );
    await expect(page.locator("#step-operations")).toContainText("2.3");

    // PROJ-02: changing prose alone changes nothing about what runs.
    await page.getByLabel("Step instruction").fill("Read the account types a new admin may pick.");
    await expect(steps(page).nth(1)).toContainText("Read the account types a new admin may pick.");
    await expect(page.locator("#step-operations")).toContainText("Account settings");

    // The evidence caption belongs to the step, beside its wording.
    await page.getByLabel("Evidence caption for types-shot").fill("The two account types");
    await expect(page.getByLabel("Evidence caption for types-shot")).toHaveValue(
      "The two account types",
    );

    // Selecting one operation edits what that operation actually checks.
    await page.getByRole("button", { name: "Expand step 2" }).click();
    await steps(page).nth(3).click();
    await expect(page.locator("#selected-step-id")).toHaveText("types-visible");
    await page.getByLabel("Target element").fill("Account type");
    await expect(steps(page).nth(3)).toContainText("Account type");
    // The step's own wording is untouched by the change to its check.
    await expect(page.getByLabel("Step instruction")).toHaveValue(
      "Read the account types a new admin may pick.",
    );
  });

  test("moves, duplicates and deletes the whole step, renumbering as it goes", async ({ page }) => {
    await steps(page).nth(1).click();
    await page.getByRole("button", { name: "Move up" }).click();

    // PROJ-02: the move carried all three operations and renumbered immediately.
    await expect(steps(page).first()).toContainText("Open account settings");
    await expect(steps(page).first()).toContainText("3 operations");
    await expect(steps(page).nth(1)).toContainText("Sign in with an administrator account.");
    await expect(steps(page).first()).toBeFocused();

    // Alt+↓ does the same from the keyboard, and focus follows the step.
    await page.keyboard.press("Alt+ArrowDown");
    await expect(steps(page).nth(1)).toContainText("Open account settings");
    await expect(steps(page).nth(1)).toBeFocused();

    await page.getByRole("button", { name: "Duplicate step" }).click();
    await expect(page.locator("#step-count")).toHaveText("3 steps");
    await expect(steps(page).nth(2)).toContainText("3 operations");
    const copyId = await page.locator("#selected-instruction-id").textContent();
    expect(copyId).not.toBe("step-types");

    await page.getByRole("button", { name: "Delete step" }).click();
    await expect(page.locator("#step-count")).toHaveText("2 steps");

    await page.getByRole("button", { name: "Undo" }).click();
    await expect(page.locator("#step-count")).toHaveText("3 steps");
    await page.getByRole("button", { name: "Redo" }).click();
    await expect(page.locator("#step-count")).toHaveText("2 steps");
  });

  test("a block's own operations stay read-only inside the case", async ({ page }) => {
    await steps(page).first().click();

    // The case shows one reference, never the block's steps as editable rows.
    await expect(steps(page)).toHaveCount(2);
    await expect(page.locator("#step-operations")).toContainText("read-only");
    await expect(page.locator("#block-reference")).toContainText("Login");
    await expect(page.locator("#block-readonly")).toContainText("belong to the block");

    const before = await steps(page).allInnerTexts();
    await page.getByLabel("Step instruction").fill("Sign in as an administrator.");
    // Only the step's own wording changed; the block is exactly as it was.
    expect(store.readActiveBlock(store.listCases(editor.workspaceId, { kind: "block" })[0]!.uuid)?.steps)
      .toHaveLength(2);
    expect((await steps(page).allInnerTexts()).length).toBe(before.length);
  });
});
