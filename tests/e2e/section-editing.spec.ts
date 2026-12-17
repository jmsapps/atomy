import { expect, test, type Page } from "@playwright/test";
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
