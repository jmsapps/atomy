import { expect, test } from "@playwright/test";
import { startEditor } from "../support/editor.js";
import { PRACTICE_ACCOUNT, VITE_URL } from "../support/practice.js";

type Editor = Awaited<ReturnType<typeof startEditor>>;

let editor: Editor | undefined;

test.afterEach(async () => {
  await editor?.stop();
  editor = undefined;
});

test("authors, reorders and saves a case with the keyboard alone (OPS-02)", async ({ page }) => {
  editor = await startEditor();
  const uuid = editor.store.createCase(editor.workspaceId, "KEY-001", "Keyboard only");
  await page.goto(editor.url);
  await page.getByRole("button", { name: "Library", exact: true }).click();
  await page.getByRole("button", { name: "Open KEY-001" }).click();

  const url = page.getByLabel("Target URL");
  await url.focus();
  await page.keyboard.type(`${VITE_URL}/login`);
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Open browser" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByText("Target open", { exact: true })).toBeVisible();

  // Two steps, both added and filled in without the mouse.
  for (const value of ["Email", "Password"]) {
    const add = page.getByRole("button", { name: "Add action" });
    await add.focus();
    await page.keyboard.press("Enter");
    const target = page.getByLabel("Target element");
    await target.focus();
    await page.keyboard.type(value);
  }
  const rows = page.locator("[data-step-id]");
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
  await expect(page.locator("[data-step-id]").nth(1)).toBeFocused();

  const save = page.getByRole("button", { name: "Save", exact: true });
  await save.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByText("Unsaved changes")).toBeHidden();
  expect(editor.store.readActive(uuid)?.sections[0]?.steps.map((step) => step.target?.name))
    .toEqual(["Password", "Email"]);
});

test("a save that cannot succeed says why and focuses the field to fix (OPS-02)", async ({ page }) => {
  editor = await startEditor();
  editor.store.createCase(editor.workspaceId, "KEY-002", "Needs a target");
  await page.goto(editor.url);
  await page.getByRole("button", { name: "Library", exact: true }).click();
  await page.getByRole("button", { name: "Open KEY-002" }).click();

  await page.getByRole("button", { name: "Add action" }).click();
  await page.getByLabel("Target element").fill("");

  const save = page.getByRole("button", { name: "Save", exact: true });
  await save.focus();
  await page.keyboard.press("Enter");

  const field = page.getByLabel("Target element");
  await expect(field).toHaveAttribute("aria-invalid", "true");
  await expect(field).toBeFocused();
  await expect(page.getByRole("alert").first()).toBeVisible();
  await expect(page.getByText("Unsaved changes")).toBeVisible();

  // The error names the field, so it can be read as well as focused.
  await page.keyboard.type("Email");
  await expect(field).toHaveAttribute("aria-invalid", "false");
});

test("cancelling a recording keeps the draft that was being edited (OPS-02)", async ({ page }) => {
  editor = await startEditor({ prefillUrl: `${VITE_URL}/login` });
  editor.store.createCase(editor.workspaceId, "KEY-003", "Keeps its draft");
  editor.recorder.setCredentials({ username: PRACTICE_ACCOUNT.email, password: PRACTICE_ACCOUNT.password });
  await page.goto(editor.url);
  await page.getByRole("button", { name: "Library", exact: true }).click();
  await page.getByRole("button", { name: "Open KEY-003" }).click();
  await page.getByRole("button", { name: "Open browser" }).click();
  await expect(page.getByText("Target open", { exact: true })).toBeVisible();

  await page.getByLabel("Case title").fill("Work in progress");
  await page.getByRole("button", { name: "Add action" }).click();
  await page.getByLabel("Target element").fill("Email");

  await page.getByRole("button", { name: "Record", exact: true }).click();
  await expect(page.getByText("Recording", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Cancel recording" }).click();

  await expect(page.getByText("Not recording")).toBeVisible();
  await expect(page.getByLabel("Case title")).toHaveValue("Work in progress");
  await expect(page.locator("[data-step-id]")).toHaveCount(1);
  await expect(page.locator("[data-step-id]").first()).toContainText("Email");
});

test("cancelling a run keeps the results that already completed (OPS-02)", async ({ page }) => {
  editor = await startEditor({ prefillUrl: `${VITE_URL}/login` });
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

  await page.goto(editor.url);
  await page.getByRole("button", { name: "Library", exact: true }).click();
  await page.getByRole("button", { name: "Open KEY-004" }).click();
  await page.getByRole("button", { name: "Open browser" }).click();
  await expect(page.getByText("Target open", { exact: true })).toBeVisible();

  await page.getByRole("button", { name: "Run", exact: true }).click();
  const rows = page.getByRole("table", { name: "Run results" }).locator("tbody tr");
  await expect.poll(() => rows.count(), { timeout: 30_000 }).toBeGreaterThan(2);
  await page.getByRole("button", { name: "Cancel run" }).click();

  // The run stops where it was, and what it had already proved is kept.
  await expect(page.locator("#cancel-run")).toBeDisabled({ timeout: 60_000 });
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
              id: "shot",
              kind: "screenshot",
              enabled: true,
              caption: "the sign-in page",
              // EDIT-02: the check this evidence followed was replaced away.
              after: "gone",
            },
          ],
        },
      ],
    },
    { expectedActiveRevisionId: null },
  );

  await page.goto(editor.url);
  await page.getByRole("button", { name: "Library", exact: true }).click();
  await page.getByRole("button", { name: "Open KEY-005" }).click();

  // The broken link is counted where the analyst is working, before any save attempt.
  await expect(page.locator("#issue-count")).toHaveText("1 issue to fix");

  // A second problem: the check loses the element it acts on.
  const rows = page.getByRole("listbox", { name: "Case steps" }).getByRole("option");
  await rows.nth(1).click();
  await page.locator("#step-target").fill("");
  await expect(page.locator("#issue-count")).toHaveText("2 issues to fix");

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

  // The second is the broken evidence link, reachable directly and repairable here.
  const link = page.locator("#step-after");
  await expect(link).toHaveAttribute("aria-invalid", "true");
  await expect(link).toBeFocused();
  await expect(page.locator("#step-after-error")).toContainText("Link it to a check");
  await link.selectOption("heading");
  await expect(link).toHaveAttribute("aria-invalid", "false");

  // Nothing left to fix, and Save goes through from where the repair happened.
  await expect(page.locator("#issue-bar")).toHaveCount(0);
  const save = page.getByRole("button", { name: "Save", exact: true });
  await save.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByText("Unsaved changes")).toBeHidden();
  expect(editor.store.readActive(uuid)!.sections[0]!.steps.find((step) => step.id === "shot")?.after)
    .toBe("heading");
});
