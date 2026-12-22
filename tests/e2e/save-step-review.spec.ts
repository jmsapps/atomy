import { expect, test, type Page } from "@playwright/test";
import { startEditor, type RunningEditor } from "../support/editor.js";
import { PRACTICE_ACCOUNT, VITE_URL, signIn } from "../support/practice.js";
import "../support/chrome-types.js";

let editor: RunningEditor;

test.afterEach(async () => {
  await editor?.stop();
});

async function recordOnLogin(page: Page): Promise<Page> {
  editor = await startEditor();
  await page.goto(editor.url);
  await page.getByLabel("Target URL").fill(`${VITE_URL}/login`);
  await page.getByRole("button", { name: "Open browser" }).click();
  await expect(page.getByText("Target open", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Record", exact: true }).click();
  await expect.poll(() => editor.recorder.mode).toBe("recording");
  return editor.controller.page!;
}

/** REC-02: a completed edit, typed the way an analyst types it. */
async function type(target: Page, label: string, value: string): Promise<void> {
  const control = target.getByLabel(label, { exact: true });
  await control.click();
  await control.fill(value);
}

async function openSaveStep(page: Page): Promise<void> {
  await page.locator("#save-step").click();
  await expect(page.getByRole("dialog", { name: "Save Step" })).toBeVisible();
}

function confirmButton(page: Page) {
  return page.getByRole("dialog", { name: "Save Step" }).locator("#confirm-save-step");
}

test.describe("reviewing a step before it is saved (ST-7.1, REC-03)", () => {
  test("shows the operations, pauses capture, and keeps everything on Cancel", async ({ page }) => {
    const target = await recordOnLogin(page);

    await type(target, "Email", PRACTICE_ACCOUNT.email);
    await target.getByRole("button", { name: "Sign in" }).click();
    await expect.poll(() => editor.recorder.pendingOperations).toBeGreaterThan(1);

    await openSaveStep(page);

    // REC-03: capture pauses while the step is under review.
    expect(editor.recorder.mode).toBe("paused");
    await expect(page.locator("#save-step-summary")).toContainText("action");
    await page.getByRole("button", { name: "Show operations" }).click();
    const operations = page.locator("#save-step-operations li");
    await expect(operations.first()).toContainText("Email");
    const shown = await operations.count();
    expect(shown).toBeGreaterThan(1);

    // A step needs a readable instruction before it can be confirmed.
    await expect(confirmButton(page)).toBeDisabled();

    await page.locator("#cancel-save-step").click();
    await expect(page.getByRole("dialog", { name: "Save Step" })).toHaveCount(0);

    // REC-03: Cancel retains every operation and carries on recording.
    expect(editor.recorder.mode).toBe("recording");
    expect(editor.recorder.boundaries).toEqual([]);

    // Reopening shows exactly the same operations.
    await openSaveStep(page);
    await page.getByRole("button", { name: "Show operations" }).click();
    await expect(page.locator("#save-step-operations li")).toHaveCount(shown);

    await page.locator("#step-instruction").fill("Sign in with an administrator account.");
    await page.locator("#step-expected").fill("The heading reads “Dashboard”.");
    await confirmButton(page).click();

    await expect.poll(() => editor.recorder.boundaries.length).toBe(1);
    expect(editor.recorder.boundaries[0]).toMatchObject({
      text: "Sign in with an administrator account.",
      expectedResult: "The heading reads “Dashboard”.",
    });
    // Recording continues on the same page, with nothing left pending.
    expect(editor.recorder.mode).toBe("recording");
    expect(editor.recorder.pendingOperations).toBe(0);
    expect(target.url()).toContain(VITE_URL);

    await editor.recorder.cancel(target);
  });

  test("keeps a confirmed value and strips an unconfirmed one", async ({ page }) => {
    const target = await recordOnLogin(page);

    await type(target, "Email", "confirmed@example.test");
    await target.getByRole("button", { name: "Show recovery options" }).click();
    await type(target, "Recovery email", "unconfirmed@example.test");
    await target.getByRole("button", { name: "Sign in" }).click();

    await openSaveStep(page);

    const data = page.getByRole("table", { name: "Test data in this step" });
    // One row per control, however many events each edit produced.
    await expect(data.getByRole("row")).toHaveCount(3);
    await data.getByLabel("Save Email as test data").check();

    await page.locator("#step-instruction").fill("Enter the account details.");
    await confirmButton(page).click();
    await expect.poll(() => editor.recorder.boundaries.length).toBe(1);

    // REC-02: a confirmed value is the case's test data; an unconfirmed one stays
    // in the draft for review, marked unresolved, and never reaches storage.
    const steps = editor.recorder.steps();
    const confirmed = steps.find((entry) => entry.step.value === "confirmed@example.test");
    const pending = steps.find((entry) => entry.step.value === "unconfirmed@example.test");
    expect(confirmed?.step.unresolved).not.toBe(true);
    expect(pending?.step.unresolved).toBe(true);

    const checkpoint = JSON.stringify(editor.recorder.confirmedCheckpoint());
    expect(checkpoint).toContain("confirmed@example.test");
    expect(checkpoint).not.toContain("unconfirmed@example.test");

    await editor.recorder.cancel(target);
  });

  test("flushes an edit that was still open when the step was saved", async ({ page }) => {
    const target = await recordOnLogin(page);

    // The analyst types and goes straight to Save Step without leaving the field.
    const email = target.getByLabel("Email", { exact: true });
    await email.click();
    await email.fill("still-focused@example.test");

    await openSaveStep(page);

    const data = page.getByRole("table", { name: "Test data in this step" });
    await expect(data.getByLabel("Save Email as test data")).toBeVisible();
    await data.getByLabel("Save Email as test data").check();
    await page.locator("#step-instruction").fill("Enter the email address.");
    await confirmButton(page).click();

    await expect.poll(() => editor.recorder.boundaries.length).toBe(1);
    const fills = editor.recorder
      .steps()
      .filter((entry) => entry.step.action === "fill" && entry.step.value !== "");
    expect(fills).toHaveLength(1);
    expect(fills[0]?.step.value).toBe("still-focused@example.test");

    await editor.recorder.cancel(target);
  });

  test("offers a caption for each checkpoint and keeps the one confirmed", async ({ page }) => {
    const target = await recordOnLogin(page);

    await target.getByRole("button", { name: "Sign in" }).click();
    await editor.recorder.captureCheckpoint(target, { caption: "the current view" });

    await openSaveStep(page);

    const caption = page.locator("[id^=caption-]");
    await expect(caption).toHaveValue("the current view");
    await caption.fill("The sign-in form before submitting");
    await page.locator("#step-instruction").fill("Submit the sign-in form.");
    await confirmButton(page).click();

    await expect.poll(() => editor.recorder.boundaries.length).toBe(1);
    const captions = editor.recorder
      .steps()
      .filter((entry) => entry.step.kind === "screenshot")
      .map((entry) => entry.step.caption);
    expect(captions).toContain("The sign-in form before submitting");

    await editor.recorder.cancel(target);
  });

  test("a second step contains only what happened after the first", async ({ page }) => {
    const target = await recordOnLogin(page);

    await type(target, "Email", PRACTICE_ACCOUNT.email);
    await openSaveStep(page);
    await page.locator("#step-instruction").fill("Enter the email address.");
    await confirmButton(page).click();
    await expect.poll(() => editor.recorder.boundaries.length).toBe(1);

    await type(target, "Password", PRACTICE_ACCOUNT.password);
    await openSaveStep(page);
    await page.getByRole("button", { name: "Show operations" }).click();

    const operations = page.locator("#save-step-operations li");
    await expect(operations).toHaveCount(1);
    await expect(operations.first()).toContainText("Password");
    await expect(page.locator("#save-step-summary")).not.toContainText("check");
    await expect(page.getByRole("heading", { name: "Save Step 2" })).toBeVisible();

    await page.locator("#cancel-save-step").click();
    await editor.recorder.cancel(target);
  });

  test("the strip's own Save Step opens the same review", async ({ page }) => {
    const target = await recordOnLogin(page);
    await type(target, "Email", PRACTICE_ACCOUNT.email);

    await target.evaluate(() => {
      const host = document.querySelector("[data-atomy-ui]");
      return host !== null;
    });
    await editor.recorder.requestSaveStep(target);

    await expect(page.getByRole("dialog", { name: "Save Step" })).toBeVisible();
    expect(editor.recorder.mode).toBe("paused");

    await page.locator("#cancel-save-step").click();
    await expect.poll(() => editor.recorder.mode).toBe("recording");

    await editor.recorder.cancel(target);
  });
});

test.describe("prose and executable checks stay separate (ST-7.1, REC-02)", () => {
  test("editing the wording never changes what a check does", async ({ page }) => {
    const target = await recordOnLogin(page);
    await signIn(target, VITE_URL);

    await editor.recorder.handleRawEvent({
      sessionId: editor.recorder.sessionId,
      documentId: "doc",
      frameUrl: target.url(),
      sequence: 500,
      type: "check",
      target: { tag: "h1", role: "heading", name: "Dashboard", matchCount: 1 },
      property: "text",
      operator: "equals",
      expected: "Dashboard",
    });
    await expect.poll(() => editor.recorder.pendingOperations).toBeGreaterThan(0);

    await openSaveStep(page);
    await page.locator("#step-instruction").fill("Confirm the dashboard is reached.");
    await page.locator("#step-expected").fill("Something entirely different.");
    await confirmButton(page).click();
    await expect.poll(() => editor.recorder.boundaries.length).toBe(1);

    const check = editor.recorder.steps().find((entry) => entry.step.kind === "assert");
    expect(check?.step).toMatchObject({ operator: "equals", expected: "Dashboard" });

    await editor.recorder.cancel(target);
  });
});
