import { WorkspaceStore } from "@atomy/backend";
import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openChannel } from "../support/commands.js";
import { openAt, publishCase, saveStep, startEditor, type RunningEditor } from "../support/editor.js";
import { useEnvironment } from "../support/environments.js";
import {
  clickStep,
  editCase,
  insertStep,
  openBrowserAt,
  openProject,
  seedCase,
  selectEnvironment,
  startPreparedRecording,
  stepRows,
  visibleStep,
} from "../support/manager.js";
import { ALT_VITE_URL, PRACTICE_ACCOUNT, VITE_URL, signIn } from "../support/practice.js";

test.use({ trace: "off", screenshot: "off", video: "off" });

let editor: RunningEditor;
let root: string;
let store: WorkspaceStore;
let local: string;
let sit: string;

test.beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "atomy-lock-"));
  store = new WorkspaceStore(join(root, "workspace.sqlite"));
  editor = await startEditor({ store });
  sit = useEnvironment(store, editor.workspaceId, ALT_VITE_URL, { name: "SIT" });
  local = useEnvironment(store, editor.workspaceId, VITE_URL);
});

test.afterEach(async () => {
  await editor.stop();
  store.close();
  rmSync(root, { recursive: true, force: true });
});

const target = () => editor.controller.page!;

async function expectLocked(page?: Page): Promise<void> {
  const before = store.listEnvironments(editor.workspaceId);
  const address = target().url();
  const channel = await openChannel(editor);
  try {
    for (const body of [
      { type: "select-environment", environmentId: sit },
      { type: "update-environment", environmentId: local, name: "LOCAL", baseUrl: ALT_VITE_URL, sites: [] },
      { type: "save-site", site: "https://login.example.test", replaces: null, environmentIds: [local] },
      { type: "archive-environment", environmentId: local, archived: true },
      { type: "delete-environment", environmentId: local },
    ] as const) {
      const answer = await channel.send(body);
      expect(answer.ok, `${body.type} while ${editor.recorder.mode}`).toBe(false);
      expect(answer.error).toMatch(/^(Finish or cancel the recording|Wait for the browser to open) before /);
    }
  } finally {
    channel.close();
  }
  expect(store.selectedEnvironment(editor.workspaceId)?.id).toBe(local);
  expect(store.listEnvironments(editor.workspaceId)).toEqual(before);
  expect(new URL(target().url()).origin).toBe(new URL(address).origin);
  if (page !== undefined) {
    await expect(page.getByRole("button", { name: "Environment: LOCAL", exact: true })).toBeDisabled();
    await expect(page.getByText("Finish or cancel the recording to switch.")).toBeVisible();
  }
}

test("a recording keeps its environment through pause, insertion and review until it is saved (ST-28.5)", async ({ page }) => {
  const block = store.createBlock(editor.workspaceId, "BLK-HEADING", "Sign-in heading");
  store.saveBlock(block, {
    schemaVersion: 2, kind: "block", uuid: block, id: "BLK-HEADING", name: "Sign-in heading", revisionId: randomUUID(),
    inputs: [], steps: [{ enabled: true, ...visibleStep("heading", "Sign in") }],
  });
  await openProject(page, editor);
  await openBrowserAt(page, editor, `${VITE_URL}/login`);
  const { panel, recorder } = editor;
  await panel.press("Record");
  await expectLocked(page);
  await target().getByRole("button", { name: "Show recovery options" }).click();
  await panel.press("Expand recorder");
  await panel.click("Insert");
  await panel.waitForScreen("insert");
  await expectLocked(page);
  await panel.click("Cancel");
  await panel.press("Expand recorder");
  await panel.click("Pause");
  await expect.poll(() => recorder.mode).toBe("paused");
  await expectLocked(page);
  await panel.press("Expand recorder");
  await panel.click("Resume");
  await expect.poll(() => recorder.mode).toBe("recording");
  await saveStep(editor, { instruction: "Show the recovery options." });
  await panel.press("Stop");
  await panel.waitForTitle("Review and save");
  await expectLocked(page);
  await publishCase(editor, "Recovery options", "REC-001");

  const [saved] = store.listCases(editor.workspaceId, { kind: "case" });
  const steps = store.readActive(saved!.uuid)!.sections.flatMap((section) => section.steps);
  expect(steps.map(({ action, value }) => [action, value])).toEqual([["goto", "/login"], ["click", undefined]]);

  await selectEnvironment(page, "SIT");
  expect(store.selectedEnvironment(editor.workspaceId)?.id).toBe(sit);
  expect(store.history(saved!.uuid)).toHaveLength(1);
});

