import { expect, test, type Page } from "@playwright/test";
import { WorkspaceStore } from "@atomy/backend";
import { followsLatest } from "@atomy/core";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startEditor, type RunningEditor } from "../support/editor.js";
import { PRACTICE_ACCOUNT, VITE_URL } from "../support/practice.js";
import "../support/chrome-types.js";

let editor: RunningEditor;
let root: string;
let file: string;
let store: WorkspaceStore;

test.beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "atomy-publish-"));
  file = join(root, "workspace.sqlite");
  store = new WorkspaceStore(file);
});

test.afterEach(async () => {
  await editor?.stop();
  store.close();
  rmSync(root, { recursive: true, force: true });
});

async function record(page: Page): Promise<Page> {
  editor = await startEditor({ store });
  await page.goto(editor.url);
  await page.getByLabel("Target URL").fill(`${VITE_URL}/login`);
  await page.getByRole("button", { name: "Open browser" }).click();
  await expect(page.getByText("Target open", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Record", exact: true }).click();
  await expect.poll(() => editor.recorder.mode).toBe("recording");
  return editor.controller.page!;
}

async function type(target: Page, label: string, value: string): Promise<void> {
  const control = target.getByLabel(label, { exact: true });
  await control.click();
  await control.fill(value);
}

async function saveStep(
  page: Page,
  instruction: string,
  block?: { name: string },
): Promise<void> {
  await page.locator("#save-step").click();
  await expect(page.getByRole("dialog", { name: "Save Step" })).toBeVisible();
  await page.locator("#step-instruction").fill(instruction);
  if (block !== undefined) {
    await page.locator("#save-as-block").check();
    await page.locator("#block-name").fill(block.name);
  }
  await page.locator("#confirm-save-step").click();
}

/** Two reviewed steps: a sign-in staged as a block, then opening Customers. */
async function twoSteps(page: Page, target: Page): Promise<void> {
  await type(target, "Email", PRACTICE_ACCOUNT.email);
  await type(target, "Password", PRACTICE_ACCOUNT.password);
  await target.getByRole("button", { name: "Sign in" }).click();
  await target.getByRole("heading", { name: "Dashboard" }).waitFor();
  await saveStep(page, "Sign in with an administrator account.", { name: "Login" });

  await target.getByRole("button", { name: "Customers", exact: true }).click();
  await target.getByRole("button", { name: "View Ada Fairweather" }).waitFor();
  await saveStep(page, "Open the customer list.");
}

test.describe("stopping with unfinished operations (ST-8.3, REC-03)", () => {
  test("offers all three choices and never creates a final step silently", async ({ page }) => {
    const target = await record(page);
    await type(target, "Email", PRACTICE_ACCOUNT.email);
    await saveStep(page, "Enter the administrator email.");

    await type(target, "Password", PRACTICE_ACCOUNT.password);
    await expect.poll(() => editor.recorder.pendingOperations).toBeGreaterThan(0);

    // Stop asks rather than inventing a step.
    await page.getByRole("button", { name: "Finish", exact: true }).click();
    const choices = page.getByRole("dialog", { name: "Unfinished operations" });
    await expect(choices).toBeVisible();
    expect(editor.recorder.mode).toBe("recording");
    expect(editor.recorder.boundaries).toHaveLength(1);

    // Continue recording leaves everything exactly as it was.
    await page.locator("#stop-continue").click();
    await expect(choices).toHaveCount(0);
    expect(editor.recorder.mode).toBe("recording");
    expect(editor.recorder.pendingOperations).toBeGreaterThan(0);

    // Discard drops only the leftover operations and keeps the confirmed step.
    await page.getByRole("button", { name: "Finish", exact: true }).click();
    await page.locator("#stop-discard-pending").click();
    await expect.poll(() => editor.recorder.mode).toBe("stopped");
    expect(editor.recorder.boundaries).toHaveLength(1);
    expect(editor.recorder.pendingOperations).toBe(0);

    // Save Step opens the same dialog and then proceeds to review.
    await page.getByRole("button", { name: "Record", exact: true }).click();
    await expect.poll(() => editor.recorder.mode).toBe("recording");
    await type(target, "Password", PRACTICE_ACCOUNT.password);
    await expect.poll(() => editor.recorder.pendingOperations).toBeGreaterThan(0);

    await page.getByRole("button", { name: "Finish", exact: true }).click();
    await page.locator("#stop-save-step").click();
    await expect(page.getByRole("dialog", { name: "Save Step" })).toBeVisible();
    await page.locator("#step-instruction").fill("Enter the administrator password.");
    await page.locator("#confirm-save-step").click();

    await expect.poll(() => editor.recorder.mode).toBe("stopped");
    expect(editor.recorder.boundaries).toHaveLength(1);
    expect(editor.recorder.pendingOperations).toBe(0);
  });
});

test.describe("reviewing and publishing (ST-8.3, REC-03, MVP-02)", () => {
  async function reachReview(page: Page): Promise<void> {
    const target = await record(page);
    await twoSteps(page, target);
    await page.getByRole("button", { name: "Finish", exact: true }).click();
    await page.getByRole("button", { name: "Insert recorded steps" }).click();
  }

  test("shows exactly two pending instructions, then saves one case and one block", async ({
    page,
  }) => {
    await reachReview(page);

    const review = page.getByRole("region", { name: "Review and save" });
    await expect(review).toBeVisible();
    const rows = review.getByRole("table", { name: "Steps to publish" }).getByRole("row");
    await expect(rows).toHaveCount(3);
    await expect(rows.nth(1)).toContainText("Sign in with an administrator account.");
    await expect(rows.nth(2)).toContainText("Open the customer list.");
    await expect(page.locator("#publish-count")).toContainText("1 case and 1 new block");

    await page.locator("#publish-title").fill("Sign in and open customers");
    await page.locator("#publish-tcid").fill("M3-001");
    await page.locator("#publish-new-group").fill("Sign in");
    await page.locator("#publish-recording").click();

    await expect.poll(() => store.listCases(editor.workspaceId, {}).length).toBe(1);
    const saved = store.listCases(editor.workspaceId, {})[0]!;
    expect(saved.tcid).toBe("M3-001");
    expect(saved.name).toBe("Sign in and open customers");

    // One case, one block, one group — all of them, or none.
    const blocks = store.listCases(editor.workspaceId, { kind: "block" });
    expect(blocks.map((row) => row.name)).toEqual(["Login"]);
    expect(store.listGroups(editor.workspaceId).map((group) => group.name)).toEqual(["Sign in"]);
    expect(store.project(editor.workspaceId).groupOf(saved.uuid)).not.toBeNull();

    // The published case points at the published block, and follows it.
    const definition = store.readActive(saved.uuid)!;
    const reference = definition.sections
      .flatMap((section) => section.steps)
      .find((step) => step.kind === "block");
    expect(reference?.blockRef?.uuid).toBe(blocks[0]!.uuid);
    expect(reference?.blockRef?.revisionId).not.toBe("staged");
    expect(followsLatest(reference!.blockRef!)).toBe(true);

    // REC-05: temporary state is cleared once it is published.
    expect(store.listRecordings(editor.workspaceId)).toEqual([]);
  });

  test("a failed save publishes nothing and keeps the draft for retry", async ({ page }) => {
    await reachReview(page);

    // A case already owns this ID, so publication cannot succeed.
    store.createCase(editor.workspaceId, "M3-001", "Taken");
    await page.locator("#publish-tcid").fill("M3-001");
    await page.locator("#publish-recording").click();

    await expect(page.locator("#publish-error")).toContainText("M3-001");
    // Nothing partial: no new case, no block, no group.
    expect(store.listCases(editor.workspaceId, {}).map((row) => row.name)).toEqual(["Taken"]);
    expect(store.listCases(editor.workspaceId, { kind: "block" })).toEqual([]);
    expect(store.listGroups(editor.workspaceId)).toEqual([]);

    // The review is still there, so a corrected ID publishes once.
    await page.locator("#publish-tcid").fill("M3-002");
    await page.locator("#publish-recording").click();
    await expect.poll(() => store.listCases(editor.workspaceId, {}).length).toBe(2);
    expect(store.listCases(editor.workspaceId, { kind: "block" })).toHaveLength(1);
  });

  test("discarding the recording removes its staged blocks with it", async ({ page }) => {
    await reachReview(page);

    await page.getByRole("region", { name: "Review and save" }).locator("#discard-recording").click();

    await expect(page.getByRole("region", { name: "Review and save" })).toHaveCount(0);
    expect(store.listCases(editor.workspaceId, {})).toEqual([]);
    expect(store.listCases(editor.workspaceId, { kind: "block" })).toEqual([]);
  });

  test("a standalone block recording publishes its steps and no case", async ({ page }) => {
    const target = await record(page);
    await page.getByRole("button", { name: "Cancel recording" }).click();
    await expect.poll(() => editor.recorder.mode).toBe("idle");
    await page.getByLabel("Recording kind").selectOption("block");
    await page.getByRole("button", { name: "Record", exact: true }).click();
    await expect.poll(() => editor.recorder.mode).toBe("recording");

    await type(target, "Email", PRACTICE_ACCOUNT.email);
    await saveStep(page, "Enter the administrator email.");
    await type(target, "Password", PRACTICE_ACCOUNT.password);
    await saveStep(page, "Enter the administrator password.");

    await page.getByRole("button", { name: "Finish", exact: true }).click();
    await page.getByRole("button", { name: "Insert recorded steps" }).click();

    const review = page.getByRole("region", { name: "Review and save" });
    await expect(review).toBeVisible();
    await expect(page.locator("#publish-count")).toContainText("1 block");
    await expect(
      review.getByRole("table", { name: "Steps to publish" }).getByRole("row"),
    ).toHaveCount(3);

    await page.locator("#publish-title").fill("Sign in");
    await page.locator("#publish-tcid").fill("login");
    await page.locator("#publish-recording").click();

    // REC-03: its steps are published together, and no case is created.
    await expect.poll(() => store.listCases(editor.workspaceId, { kind: "block" }).length).toBe(1);
    const block = store.listCases(editor.workspaceId, { kind: "block" })[0]!;
    expect(block.name).toBe("Sign in");
    expect(store.listCases(editor.workspaceId, {})).toEqual([]);
    expect(store.readActiveBlock(block.uuid)?.steps).toHaveLength(2);
    expect(store.listRecordings(editor.workspaceId)).toEqual([]);
  });
});
