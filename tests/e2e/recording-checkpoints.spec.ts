import { expect, test, type Page } from "@playwright/test";
import { WorkspaceStore } from "@atomy/backend";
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
  root = mkdtempSync(join(tmpdir(), "atomy-checkpoint-"));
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

async function saveStep(page: Page, instruction: string, confirmValue = false): Promise<void> {
  await page.locator("#save-step").click();
  await expect(page.getByRole("dialog", { name: "Save Step" })).toBeVisible();
  if (confirmValue) {
    const data = page.getByRole("table", { name: "Test data in this step" });
    const boxes = data.getByRole("checkbox");
    for (let index = 0; index < (await boxes.count()); index += 1) await boxes.nth(index).check();
  }
  await page.locator("#step-instruction").fill(instruction);
  await page.locator("#confirm-save-step").click();
}

function stored(): readonly { sessionId: string; payload: string }[] {
  return store.listRecordings(editor.workspaceId);
}

test.describe("checkpointing at each confirmed boundary (ST-8.2, REC-05)", () => {
  test("writes only what is confirmed, and never a pending value", async ({ page }) => {
    const target = await record(page);

    const email = target.getByLabel("Email", { exact: true });
    await email.click();
    await email.fill(PRACTICE_ACCOUNT.email);

    // Nothing is stored before the first boundary is confirmed.
    expect(stored()).toEqual([]);

    await saveStep(page, "Enter the administrator email.", true);
    await expect.poll(() => stored().length).toBe(1);

    const first = JSON.parse(stored()[0]!.payload) as {
      boundaries: readonly { text?: string }[];
      steps: readonly { step: { value?: string } }[];
    };
    expect(first.boundaries.map((boundary) => boundary.text)).toEqual([
      "Enter the administrator email.",
    ]);
    expect(first.steps.some((entry) => entry.step.value === PRACTICE_ACCOUNT.email)).toBe(true);

    // An operation captured after the boundary is not in the checkpoint yet.
    const password = target.getByLabel("Password", { exact: true });
    await password.click();
    await password.fill("not-yet-confirmed");
    await expect.poll(() => editor.recorder.pendingOperations).toBeGreaterThan(0);

    const unchanged = JSON.parse(stored()[0]!.payload) as { steps: readonly unknown[] };
    expect(unchanged.steps).toHaveLength(first.steps.length);
    expect(stored()[0]!.payload).not.toContain("not-yet-confirmed");

    await editor.recorder.cancel(target);
  });

  test("keeps an unconfirmed value out of storage entirely", async ({ page }) => {
    const target = await record(page);
    const email = target.getByLabel("Email", { exact: true });
    await email.click();
    await email.fill("left-unconfirmed@example.test");

    // The boundary is confirmed, but the value in it is not.
    await saveStep(page, "Enter an email address.");
    await expect.poll(() => stored().length).toBe(1);

    expect(stored()[0]!.payload).not.toContain("left-unconfirmed@example.test");
    expect(stored()[0]!.payload).toContain("unresolved");

    await editor.recorder.cancel(target);
  });

  test("checkpoints a staged block definition with its step", async ({ page }) => {
    const target = await record(page);
    const email = target.getByLabel("Email", { exact: true });
    await email.click();
    await email.fill(PRACTICE_ACCOUNT.email);

    await page.locator("#save-step").click();
    await page.locator("#step-instruction").fill("Enter the administrator email.");
    await page.locator("#save-as-block").check();
    await page.locator("#block-name").fill("Login");
    await page.locator("#confirm-save-step").click();

    await expect.poll(() => stored().length).toBe(1);
    const payload = JSON.parse(stored()[0]!.payload) as {
      boundaries: readonly { block?: { name: string } }[];
    };
    expect(payload.boundaries[0]?.block?.name).toBe("Login");

    await editor.recorder.cancel(target);
  });
});

