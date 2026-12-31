import { expect, test, type Page } from "@playwright/test";
import { openAt, startEditor, type RunningEditor } from "../support/editor.js";
import {
  clickStep,
  editCase,
  expectOutcome,
  insertStep,
  openProject,
  runCase,
  seedCase,
  startPreparedRecording,
  stepRows,
} from "../support/manager.js";
import { VITE_URL } from "../support/practice.js";

let editor: RunningEditor | undefined;

test.afterEach(async () => {
  await editor?.stop();
  editor = undefined;
});

async function pressButton(page: Page, name: string): Promise<void> {
  const button = page.getByRole("button", { name, exact: true });
  await expect(button).toBeEnabled();
  await button.focus();
  await page.keyboard.press("Enter");
}

async function pressMenuItem(page: Page, menu: string, item: string): Promise<void> {
  await pressButton(page, menu);
  const wanted = page.getByRole("menuitem", { name: item, exact: true });
  const items = await page.getByRole("menuitem").count();
  for (let moved = 0; moved < items && !(await wanted.evaluate((node) => node === document.activeElement)); moved += 1) {
    await page.keyboard.press("ArrowDown");
  }
  await expect(wanted).toBeFocused();
  await page.keyboard.press("Enter");
}

test("authors, reorders and saves a case with the keyboard alone (OPS-02)", async ({ page }) => {
  editor = await startEditor({ noEnvironment: true });
  const uuid = seedCase(editor, { tcid: "KEY-001", name: "Keyboard only" });
  await page.goto(editor.url);
  await pressButton(page, "Open Practice");

  await pressMenuItem(page, "Environment: none selected", "Manage environments");
  await pressButton(page, "Add environment");
  for (const [label, value] of [["Name", "LOCAL"], ["Base URL", VITE_URL]] as const) {
    await page.getByRole("dialog").getByLabel(label).focus();
    await page.keyboard.type(value);
  }
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Add environment" })).toBeFocused();
  await pressButton(page, "Back to cases");
  await pressButton(page, "Open browser");
  await expect.poll(() => editor!.controller.page?.url() ?? "", { timeout: 20_000 }).toContain(VITE_URL);

  await pressButton(page, "Details for KEY-001");
  await pressButton(page, "Edit KEY-001");
  for (const [item, element] of [["Add step", "Email"], ["Add after", "Password"]] as const) {
    await pressMenuItem(page, "Insert", item);
    await pressButton(page, "Add action");
    await page.getByLabel("Element", { exact: true }).focus();
    await page.keyboard.type(element);
    await pressButton(page, "Save Step");
  }
  const rows = stepRows(page);
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toContainText("Email");
  await expect(rows.nth(1)).toContainText("Password");

  // Arrow keys move the selection; Alt with an arrow key moves the step itself.
  await rows.nth(1).focus();
  await page.keyboard.press("Alt+ArrowUp");
  await expect(rows.nth(0)).toContainText("Password");
  await expect(rows.nth(1)).toContainText("Email");
  // The moved step keeps focus, so a second press moves it again.
  await expect(rows.nth(0)).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(rows.nth(1)).toBeFocused();

  await pressButton(page, "Save");
  await expect(page.locator("#unsaved-state")).toHaveCount(0);
  expect(editor.store.readActive(uuid)?.sections[0]?.steps.map((step) => step.target?.name)).toEqual([
    "Password",
    "Email",
  ]);
});

test("a save that cannot succeed says why and focuses the field to fix (OPS-02)", async ({ page }) => {
  editor = await startEditor();
  const uuid = seedCase(editor, { tcid: "KEY-002", name: "Needs a target", steps: [clickStep("open", "Email")] });
  await openProject(page, editor);
  await editCase(page, "KEY-002");
  await stepRows(page).first().click();
  const field = page.getByLabel("Element", { exact: true });
  await field.fill("");

  await pressButton(page, "Save");
  await expect(field).toHaveAttribute("aria-invalid", "true");
  await expect(field).toBeFocused();
  await expect(page.locator("#step-target-error")).toHaveText("Choose the element this step acts on.");
  await expect(page.locator("#issue-bar")).toBeVisible();
  await expect(page.locator("#unsaved-state")).toBeVisible();
  expect(editor.store.history(uuid)).toHaveLength(1);

  await page.keyboard.type("Email");
  await expect(field).toHaveAttribute("aria-invalid", "false");
});

