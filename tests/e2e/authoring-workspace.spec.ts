import { expect, test, type Page } from "@playwright/test";
import { startEditor, stopRecording, type RunningEditor } from "../support/editor.js";
import { VITE_URL } from "../support/practice.js";

async function openTarget(page: Page): Promise<void> {
  await page.getByLabel("Target URL").fill(`${VITE_URL}/login`);
  await page.getByRole("button", { name: "Open browser" }).click();
  await expect(page.getByText("Target open", { exact: true })).toBeVisible();
}

/** Native <option> elements also carry the option role, so always scope to the list. */
function steps(page: Page) {
  return page.getByRole("listbox", { name: "Case steps" }).getByRole("option");
}

async function addSignInSteps(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Add action" }).click();
  await page.getByLabel("Target element").fill("Sign in");
  await page.getByRole("button", { name: "Add check" }).click();
  await page.getByLabel("Target element").fill("Dashboard");
}

test.describe("first-run workspace (ST-4.1)", () => {
  let editor: RunningEditor;

  test.afterEach(async () => {
    await editor?.stop();
  });

  test("guides an empty session to a target and a blank case by keyboard alone", async ({ page }) => {
    editor = await startEditor();
    await page.goto(editor.url);
    await expect(page.getByText("Connected")).toBeVisible();

    // An empty session starts on the case, with a blank in-memory draft.
    await expect(page.getByRole("button", { name: "Case" })).toHaveAttribute("aria-current", "page");
    await expect(page.getByLabel("Case title")).toHaveValue("Untitled case");
    await expect(page.getByText("This case has no steps yet.")).toBeVisible();
    await expect(page.getByText("Not recording")).toBeVisible();

    // Reach the target field and open it without touching the mouse.
    const field = page.getByLabel("Target URL");
    await field.focus();
    await expect(field).toBeFocused();
    await page.keyboard.type(`${VITE_URL}/login`);
    await page.keyboard.press("Tab");
    await expect(page.getByRole("button", { name: "Open browser" })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.getByText("Target open", { exact: true })).toBeVisible();
  });

  test("recovers from an invalid URL and reopens the same draft", async ({ page }) => {
    editor = await startEditor();
    await page.goto(editor.url);

    await page.getByLabel("Case title").fill("Successful login");
    await page.getByRole("button", { name: "Add action" }).click();
    await page.getByLabel("Target element").fill("Sign in");

    await page.getByLabel("Target URL").fill("nonsense");
    await page.getByRole("button", { name: "Open browser" }).click();
    await expect(page.getByRole("alert")).toBeVisible();

    // The error costs neither the typed URL nor the draft.
    await expect(page.getByLabel("Target URL")).toHaveValue("nonsense");
    await expect(page.getByLabel("Case title")).toHaveValue("Successful login");
    await expect(steps(page).filter({ hasText: "Select “Sign in”" })).toBeVisible();

    await openTarget(page);
    await expect(page.getByLabel("Case title")).toHaveValue("Successful login");
    await expect(steps(page).filter({ hasText: "Select “Sign in”" })).toBeVisible();
  });

  test("has readable labels, visible focus and no dead navigation", async ({ page }) => {
    editor = await startEditor();
    await page.goto(editor.url);

    for (const label of ["Target URL", "Case title"]) {
      await expect(page.getByLabel(label)).toBeVisible();
    }

    const button = page.getByRole("button", { name: "Open browser" });
    await button.focus();
    const outline = await button.evaluate((node) => getComputedStyle(node).outlineStyle);
    expect(outline).not.toBe("none");

    // The library is a real destination.
    await page.getByRole("button", { name: "Library", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Library" })).toBeVisible();
    await expect(page.getByLabel("Search cases")).toBeVisible();
    await page.getByRole("button", { name: "Case", exact: true }).click();
    await expect(page.getByLabel("Case title")).toBeVisible();

    // Reports and Blocks are working destinations now, not placeholders.
    for (const [item, control] of [
      ["Reports", "Export the report folder"],
      ["Blocks", "Search blocks"],
    ] as const) {
      await page.getByRole("button", { name: item, exact: true }).click();
      await expect(page.getByRole("heading", { name: item })).toBeVisible();
      await expect(page.getByLabel(control).or(page.getByRole("button", { name: control }))).toBeVisible();
      await expect(page.locator("#reserved-note")).toHaveCount(0);
      await page.getByRole("button", { name: "Case", exact: true }).click();
      await expect(page.getByLabel("Case title")).toBeVisible();
    }

    // Every still-reserved destination explains itself and offers a way back.
    for (const item of ["Settings"]) {
      await page.getByRole("button", { name: item }).click();
      await expect(page.getByRole("heading", { name: item })).toBeVisible();
      await expect(page.locator("#reserved-note")).not.toHaveText("");
      await page.getByRole("button", { name: "Back to the case" }).click();
      await expect(page.getByLabel("Case title")).toBeVisible();
    }
  });
});

test.describe("recording workspace (ST-4.2)", () => {
  let editor: RunningEditor;

  test.afterEach(async () => {
    await editor?.stop();
  });

  test("moves through empty, recording, paused and stopped states", async ({ page }) => {
    editor = await startEditor();
    await page.goto(editor.url);

    // Empty: recording is unavailable until a target is open.
    await expect(page.getByText("Not recording")).toBeVisible();
    await expect(page.getByRole("button", { name: "Record", exact: true })).toBeDisabled();
    await expect(page.getByRole("button", { name: "Pause" })).toBeDisabled();
    await expect(page.getByRole("button", { name: "Finish" })).toBeDisabled();

    await openTarget(page);
    await expect(page.getByRole("button", { name: "Record", exact: true })).toBeEnabled();

    await page.getByRole("button", { name: "Record", exact: true }).click();
    await expect(page.getByText("Recording", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Record", exact: true })).toBeDisabled();
    await expect(page.getByRole("button", { name: "Pause" })).toBeEnabled();

    await page.getByRole("button", { name: "Pause" }).click();
    await expect(page.getByText("Paused", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Resume" })).toBeEnabled();
    await expect(page.getByRole("button", { name: "Pause" })).toBeDisabled();

    await page.getByRole("button", { name: "Resume" }).click();
    await expect(page.getByText("Recording", { exact: true })).toBeVisible();

    await editor.controller.page!.getByRole("button", { name: "Show recovery options" }).click();
    await stopRecording(editor, page, "Show the recovery options.");
    await expect(page.getByText("Recording finished")).toBeVisible();
    await expect(page.getByRole("button", { name: "Pause" })).toBeDisabled();
    await expect(page.getByRole("button", { name: "Finish" })).toBeDisabled();
  });

  test("shows a disconnected state and pauses capture when the editor goes away", async ({ page }) => {
    editor = await startEditor();
    await page.goto(editor.url);
    await openTarget(page);
    await page.getByRole("button", { name: "Record", exact: true }).click();
    await expect(page.getByText("Recording", { exact: true })).toBeVisible();

    await editor.stop();

    await expect(page.getByText("Disconnected — capture paused")).toBeVisible();
    await expect(page.getByRole("button", { name: "Record", exact: true })).toBeDisabled();
    await expect(page.getByRole("button", { name: "Open browser" })).toBeDisabled();
  });

  test("selection follows stable step ids through edits and moves", async ({ page }) => {
    editor = await startEditor();
    await page.goto(editor.url);
    await addSignInSteps(page);

    const selectedId = await page.locator("#selected-step-id").textContent();
    expect(selectedId).not.toBe("");

    await page.getByRole("textbox", { name: "Instruction", exact: true }).fill("Confirm the dashboard appears");
    expect(await page.locator("#selected-step-id").textContent()).toBe(selectedId);

    await page.getByRole("button", { name: "Move up" }).click();
    expect(await page.locator("#selected-step-id").textContent()).toBe(selectedId);
    await expect(steps(page).first()).toHaveAttribute("aria-selected", "true");

    await page.getByRole("button", { name: "Duplicate step" }).click();
    const duplicateId = await page.locator("#selected-step-id").textContent();
    expect(duplicateId).not.toBe(selectedId);
    await expect(page.getByText("3 steps")).toBeVisible();
  });

  test("keyboard editing changes only the selected row", async ({ page }) => {
    editor = await startEditor();
    await page.goto(editor.url);
    await addSignInSteps(page);

    const options = steps(page);
    await expect(options).toHaveCount(2);
    const before = await options.first().innerText();

    // Move the selection with the keyboard, then edit through the properties panel.
    await options.nth(1).focus();
    await page.keyboard.press("ArrowUp");
    await expect(options.first()).toHaveAttribute("aria-selected", "true");
    await page.getByLabel("Target element").fill("Submit");

    await expect(options.first()).toContainText("Submit");
    await expect(options.nth(1)).toContainText("Dashboard");
    expect(await options.nth(1).innerText()).not.toBe(before);
  });

  test("clicking in the editor never creates a step", async ({ page }) => {
    editor = await startEditor();
    await page.goto(editor.url);
    await openTarget(page);
    await page.getByRole("button", { name: "Record", exact: true }).click();

    await expect(page.getByText("This case has no steps yet.")).toBeVisible();

    // Ordinary editor interaction while recording.
    await page.getByLabel("Case title").click();
    await page.getByLabel("Case title").fill("Login");
    await page.getByRole("tab", { name: "Instructions" }).click();
    await page.getByRole("button", { name: "Blocks" }).click();
    await page.getByLabel("Search blocks").fill("login");
    await page.getByRole("button", { name: "Case", exact: true }).click();

    await expect(page.getByText("This case has no steps yet.")).toBeVisible();
    await expect(page.getByText("Recording", { exact: true })).toBeVisible();
  });
});

test.describe("preview and result surfaces (ST-4.3)", () => {
  let editor: RunningEditor;

  test.afterEach(async () => {
    await editor?.stop();
  });

  async function longCase(page: Page): Promise<void> {
    await page.getByLabel("Case title").fill("Customer administration journey");
    for (let index = 0; index < 5; index += 1) {
      await page.getByRole("button", { name: "Add action" }).click();
      await page.getByLabel("Target element").fill(`Control ${index + 1}`);
      await page.getByRole("button", { name: "Add check" }).click();
      await page.getByLabel("Target element").fill(`Heading ${index + 1}`);
    }
    await page.getByRole("button", { name: "Add screenshot" }).click();
    await expect(page.getByText("11 steps")).toBeVisible();
  }

  test("previews instructions for a long case at narrow and wide desktop sizes", async ({ page }) => {
    editor = await startEditor();
    await page.goto(editor.url);
    await longCase(page);

    await page.getByRole("tab", { name: "Instructions" }).click();
    const rows = page.getByRole("tabpanel").getByRole("row");
    await expect(rows).toHaveCount(12); // header + 11 steps

    for (const size of [
      { width: 1440, height: 900 },
      { width: 1024, height: 700 },
    ]) {
      await page.setViewportSize(size);
      await expect(page.getByRole("tabpanel").getByRole("row").nth(1)).toBeVisible();
      await expect(page.getByText("Not recording")).toBeVisible();
      // Wide content scrolls inside its own panel; the page itself never does.
      const pageOverflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(pageOverflow).toBeLessThanOrEqual(1);
    }
  });

  test("shows unsaved, running, failed and cancelled states", async ({ page }) => {
    editor = await startEditor();
    await page.goto(editor.url);

    await expect(page.getByText("Unsaved changes")).toHaveCount(0);
    await page.getByRole("button", { name: "Add check" }).click();
    await expect(page.getByText("Unsaved changes")).toBeVisible();

    await page.getByRole("tab", { name: "Results" }).click();
    await expect(page.locator("#run-summary")).toHaveText("Outcome: Not run yet");

    await page.getByLabel("Run state").selectOption("running");
    await expect(page.locator("#run-summary")).toHaveText("Outcome: Running");

    await page.getByLabel("Run state").selectOption("cancelled");
    await expect(page.locator("#run-summary")).toHaveText("Outcome: Cancelled");

    await page.getByLabel("Run state").selectOption("passed");
    // A completed run with an unexecuted step cannot be a pass (RUN-05).
    await expect(page.locator("#run-summary")).toHaveText("Outcome: Failed");
  });

  test("navigates from a failing result to the step without losing edits", async ({ page }) => {
    editor = await startEditor();
    await page.goto(editor.url);
    await openTarget(page);
    await page.getByRole("button", { name: "Record", exact: true }).click();
    await longCase(page);

    const failing = (await steps(page).nth(3).getAttribute("data-step-id")) ?? "";
    expect(failing).not.toBe("");

    // An edit in progress on a different step.
    await steps(page).nth(0).click();
    await page.getByRole("textbox", { name: "Instruction", exact: true }).fill("Edit in progress");

    await page.getByRole("tab", { name: "Results" }).click();
    await page.getByLabel(`Outcome for ${failing}`).selectOption("failed");
    await page.getByLabel(`Observed for ${failing}`).fill("Expected 3 items, observed 2");
    await expect(page.locator("#run-summary")).toHaveText("Outcome: Failed");

    await page.getByRole("button", { name: `Go to failing step ${failing}` }).click();

    await expect(page.locator("#selected-step-id")).toHaveText(failing);
    await expect(page.getByLabel("Target element")).toBeFocused();
    // Recording status stays visible throughout.
    await expect(page.getByText("Recording", { exact: true })).toBeVisible();

    // The earlier edit survived the trip through the results view.
    await steps(page).nth(0).click();
    await expect(page.getByRole("textbox", { name: "Instruction", exact: true })).toHaveValue(
      "Edit in progress",
    );
    await expect(page.getByLabel(`Observed for ${failing}`)).toHaveValue(
      "Expected 3 items, observed 2",
    );
  });

  test("shows a validation error beside the property it belongs to", async ({ page }) => {
    editor = await startEditor();
    await page.goto(editor.url);

    await page.getByRole("button", { name: "Add check" }).click();
    const field = page.getByLabel("Target element");
    await expect(field).toHaveAttribute("aria-invalid", "true");

    const describedBy = await field.getAttribute("aria-describedby");
    expect(describedBy).toBe("step-target-error");
    await expect(page.locator("#step-target-error")).toHaveText(
      "Choose the element this step acts on.",
    );
    await expect(steps(page).first()).toContainText("Needs attention");

    await field.fill("Dashboard");
    await expect(field).toHaveAttribute("aria-invalid", "false");
    await expect(page.locator("#step-target-error")).toHaveCount(0);
    await expect(steps(page).first()).not.toContainText("Needs attention");
  });
});

// ---------------------------------------------------------------------------
// ST-10.2: assembling one step in the editor, with the target closed.
// ---------------------------------------------------------------------------

test.describe("assembling a step in the editor (ST-10.2, PROJ-02)", () => {
  let editor: RunningEditor;

  test.beforeEach(async ({ page }) => {
    editor = await startEditor();
    await page.goto(editor.url);
  });

  test.afterEach(async () => {
    await editor?.stop();
  });

  test("builds a check and a screenshot into one step without running anything", async ({
    page,
  }) => {
    // An empty case offers the first position and nothing else.
    await expect(page.locator("#add-before")).toBeDisabled();
    await page.locator("#add-after").click();
    await expect(page.locator("#step-builder")).toContainText("as the first step");
    await expect(page.locator("#builder-empty")).toBeVisible();
    await expect(page.locator("#builder-save-step")).toBeDisabled();

    await page.locator("#builder-add-check").click();
    await page.locator("#builder-add-screenshot").click();
    await expect(page.locator("#builder-count")).toHaveText("2 operations");

    await page.locator("#builder-save-step").click();
    await page.getByRole("dialog", { name: "Save Step" }).waitFor();
    await page.locator("#step-instruction").fill("Check the Account settings link is visible.");
    await page.locator("#step-expected").fill("The link is on the dashboard.");
    await page.locator("#confirm-save-step").click();

    // PROJ-02: one numbered step holding both operations, and nothing ran.
    await expect(page.locator("#step-count")).toHaveText("1 step");
    await expect(steps(page).first()).toContainText("Check the Account settings link is visible.");
    await expect(steps(page).first()).toContainText("2 operations");
    await expect(page.getByLabel("Step expected result")).toHaveValue(
      "The link is on the dashboard.",
    );
    expect(editor.controller.page).toBeNull();

    // SHOT-01: a screenshot defined here is a setting for replay, not a capture.
    await page.getByRole("button", { name: "Expand step 1" }).click();
    await steps(page).nth(2).click();
    await expect(page.locator("#step-caption")).toHaveValue("the current view");
    await expect(page.locator("#checkpoint-preview")).toHaveCount(0);
  });

  test("puts a step before or after the one selected, and at the end", async ({ page }) => {
    await addSignInSteps(page);
    await expect(page.locator("#step-count")).toHaveText("2 steps");

    // Before the selected step.
    await steps(page).first().click();
    await page.locator("#add-before").click();
    await expect(page.locator("#step-builder")).toContainText("before step 1");
    await page.locator("#builder-add-action").click();
    await page.locator("#builder-save-step").click();
    await page.locator("#step-instruction").fill("Open the dashboard.");
    await page.locator("#confirm-save-step").click();

    await expect(steps(page).first()).toContainText("Open the dashboard.");
    await expect(page.locator("#step-count")).toHaveText("3 steps");

    // After the last step, which is the final position.
    await steps(page).nth(2).click();
    await page.locator("#add-after").click();
    await expect(page.locator("#step-builder")).toContainText("after step 3");
    await page.locator("#builder-add-check").click();
    await page.locator("#builder-save-step").click();
    await page.locator("#step-instruction").fill("Check the badge.");
    await page.locator("#confirm-save-step").click();

    await expect(page.locator("#step-count")).toHaveText("4 steps");
    await expect(steps(page).nth(3)).toContainText("Check the badge.");
  });

  test("cancelling adds nothing and leaves the selection where it was", async ({ page }) => {
    await addSignInSteps(page);
    await steps(page).first().click();
    const selected = await page.locator("#selected-step-id").textContent();

    await page.locator("#add-after").click();
    await page.locator("#builder-add-check").click();
    await page.locator("#builder-save-step").click();
    await page.getByRole("dialog", { name: "Save Step" }).waitFor();
    await page.locator("#cancel-save-step").click();
    await page.locator("#builder-cancel").click();

    await expect(page.locator("#step-builder")).toHaveCount(0);
    await expect(page.locator("#step-count")).toHaveText("2 steps");
    expect(await page.locator("#selected-step-id").textContent()).toBe(selected);
    // The abandoned operation is nowhere in the draft.
    await expect(steps(page)).toHaveCount(2);
    await expect(page.locator("#builder-operations")).toHaveCount(0);
  });

  test("numbers and navigates a fifty-step case by keyboard, and reaches its issue", async ({
    page,
  }) => {
    for (let index = 0; index < 50; index += 1) {
      await page.getByRole("button", { name: "Add action" }).click();
      await page.getByLabel("Target element").fill(`Control ${index + 1}`);
    }
    await expect(page.locator("#step-count")).toHaveText("50 steps");
    await expect(steps(page)).toHaveCount(50);
    await expect(steps(page).nth(49)).toContainText("Control 50");

    // Arrow keys walk the list from wherever focus is.
    await steps(page).nth(10).focus();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await expect(steps(page).nth(12)).toBeFocused();
    await expect(steps(page).nth(12)).toHaveAttribute("aria-selected", "true");

    // EDIT-01: a step that cannot run is flagged where it sits, and arriving at it
    // by keyboard shows the property that is wrong.
    await page.getByLabel("Target element").fill("");
    await expect(steps(page).nth(12)).toContainText("Needs attention");

    await steps(page).nth(20).focus();
    for (let back = 0; back < 8; back += 1) await page.keyboard.press("ArrowUp");
    await expect(steps(page).nth(12)).toBeFocused();
    await expect(page.locator("#step-target")).toHaveAttribute("aria-invalid", "true");
  });
});
