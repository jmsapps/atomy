import { expect, test, type Page } from "@playwright/test";

import { startEditor, type RunningEditor } from "../support/editor.js";
import { PRACTICE_ACCOUNT, VITE_URL } from "../support/practice.js";
import "../support/chrome-types.js";

let editor: RunningEditor;

test.afterEach(async () => {
  await editor?.stop();
});

async function record(page: Page): Promise<Page> {
  editor = await startEditor();
  await page.goto(editor.url);
  await page.getByLabel("Target URL").fill(`${VITE_URL}/login`);
  await page.getByRole("button", { name: "Open browser" }).click();
  await expect(page.getByText("Target open", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Record", exact: true }).click();
  await expect.poll(() => editor.recorder.mode).toBe("recording");
  return editor.controller.page!;
}

/** The six operations of a sign-in, typed the way an analyst types them. */
async function signInOperations(target: Page): Promise<void> {
  const email = target.getByLabel("Email", { exact: true });
  await email.click();
  await email.fill(PRACTICE_ACCOUNT.email);
  const password = target.getByLabel("Password", { exact: true });
  await password.click();
  await password.fill(PRACTICE_ACCOUNT.password);
  await target.getByRole("button", { name: "Sign in" }).click();
  await target.getByRole("heading", { name: "Dashboard" }).waitFor();
}

async function saveStepAs(
  page: Page,
  instruction: string,
  block?: { name: string; start?: "recorded" | "current" },
): Promise<void> {
  await page.locator("#save-step").click();
  await expect(page.getByRole("dialog", { name: "Save Step" })).toBeVisible();
  await page.locator("#step-instruction").fill(instruction);
  if (block !== undefined) {
    await page.locator("#save-as-block").check();
    await page.locator("#block-name").fill(block.name);
    if (block.start !== undefined) await page.locator("#block-start").selectOption(block.start);
  }
  await page.locator("#confirm-save-step").click();
}

test.describe("staging a block while recording a case (ST-8.1, PROJ-05)", () => {
  test("saves the sign-in as one step, one reference and no published block", async ({ page }) => {
    const target = await record(page);
    await signInOperations(target);

    await saveStepAs(page, "Sign in with an administrator account.", { name: "Login" });
    await expect.poll(() => editor.recorder.boundaries.length).toBe(1);

    const boundary = editor.recorder.boundaries[0]!;
    expect(boundary.block).toMatchObject({ id: "login", name: "Login", start: "recorded" });

    // PROJ-05: staging publishes nothing. The project still holds no block.
    expect(editor.store.listCases(editor.workspaceId, { kind: "block" })).toEqual([]);

    await page.getByRole("button", { name: "Finish", exact: true }).click();
    await page.getByRole("button", { name: "Insert recorded steps" }).click();

    // One reference stands where the operations were, and nothing signs in twice.
    await expect
      .poll(async () => (await page.locator("[data-step-id]").count()) > 0)
      .toBe(true);
    const rows = page.locator("[data-step-id]");
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText("Block");
    // PROJ-02: the row reads as the step the analyst confirmed; the block it stands
    // for is named in its properties.
    await rows.first().click();
    await expect(page.locator("#block-reference")).toContainText("Login");
    // PROJ-05: a new reference follows the block's latest published revision.
    await expect
      .poll(() => editor.recorder.boundaries[0]?.block?.start)
      .toBe("recorded");
  });

  test("resolves a name collision in place", async ({ page }) => {
    const target = await record(page);
    editor.store.createBlock(editor.workspaceId, "login", "Login");

    await signInOperations(target);
    await saveStepAs(page, "Sign in with an administrator account.", { name: "Login" });

    await expect.poll(() => editor.recorder.boundaries.length).toBe(1);
    // PROJ-05: the collision is resolved where it happens, not refused.
    expect(editor.recorder.boundaries[0]?.block?.name).toBe("Login 2");
    expect(editor.recorder.boundaries[0]?.block?.id).toBe("login-2");
  });

  test("keeps only later operations in the next step", async ({ page }) => {
    const target = await record(page);
    await signInOperations(target);
    await saveStepAs(page, "Sign in with an administrator account.", { name: "Login" });

    await target.getByRole("button", { name: "Customers", exact: true }).click();
    await page.locator("#save-step").click();
    await expect(page.getByRole("dialog", { name: "Save Step" })).toBeVisible();
    await page.getByRole("button", { name: "Show operations" }).click();

    const operations = page.locator("#save-step-operations li");
    await expect(operations).toHaveCount(1);
    await expect(operations.first()).toContainText("Customers");
    // REC-03: recording resumed on the same page; no second sign-in happened.
    expect(target.url()).toContain("/customers");

    await page.locator("#cancel-save-step").click();
    await editor.recorder.cancel(target);
  });

});

test.describe("recording a standalone block (ST-8.1, REC-03)", () => {
  test("records two steps with no Save as Block offer and produces no case", async ({ page }) => {
    const target = await record(page);
    await page.getByRole("button", { name: "Cancel recording" }).click();
    await expect.poll(() => editor.recorder.mode).toBe("idle");

    await page.getByLabel("Recording kind").selectOption("block");
    await expect.poll(() => editor.recorder.kind).toBe("block");
    await page.getByRole("button", { name: "Record", exact: true }).click();
    await expect.poll(() => editor.recorder.mode).toBe("recording");

    const email = target.getByLabel("Email", { exact: true });
    await email.click();
    await email.fill(PRACTICE_ACCOUNT.email);
    await page.locator("#save-step").click();
    await expect(page.getByRole("dialog", { name: "Save Step" })).toBeVisible();
    // REC-03: a Block is already one definition, so it offers no recursive checkbox.
    await expect(page.locator("#save-as-block")).toHaveCount(0);
    await page.locator("#step-instruction").fill("Enter the administrator email.");
    await page.locator("#confirm-save-step").click();
    await expect.poll(() => editor.recorder.boundaries.length).toBe(1);

    const password = target.getByLabel("Password", { exact: true });
    await password.click();
    await password.fill(PRACTICE_ACCOUNT.password);
    await saveStepAs(page, "Enter the administrator password.");
    await expect.poll(() => editor.recorder.boundaries.length).toBe(2);

    expect(editor.recorder.boundaries.every((boundary) => boundary.block === undefined)).toBe(true);
    // Nothing is published while the recording is still open.
    expect(editor.store.listCases(editor.workspaceId, {})).toEqual([]);

    await editor.recorder.cancel(target);
  });
});