test.describe("recovering after losing the editor (ST-8.2, REC-05)", () => {
  test("offers the checkpoint on restart and opens it for review only", async ({ page }) => {
    const target = await record(page);
    const email = target.getByLabel("Email", { exact: true });
    await email.click();
    await email.fill(PRACTICE_ACCOUNT.email);
    await saveStep(page, "Enter the administrator email.", true);
    await expect.poll(() => stored().length).toBe(1);

    // Interrupt after the acknowledgement: the editor goes away entirely.
    await editor.stop();
    store.close();
    store = new WorkspaceStore(file);
    editor = await startEditor({ store });
    await page.goto(editor.url);

    const recovery = page.getByRole("region", { name: "Recovered recordings" });
    await expect(recovery).toBeVisible();
    await expect(recovery).toContainText("1 confirmed step");

    await recovery.getByRole("button", { name: "Recover draft" }).click();

    // REC-05: recovery opens the review. Nothing ran and no target was opened.
    await expect(page.locator("[data-step-id]")).toHaveCount(1);
    // PROJ-02: one numbered step, reading as the instruction that was confirmed,
    // and the fill it recovered is the operation inside it.
    await expect(page.locator("[data-step-id]").first()).toContainText(
      "Enter the administrator email.",
    );
    await page.locator("[data-step-id]").first().click();
    await expect(page.locator("#step-operations")).toContainText("Email");
    expect(editor.controller.page).toBeNull();
    expect(editor.recorder.mode).toBe("idle");
  });

  test("recovers nothing that was never confirmed", async ({ page }) => {
    const target = await record(page);
    const email = target.getByLabel("Email", { exact: true });
    await email.click();
    await email.fill(PRACTICE_ACCOUNT.email);

    // Interrupted before any acknowledgement.
    await editor.stop();
    store.close();
    store = new WorkspaceStore(file);
    editor = await startEditor({ store });
    await page.goto(editor.url);

    await expect(page.getByRole("region", { name: "Recovered recordings" })).toHaveCount(0);
    expect(store.listRecordings(editor.workspaceId)).toEqual([]);
    expect(target.isClosed()).toBe(true);
  });

  test("discard clears the temporary state", async ({ page }) => {
    const target = await record(page);
    const email = target.getByLabel("Email", { exact: true });
    await email.click();
    await email.fill(PRACTICE_ACCOUNT.email);
    await saveStep(page, "Enter the administrator email.");
    await expect.poll(() => stored().length).toBe(1);
    await editor.recorder.cancel(target);

    await page.reload();
    const recovery = page.getByRole("region", { name: "Recovered recordings" });
    await expect(recovery).toBeVisible();
    await recovery.getByRole("button", { name: "Discard" }).click();

    await expect(page.getByRole("region", { name: "Recovered recordings" })).toHaveCount(0);
    expect(store.listRecordings(editor.workspaceId)).toEqual([]);
  });

  test("a checkpoint that cannot be written is reported, and the recording survives", async ({
    page,
  }) => {
    const target = await record(page);
    const email = target.getByLabel("Email", { exact: true });
    await email.click();
    await email.fill(PRACTICE_ACCOUNT.email);

    // The store refuses the write, the way a full or locked disk would.
    const failing = editor.store as unknown as { checkpointRecording: () => void };
    const original = failing.checkpointRecording;
    failing.checkpointRecording = () => {
      throw new Error("the workspace file is read-only");
    };

    await saveStep(page, "Enter the administrator email.");

    await expect(page.locator("#checkpoint-failed")).toContainText("read-only");
    // REC-05: the live recording is kept, so the analyst can retry.
    expect(editor.recorder.boundaries).toHaveLength(1);
    expect(editor.recorder.steps().length).toBeGreaterThan(0);

    failing.checkpointRecording = original;
    await editor.recorder.cancel(target);
  });
});

test.describe("losing the manager mid-recording (ST-8.2, REC-05)", () => {
  test("pauses capture and waits for an explicit resume", async ({ page, context }) => {
    const target = await record(page);

    const manager = await context.newPage();
    await manager.goto(editor.url);
    await manager.close();
    await page.close();

    // REC-05: with nobody attached, capture pauses rather than recording unseen.
    await expect.poll(() => editor.recorder.mode, { timeout: 10_000 }).toBe("paused");

    const before = editor.recorder.steps().length;
    const email = target.getByLabel("Email", { exact: true });
    await email.click();
    await email.fill(PRACTICE_ACCOUNT.email);
    await target.keyboard.press("Tab");

    // The gap is flagged; the typing is not recorded while paused.
    await expect.poll(() => editor.recorder.snapshot().gapFlagged).toBe(true);
    expect(editor.recorder.steps()).toHaveLength(before);
  });
});