test("discarding a browser recording keeps the draft that was being edited (OPS-02)", async ({ page }) => {
  editor = await startEditor();
  seedCase(editor, { tcid: "KEY-003", name: "Keeps its draft" });
  await openProject(page, editor);
  await editCase(page, "KEY-003");
  await page.getByLabel("Case title").fill("Work in progress");
  await insertStep(page, "Add step");
  await page.getByRole("button", { name: "Add action" }).click();
  await page.getByLabel("Element", { exact: true }).fill("Email");
  await page.getByRole("button", { name: "Save Step" }).click();

  await openAt(editor, `${VITE_URL}/login`);
  const { panel } = editor;
  await panel.press("Record");
  await expect.poll(() => editor!.recorder.mode).toBe("recording");
  await panel.press("Stop");
  await panel.waitForTitle("Nothing recorded");
  await panel.click("Discard");
  expect(editor.recorder.mode).toBe("idle");

  await expect(stepRows(page)).toHaveCount(1);
  await expect(stepRows(page).first()).toContainText("Email");
  await expect(page.locator("#unsaved-state")).toBeVisible();
  await page.getByRole("button", { name: "Case details" }).click();
  await expect(page.getByLabel("Case title")).toHaveValue("Work in progress");
});

test("cancelling a recording started from the editor leaves the case as it was (OPS-02)", async ({ page }) => {
  editor = await startEditor();
  const uuid = seedCase(editor, {
    tcid: "KEY-006",
    name: "Recording cancelled",
    steps: [{ id: "open", kind: "action", action: "goto", value: `${VITE_URL}/login` }],
  });
  const before = JSON.stringify(editor.store.readActive(uuid));
  await openAt(editor, `${VITE_URL}/login`);
  await openProject(page, editor);
  await editCase(page, "KEY-006");
  await stepRows(page).first().click();
  await insertStep(page, "Record after");
  await startPreparedRecording(page, editor);
  await editor.controller.page!.getByRole("button", { name: "Show recovery options" }).click();
  await expect.poll(() => editor!.recorder.pendingOperations).toBe(1);

  await page.getByRole("button", { name: "Cancel recording" }).click();
  await expect.poll(() => editor!.recorder.mode).toBe("idle");
  await expect(page.locator("#recording-here")).toHaveCount(0);
  await expect(stepRows(page)).toHaveCount(1);
  await expect(page.locator("#unsaved-state")).toHaveCount(0);
  expect(JSON.stringify(editor.store.readActive(uuid))).toBe(before);
});