test("setup, recording at a position and cancelling hold the lock and then release it (ST-28.5)", async ({ page }) => {
  seedCase(editor, {
    tcid: "REC-002",
    name: "Recovery form",
    steps: [
      { id: "open", kind: "action", action: "goto", value: "/login" },
      clickStep("recovery", "Show recovery options"),
      visibleStep("heading", "Sign in"),
    ],
  });
  await openAt(editor, `${VITE_URL}/login`);
  await openProject(page, editor);
  await editCase(page, "REC-002");
  await stepRows(page).nth(2).click();
  await insertStep(page, "Record before");
  await startPreparedRecording(page, editor);
  await expectLocked();
  await editor.recorder.cancel(target());

  const channel = await openChannel(editor);
  expect(await channel.send({ type: "select-environment", environmentId: sit })).toMatchObject({ ok: true });
  channel.close();
  expect(store.selectedEnvironment(editor.workspaceId)?.id).toBe(sit);
});

test("a setup prepared for one environment cannot start in another (ST-28.5)", async ({ page }) => {
  seedCase(editor, {
    tcid: "REC-003",
    name: "Sign-in page",
    steps: [{ id: "open", kind: "action", action: "goto", value: "/login" }, visibleStep("heading", "Sign in")],
  });
  await openAt(editor, `${VITE_URL}/login`);
  await openProject(page, editor);
  await editCase(page, "REC-003");
  await stepRows(page).nth(1).click();
  await insertStep(page, "Record before");
  await expect(page.locator("#start-prepared-recording")).toBeVisible();

  const channel = await openChannel(editor);
  expect(await channel.send({ type: "select-environment", environmentId: sit })).toMatchObject({ ok: true });
  channel.close();
  await page.locator("#start-prepared-recording").click();
  await expect(page.getByRole("alert").filter({ hasText: "The case or its environment changed after you reviewed what runs first." })).toBeVisible();
  expect(editor.recorder.mode).toBe("idle");
});

test("a recording interrupted by a restart resumes only where it was made (ST-28.5)", async () => {
  await openAt(editor, `${VITE_URL}/login`);
  await editor.panel.press("Record");
  await target().getByRole("button", { name: "Show recovery options" }).click();
  await saveStep(editor, { instruction: "Show the recovery options." });
  await expect.poll(() => store.listRecordings(editor.workspaceId).length).toBe(1);
  await editor.stop();

  useEnvironment(store, editor.workspaceId, ALT_VITE_URL, { name: "SIT" });
  editor = await startEditor({ store });
  await openAt(editor, `${ALT_VITE_URL}/login`);
  await editor.panel.press("Expand recorder");
  await editor.panel.waitForTitle("Ready to record");
  expect((await editor.panel.read()).text).not.toContain("Unsaved recordings");

  const channel = await openChannel(editor);
  const [kept] = store.listRecordings(editor.workspaceId);
  expect(await channel.send({ type: "recover-recording", sessionId: kept!.sessionId })).toMatchObject({
    ok: false,
    error: "This was recorded in LOCAL. Switch to that environment to continue it.",
  });
  expect(editor.recorder.mode).toBe("idle");
  expect(await channel.send({ type: "select-environment", environmentId: local })).toMatchObject({ ok: true });
  channel.close();
  await openAt(editor, `${VITE_URL}/login`);
  await editor.panel.press("Expand recorder");
  await editor.panel.click("Recover");
  await editor.panel.waitForTitle("Review and save");
  await expectLocked();
  await publishCase(editor, "Recovered", "REC-004");
  expect(store.listCases(editor.workspaceId, {}).map(({ name }) => name)).toEqual(["Recovered"]);
});

test("switching while idle opens a fresh, signed-out browser and records nothing (ST-28.5)", async ({ page }) => {
  await openProject(page, editor);
  await openBrowserAt(page, editor, `${VITE_URL}/login`);
  await signIn(target(), VITE_URL);
  await target().context().addCookies([{ name: "left_behind", value: "yes", url: VITE_URL }]);
  editor.recorder.setCredentials({ username: PRACTICE_ACCOUNT.email, password: PRACTICE_ACCOUNT.password });
  const first = target();

  await selectEnvironment(page, "SIT");
  await expect.poll(() => first.isClosed()).toBe(true);
  expect(editor.recorder.hasCredentials).toBe(false);
  await openBrowserAt(page, editor, `${ALT_VITE_URL}/login`);
  await expect(target().getByRole("heading", { name: "Sign in" })).toBeVisible();
  expect(await target().context().cookies([VITE_URL, ALT_VITE_URL])).toEqual([]);

  await selectEnvironment(page, "LOCAL");
  await openBrowserAt(page, editor, `${VITE_URL}/dashboard`);
  await expect(target().getByRole("heading", { name: "Sign in" })).toBeVisible();
  expect(editor.recorder.steps().filter(({ sequences }) => sequences.length > 0)).toEqual([]);
  expect(store.listCases(editor.workspaceId, {})).toEqual([]);
});
