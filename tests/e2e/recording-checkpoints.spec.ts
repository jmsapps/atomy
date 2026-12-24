import { expect, test, type Page } from "@playwright/test";
import { WorkspaceStore } from "@atomy/backend";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { reviewStep, saveStep, startEditor, type RunningEditor } from "../support/editor.js";
import { PRACTICE_ACCOUNT, VITE_URL } from "../support/practice.js";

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

async function record(): Promise<Page> {
  editor = await startEditor({ store });
  await editor.controller.openTarget(`${VITE_URL}/login`);
  await editor.panel.press("Record");
  return editor.controller.page!;
}

async function reopenEditor(): Promise<void> {
  await editor.stop();
  store.close();
  store = new WorkspaceStore(file);
  editor = await startEditor({ store });
}

function stored(): readonly { sessionId: string; payload: string }[] {
  return store.listRecordings(editor.workspaceId);
}

test.describe("checkpointing at each confirmed boundary (ST-8.2, REC-05)", () => {
  test("writes only what is confirmed, and never a pending value", async ({ page }) => {
    const target = await record();

    const email = target.getByLabel("Email", { exact: true });
    await email.click();
    await email.fill(PRACTICE_ACCOUNT.email);

    // Nothing is stored before the first boundary is confirmed.
    expect(stored()).toEqual([]);

    await saveStep(editor, { instruction: "Enter the administrator email." });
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

  test("keeps a discarded value out of storage entirely", async () => {
    const target = await record();
    await target.getByRole("button", { name: "Show recovery options" }).click();
    const email = target.getByLabel("Recovery email", { exact: true });
    await email.click();
    await email.fill("discarded@example.test");
    await editor.panel.click("Expand recorder", "strip");
    await editor.panel.click("Discard Fill the Recovery email field.");
    await editor.panel.click("Save Step");
    await reviewStep(editor, { instruction: "Show the recovery options." });
    await expect.poll(() => stored().length).toBe(1);

    expect(stored()[0]!.payload).not.toContain("discarded@example.test");
    expect(stored()[0]!.payload).not.toContain("unresolved");
  });

  test("checkpoints a staged block definition with its step", async ({ page }) => {
    const target = await record();
    const email = target.getByLabel("Email", { exact: true });
    await email.click();
    await email.fill(PRACTICE_ACCOUNT.email);

    await saveStep(editor, { instruction: "Enter the administrator email.", block: { name: "Login" } });

    await expect.poll(() => stored().length).toBe(1);
    const payload = JSON.parse(stored()[0]!.payload) as {
      boundaries: readonly { block?: { name: string } }[];
    };
    expect(payload.boundaries[0]?.block?.name).toBe("Login");

    await editor.recorder.cancel(target);
  });
});

test.describe("recovering after losing the editor (ST-23.4, REC-05)", () => {
  async function recordOneStep(): Promise<Page> {
    const target = await record();
    const email = target.getByLabel("Email", { exact: true });
    await email.click();
    await email.fill(PRACTICE_ACCOUNT.email);
    await saveStep(editor, { instruction: "Enter the administrator email." });
    await expect.poll(() => stored().length).toBe(1);
    return target;
  }

  test("returns a restarted recording to the browser review and saves it there", async ({ page }) => {
    await recordOneStep();
    await reopenEditor();
    await page.goto(editor.url);
    const recovery = page.getByRole("region", { name: "Recovered recordings" });
    await expect(recovery).toContainText("1 confirmed step");
    await recovery.getByRole("button", { name: "Recover draft" }).click();

    const { panel } = editor;
    await panel.waitForTitle("Review and save");
    await panel.waitForText("1 · Enter the administrator email.");
    expect((await panel.read()).buttons.map((button) => button.name)).not.toContain("Resume");
    expect(editor.recorder.boundaries).toHaveLength(1);

    await panel.fill("Case name", "Recovered sign-in");
    await panel.click("Save");
    await panel.waitForTitle("Ready to record").catch(() => undefined);
    await expect.poll(() => store.listCases(editor.workspaceId, {}).map((row) => row.name)).toEqual([
      "Recovered sign-in",
    ]);
    expect(stored()).toEqual([]);
  });

  test("offers the same recording from the browser panel", async () => {
    await recordOneStep();
    await reopenEditor();
    await editor.controller.openTarget(`${VITE_URL}/login`);
    const { panel } = editor;
    await panel.press("Expand recorder");
    await panel.waitForText("Unsaved recordings");
    await panel.click("Recover");
    await panel.waitForTitle("Review and save");
    await panel.waitForText("1 · Enter the administrator email.");
  });

  test("closing the browser keeps every saved step recoverable", async () => {
    const target = await recordOneStep();
    await target.close();
    await expect.poll(() => editor.recorder.mode).toBe("idle");
    expect(stored()).toHaveLength(1);

    await editor.controller.openTarget(`${VITE_URL}/login`);
    await editor.panel.press("Expand recorder");
    await editor.panel.click("Recover");
    await editor.panel.waitForText("1 · Enter the administrator email.");
  });

  test("recovers nothing that was never confirmed", async ({ page }) => {
    const target = await record();
    const email = target.getByLabel("Email", { exact: true });
    await email.click();
    await email.fill(PRACTICE_ACCOUNT.email);
    await reopenEditor();
    await page.goto(editor.url);

    await expect(page.getByRole("region", { name: "Recovered recordings" })).toHaveCount(0);
    expect(store.listRecordings(editor.workspaceId)).toEqual([]);
    expect(target.isClosed()).toBe(true);
  });

  test("discard clears the temporary state", async ({ page }) => {
    await recordOneStep();
    await reopenEditor();
    await page.goto(editor.url);
    const recovery = page.getByRole("region", { name: "Recovered recordings" });
    await recovery.getByRole("button", { name: "Discard" }).click();
    await expect(recovery).toHaveCount(0);
    expect(store.listRecordings(editor.workspaceId)).toEqual([]);
  });

  test("a recovery copy that cannot be written is reported, and the recording survives", async () => {
    const target = await record();
    const email = target.getByLabel("Email", { exact: true });
    await email.click();
    await email.fill(PRACTICE_ACCOUNT.email);

    const failing = editor.store as unknown as { checkpointRecording: () => void };
    const original = failing.checkpointRecording;
    failing.checkpointRecording = () => {
      throw new Error("the workspace file is read-only");
    };
    await saveStep(editor, { instruction: "Enter the administrator email." });
    await editor.panel.waitForText("the workspace file is read-only", "strip");
    expect(editor.recorder.boundaries).toHaveLength(1);
    expect(editor.recorder.mode).toBe("recording");
    failing.checkpointRecording = original;
  });
});

test.describe("losing the manager mid-recording (ST-8.2, REC-05)", () => {
  test("pauses capture and waits for an explicit resume", async ({ page, context }) => {
    const target = await record();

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