test("cancelling a run keeps the results that already completed (OPS-02)", async ({ page }) => {
  editor = await startEditor();
  const uuid = editor.store.createCase(editor.workspaceId, "KEY-004", "Cancels mid-run");
  // Long enough to still be running when the reviewer decides to stop it.
  const checks = Array.from({ length: 800 }, (_, index) => ({
    id: `check-${index}`,
    kind: "assert" as const,
    enabled: true,
    target: { role: "heading", name: "Sign in" },
    property: "visibility" as const,
    operator: "visible" as const,
  }));
  editor.store.saveSnapshot(uuid, {
    schemaVersion: 1,
    kind: "case",
    uuid,
    id: "KEY-004",
    name: "Cancels mid-run",
    reqId: "REQ-4",
    revisionId: crypto.randomUUID(),
    sections: [
      {
        id: "main",
        name: "Main",
        steps: [
          { id: "open", kind: "action", action: "goto", value: "/login", enabled: true },
          ...checks,
        ],
      },
    ],
  });

  await openProject(page, editor);
  await runCase(page, "KEY-004");
  const rows = page.getByRole("table", { name: "Run results" }).locator("tbody tr");
  await expect.poll(() => rows.count(), { timeout: 30_000 }).toBeGreaterThan(2);
  await page.getByRole("button", { name: "Cancel run" }).click();

  await expectOutcome(page, "Cancelled");
  await expect(page.locator("#cancel-run")).toHaveCount(0);
  expect(await rows.filter({ hasText: "Passed" }).count()).toBeGreaterThan(1);
  const runs = editor.store.findRuns(editor.workspaceId);
  expect(runs).toHaveLength(1);
  const stored = editor.store.readRun(runs[0]!.runId)!;
  expect(stored.outcome).toBe("cancelled");
  expect(stored.steps.find((step) => step.stepId === "open")?.status).toBe("passed");
  expect(stored.steps.filter((step) => step.status === "passed").length).toBeGreaterThan(1);
  expect(stored.steps.some((step) => step.errorCategory === "cancelled")).toBe(true);
});

test("walks to every issue and repairs a broken evidence link by keyboard (ST-11.2, OPS-02)", async ({
  page,
}) => {
  editor = await startEditor();
  const uuid = editor.store.createCase(editor.workspaceId, "KEY-005", "Needs repair");
  editor.store.saveSnapshot(
    uuid,
    {
      schemaVersion: 1,
      kind: "case",
      uuid,
      id: "KEY-005",
      name: "Needs repair",
      revisionId: crypto.randomUUID(),
      sections: [
        {
          id: "main",
          name: "Main",
          steps: [
            { id: "open", kind: "action", action: "goto", value: "/login", enabled: true },
            {
              id: "heading",
              kind: "assert",
              enabled: true,
              target: { role: "heading", name: "Sign in" },
              property: "visibility",
              operator: "visible",
            },
            {
              id: "wording",
              kind: "assert",
              enabled: true,
              target: { role: "heading", name: "Sign in" },
              property: "text",
              operator: "equals",
            },
          ],
        },
      ],
    },
    { expectedActiveRevisionId: null },
  );

  await openProject(page, editor);
  await editCase(page, "KEY-005");

  await expect(page.locator("#issue-count")).toContainText("1 thing to fix before saving");
  await stepRows(page).nth(1).click();
  await page.locator("#step-target").fill("");
  await expect(page.locator("#issue-count")).toContainText("2 things to fix before saving");

  const next = page.locator("#next-issue");
  await expect(next).toHaveText("Go to first issue");
  await next.focus();
  await page.keyboard.press("Enter");

  // The first problem is the check with nothing to act on, focused in place.
  const target = page.locator("#step-target");
  await expect(target).toHaveAttribute("aria-invalid", "true");
  await expect(target).toBeFocused();
  await page.keyboard.type("Sign in");
  await expect(target).toHaveAttribute("aria-invalid", "false");

  await next.focus();
  await expect(next).toHaveText("Next issue");
  await page.keyboard.press("Enter");

  // The second is the check with nothing to compare against, reachable directly.
  const expected = page.locator("#step-expected");
  await expect(expected).toHaveAttribute("aria-invalid", "true");
  await expect(expected).toBeFocused();
  await page.keyboard.type("Sign in");
  await expect(expected).toHaveAttribute("aria-invalid", "false");

  // Nothing left to fix, and Save goes through from where the repair happened.
  await expect(page.locator("#issue-bar")).toHaveCount(0);
  const save = page.getByRole("button", { name: "Save", exact: true });
  await save.focus();
  await page.keyboard.press("Enter");
  await expect(page.locator("#unsaved-state")).toHaveCount(0);
  expect(editor.store.readActive(uuid)!.sections[0]!.steps.find((step) => step.id === "wording")?.expected)
    .toBe("Sign in");
});
