import { expect, test, type Page } from "@playwright/test";
import { saveStep, startEditor, type RunningEditor } from "../support/editor.js";
import {
  clickStep,
  editCase,
  insertStep,
  openBrowserAt,
  openProject,
  seedCase,
  showCollection,
  stepAction,
  stepRows,
  visibleStep,
} from "../support/manager.js";
import { VITE_URL } from "../support/practice.js";

const SIGN_IN = [clickStep("sign-in", "Sign in"), visibleStep("dashboard", "Dashboard")];

async function editSeeded(page: Page, editor: RunningEditor, steps = SIGN_IN): Promise<void> {
  seedCase(editor, { tcid: "LOGIN-001", name: "Successful login", steps });
  await openProject(page, editor);
  await editCase(page, "LOGIN-001");
}

function selectedId(page: Page): Promise<string | null> {
  return page.locator("#selected-step-id").getAttribute("data-step-id");
}

test.describe("first-run manager (PROJ-01, PROJ-02)", () => {
  let editor: RunningEditor;

  test.afterEach(async () => {
    await editor?.stop();
  });

  test("opens a project and then its browser by keyboard alone", async ({ page }) => {
    editor = await startEditor();
    editor.store.setWorkspaceStartUrl(editor.workspaceId, `${VITE_URL}/login`);
    await page.goto(editor.url);

    await page.getByRole("button", { name: "Open Practice" }).focus();
    await page.keyboard.press("Enter");
    await expect(page.getByText("No cases yet")).toBeVisible();

    await page.getByRole("button", { name: "Open browser" }).focus();
    await page.keyboard.press("Enter");
    await expect.poll(() => editor.controller.page?.url()).toBe(`${VITE_URL}/login`);
    expect(editor.recorder.mode).toBe("idle");
  });

  test("a refused project URL keeps what was typed and says why", async ({ page }) => {
    editor = await startEditor();
    await openProject(page, editor);
    await page.getByRole("button", { name: "Project", exact: true }).click();
    await page.getByRole("menuitem", { name: "Project details" }).click();
    await page.getByLabel("Project URL").fill("nonsense://");
    await page.getByRole("button", { name: "Save details" }).click();

    await expect(page.getByRole("alert")).toBeVisible();
    await expect(page.getByLabel("Project URL")).toHaveValue("nonsense://");
    expect(editor.store.listWorkspaces()[0]?.startUrl ?? null).toBeNull();
  });

  test("shows three collections, visible focus and no dead ends", async ({ page }) => {
    editor = await startEditor();
    await openProject(page, editor);

    await expect(page.getByRole("tab")).toHaveCount(3);
    const button = page.getByRole("button", { name: "Open browser" });
    await button.focus();
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Tab");
    await expect(button).toBeFocused();
    expect(await button.evaluate((node) => getComputedStyle(node).outlineStyle)).not.toBe("none");

    await showCollection(page, "Blocks");
    await expect(page.locator("#blocks-empty")).toBeVisible();
    await showCollection(page, "Suites");
    await expect(page.locator("#suites-empty")).toBeVisible();

    for (const [item, heading] of [
      ["Project details", "Project details"],
      ["Saved values", "Saved values"],
      ["Datasets", "Datasets"],
      ["Run history", "Run history"],
      ["Import project bundle", "Import project bundle"],
      ["Export project bundle", "Export project bundle"],
    ] as const) {
      await page.getByRole("button", { name: "Project", exact: true }).click();
      await page.getByRole("menuitem", { name: item, exact: true }).click();
      await expect(page.getByRole("heading", { name: heading, exact: true })).toBeVisible();
      await page.getByRole("button", { name: "Back to suites" }).click();
      await expect(page.getByRole("tab", { name: /^Suites/ })).toHaveAttribute("aria-selected", "true");
    }
  });
});

test.describe("recording status in the manager (PROJ-02)", () => {
  let editor: RunningEditor;

  test.beforeEach(async ({ page }) => {
    editor = await startEditor();
    await openProject(page, editor);
    await openBrowserAt(page, editor, `${VITE_URL}/login`);
  });

  test.afterEach(async () => {
    await editor?.stop();
  });

  test("follows the browser through recording, paused and stopped", async ({ page }) => {
    const mode = page.locator("#recording-mode");
    await expect(mode).toHaveCount(0);

    await editor.panel.press("Record");
    await expect(mode).toHaveText("Recording");

    await editor.controller.page!.getByRole("button", { name: "Show recovery options" }).click();
    await saveStep(editor, { instruction: "Show the recovery options." });
    await editor.panel.press("Stop");
    await expect(mode).toHaveText("Paused");
  });

  test("offers no recording controls of its own and never records manager clicks", async ({ page }) => {
    await editor.panel.press("Record");
    await expect(page.locator("#recording-mode")).toHaveText("Recording");
    for (const name of ["Record", "Pause", "Finish", "Stop", "Save Step", "New case"]) {
      await expect(page.getByRole("button", { name, exact: true })).toHaveCount(0);
    }

    const before = editor.recorder.steps().length;
    await showCollection(page, "Blocks");
    await showCollection(page, "Cases");
    expect(editor.recorder.steps()).toHaveLength(before);
    await expect(page.getByText("No cases yet")).toBeVisible();
  });

  test("says when Atomy goes away and stops offering the browser", async ({ page }) => {
    await editor.stop();
    await expect(page.locator("#connection-state")).toContainText("Disconnected");
    await expect(page.getByRole("button", { name: "Open browser" })).toBeDisabled();
  });
});

test.describe("editing an existing case (PROJ-02)", () => {
  let editor: RunningEditor;

  test.beforeEach(async () => {
    editor = await startEditor();
  });

  test.afterEach(async () => {
    await editor?.stop();
  });

  test("selection follows stable step ids through edits and moves", async ({ page }) => {
    await editSeeded(page, editor);
    await stepRows(page).nth(1).click();
    expect(await selectedId(page)).toBe("dashboard");

    await page.locator("#step-instruction").fill("Confirm the dashboard appears");
    expect(await selectedId(page)).toBe("dashboard");

    await page.getByRole("button", { name: "Move up" }).click();
    expect(await selectedId(page)).toBe("dashboard");
    await expect(stepRows(page).first()).toHaveAttribute("aria-selected", "true");

    await stepAction(page, "Duplicate step");
    await expect(stepRows(page)).toHaveCount(3);
    expect(await selectedId(page)).not.toBe("dashboard");
  });

  test("keyboard editing changes only the selected row", async ({ page }) => {
    await editSeeded(page, editor);
    const rows = stepRows(page);
    const second = await rows.nth(1).innerText();

    await rows.nth(1).focus();
    await page.keyboard.press("ArrowUp");
    await expect(rows.first()).toHaveAttribute("aria-selected", "true");
    await page.getByLabel("Element", { exact: true }).fill("Submit");

    await expect(rows.first()).toContainText("Submit");
    expect(await rows.nth(1).innerText()).toBe(second);
  });

  test("shows an issue beside its property and clears it when corrected", async ({ page }) => {
    await editSeeded(page, editor);
    await stepRows(page).nth(1).click();
    const field = page.getByLabel("Element", { exact: true });
    await field.fill("");

    await expect(field).toHaveAttribute("aria-invalid", "true");
    await expect(field).toHaveAttribute("aria-describedby", "step-target-error");
    await expect(page.locator("#step-target-error")).toHaveText("Choose the element this step acts on.");
    await expect(stepRows(page).nth(1)).toContainText("Choose the element this step acts on.");
    await expect(page.locator("#issue-count")).toContainText("1 thing to fix before saving");

    await stepRows(page).first().click();
    await page.locator("#save-case").click();
    await expect(field).toBeFocused();
    expect(await selectedId(page)).toBe("dashboard");
    expect(editor.store.listCases(editor.workspaceId)[0]?.activeNumber).toBe(1);

    await field.fill("Dashboard");
    await expect(field).toHaveAttribute("aria-invalid", "false");
    await expect(page.locator("#issue-bar")).toHaveCount(0);
  });

  test("walks between issues with Next issue", async ({ page }) => {
    await editSeeded(page, editor);
    for (const at of [0, 1]) {
      await stepRows(page).nth(at).click();
      await page.getByLabel("Element", { exact: true }).fill("");
    }
    await expect(page.locator("#issue-count")).toContainText("2 things to fix");
    await page.getByRole("button", { name: "Go to first issue" }).click();
    expect(await selectedId(page)).toBe("sign-in");
    await expect(page.locator("#step-target")).toBeFocused();
    await page.getByRole("button", { name: "Next issue" }).click();
    expect(await selectedId(page)).toBe("dashboard");
    await expect(page.locator("#step-target")).toBeFocused();
  });

  test("keeps controls reachable for fifty long steps and never scrolls sideways", async ({ page }) => {
    const long = "Quarterly reconciliation for archived_and_suspended_customers_with_unbroken_identifiers";
    await editSeeded(
      page,
      editor,
      Array.from({ length: 50 }, (_, at) => clickStep(`s${at}`, at % 7 === 3 ? `${long} ${at + 1}` : `Control ${at + 1}`)),
    );
    await expect(stepRows(page)).toHaveCount(50);

    for (const size of [{ width: 1280, height: 720 }, { width: 1024, height: 700 }]) {
      await page.setViewportSize(size);
      await stepRows(page).first().click();
      for (let at = 1; at < 50; at += 1) await page.keyboard.press("ArrowDown");
      const last = stepRows(page).nth(49);
      await expect(last).toBeFocused();
      const row = (await last.boundingBox())!;
      const footer = (await page.getByRole("button", { name: "Move up" }).boundingBox())!;
      expect(row.y + row.height).toBeLessThanOrEqual(footer.y);
      await expect(page.locator("#save-case")).toBeInViewport();
      await expect(page.getByRole("button", { name: "Step actions" })).toBeInViewport();
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
      ).toBeLessThanOrEqual(1);
    }

    await page.getByLabel("Element", { exact: true }).fill("");
    await stepRows(page).nth(40).click();
    for (let at = 40; at < 49; at += 1) await page.keyboard.press("ArrowDown");
    await expect(stepRows(page).nth(49)).toBeFocused();
    await expect(page.locator("#step-target")).toHaveAttribute("aria-invalid", "true");
  });
});

test.describe("assembling a step in the editor (PROJ-02)", () => {
  let editor: RunningEditor;

  test.beforeEach(async () => {
    editor = await startEditor();
  });

  test.afterEach(async () => {
    await editor?.stop();
  });

  test("builds a check that takes a screenshot without running anything", async ({ page }) => {
    await editSeeded(page, editor, []);
    await expect(page.locator("#steps-empty")).toBeVisible();
    await insertStep(page, "Add step");

    const saveNew = page.getByRole("button", { name: "Save Step" });
    await expect(saveNew).toBeDisabled();
    await page.getByRole("button", { name: "Add check" }).click();
    await expect(saveNew).toBeDisabled();
    await page.getByLabel("Element", { exact: true }).fill("Account settings");
    await page.getByRole("checkbox", { name: "Take a screenshot" }).check();
    await page.getByLabel("Screenshot caption").fill("The settings link");
    await page.getByRole("textbox", { name: "Instruction" }).fill("Check the Account settings link is visible.");
    await page.getByLabel("Expected result").fill("The link is on the dashboard.");
    await saveNew.click();

    await expect(stepRows(page).first()).toContainText("Check the Account settings link is visible.");
    await expect(page.locator("#new-step")).toHaveCount(0);
    expect(editor.controller.page).toBeNull();

    await stepRows(page).first().click();
    await expect(page.getByLabel("Expected result")).toHaveValue("The link is on the dashboard.");
    await expect(page.getByLabel("Screenshot caption")).toHaveValue("The settings link");

    await page.locator("#save-case").click();
    await expect(page.locator("#open-case-id")).toContainText("v2");
    const [saved] = editor.store.listCases(editor.workspaceId);
    const steps = editor.store.readActive(saved!.uuid)!.sections[0]!.steps;
    expect(steps.map((step) => step.kind)).toEqual(["assert"]);
    expect(steps[0]!.screenshot).toEqual({ area: "viewport", caption: "The settings link" });
  });

  test("puts a step before or after the one selected", async ({ page }) => {
    await editSeeded(page, editor);
    await stepRows(page).first().click();
    await insertStep(page, "Add before");
    await expect(page.locator("#new-step-heading")).toHaveText("Insert before step 1");
    await page.getByRole("button", { name: "Add action" }).click();
    await page.getByLabel("Element", { exact: true }).fill("Open");
    await page.getByRole("textbox", { name: "Instruction" }).fill("Open the dashboard.");
    await page.getByRole("button", { name: "Save Step" }).click();
    await expect(stepRows(page)).toHaveCount(3);
    await expect(stepRows(page).first()).toContainText("Open the dashboard.");

    await stepRows(page).nth(2).click();
    await insertStep(page, "Add after");
    await expect(page.locator("#new-step-heading")).toHaveText("Insert after step 3");
    await page.getByRole("button", { name: "Add check" }).click();
    await page.getByLabel("Element", { exact: true }).fill("Badge");
    await page.getByRole("textbox", { name: "Instruction" }).fill("Check the badge.");
    await page.getByRole("button", { name: "Save Step" }).click();
    await expect(stepRows(page).nth(3)).toContainText("Check the badge.");
  });

  test("cancelling adds nothing and leaves the selection where it was", async ({ page }) => {
    await editSeeded(page, editor);
    await stepRows(page).first().click();
    await insertStep(page, "Add after");
    await page.getByRole("button", { name: "Add check" }).click();
    await page.getByRole("button", { name: "Cancel" }).click();

    await expect(page.locator("#new-step")).toHaveCount(0);
    await expect(stepRows(page)).toHaveCount(2);
    expect(await selectedId(page)).toBe("sign-in");
    await expect(page.locator("#unsaved-state")).toHaveCount(0);
  });
});
