import { FakeProtectedStore, SavedValues, WorkspaceStore } from "@atomy/backend";
import type { Step } from "@atomy/core";
import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { seedPracticeLibrary } from "../../fixtures/m7/seed-practice-library.mjs";
import { openAt, saveStep, startEditor, type RunningEditor } from "../support/editor.js";
import { editCase, expectOutcome, goBack, insertStep, neededValues, openProject, openTool, runCase, saveCase, seedCase, stepAction, stepRows } from "../support/manager.js";
import { ALT_VITE_URL, PRACTICE_ACCOUNT, VITE_URL } from "../support/practice.js";
import { connectValue, useEnvironment } from "../support/environments.js";

test.use({ trace: "off", screenshot: "off", video: "off" });

const EMAIL = "cred_00000000000000000000000000000001";
const PASSWORD = "cred_00000000000000000000000000000002";
const LATE = "cred_00000000000000000000000000000003";
const LATE_VALUE = "synthetic-late-value";
const REFERENCES = [
  { id: EMAIL, role: "username", site: VITE_URL, field: "Email" },
  { id: PASSWORD, role: "password", site: VITE_URL, field: "Password" },
  { id: LATE, role: "password", site: VITE_URL, field: "Second password" },
] as const;

class ForgetfulStore extends FakeProtectedStore {
  forgetOnUse: string | null = null;
  refusal: string | null = null;

  override async write(handle: string, value: string): Promise<void> {
    if (this.refusal !== null) throw new Error(this.refusal);
    await super.write(handle, value);
  }

  override async use(handle: string): Promise<string> {
    const value = await super.use(handle);
    if (this.forgetOnUse !== null) await this.erase(this.forgetOnUse);
    this.forgetOnUse = null;
    return value;
  }
}

let editor: RunningEditor;
let root: string;
let store: WorkspaceStore;
let secrets: ForgetfulStore;
let seen: string[];

test.beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "atomy-setup-values-"));
  await seedPracticeLibrary(join(root, "library.sqlite"), VITE_URL);
  store = new WorkspaceStore(join(root, "library.sqlite"));
  secrets = new ForgetfulStore();
  editor = await startEditor({ store, secrets });
  seen = [];
});

test.afterEach(async () => {
  await editor.stop();
  store.close();
  rmSync(root, { recursive: true, force: true });
});

const target = () => editor.controller.page!;
const count = (event: string) => seen.filter((entry) => entry === event).length;
const uuidOf = (tcid: string) => store.listCases(editor.workspaceId).find((row) => row.tcid === tcid)!.uuid;
const fill = (id: string, label: string, reference: string): Omit<Step, "enabled"> => ({
  id, kind: "action", action: "fill", target: { label }, value: `{credential: ${reference}}`,
});
const goto = (id: string): Omit<Step, "enabled"> => ({ id, kind: "action", action: "goto", value: `${VITE_URL}/login` });
const submit: Omit<Step, "enabled"> = { id: "submit", kind: "action", action: "click", target: { role: "button", name: "Sign in" } };
const dashboard: Omit<Step, "enabled"> = { id: "dashboard", kind: "assert", property: "visibility", operator: "visible", target: { role: "heading", name: "Dashboard" } };

async function connected(id: string, value: string, { site = VITE_URL as string, localName = "", reference = id } = {}): Promise<string> {
  const { role, field } = REFERENCES.find((entry) => entry.id === id)!;
  const handle = `value-${randomUUID()}`;
  await secrets.write(handle, value);
  connectValue(store.project(editor.workspaceId), { id: reference, role, site, field }, localName || field, handle);
  return handle;
}

async function watchTarget(): Promise<void> {
  await openAt(editor, `${VITE_URL}/fixtures`);
  await target().exposeFunction("atomyTestSaw", (event: string) => void seen.push(event));
  await target().addInitScript(() => {
    const saw = (event: string): void => void (window as unknown as { atomyTestSaw(name: string): void }).atomyTestSaw(event);
    document.addEventListener("input", (event) => saw(`fill ${(event.target as HTMLInputElement).id}`), true);
    document.addEventListener("submit", () => saw("submit"), true);
  });
}

async function openCase(page: Page, tcid: string): Promise<void> {
  await watchTarget();
  await openProject(page, editor, "Customer Portal");
  await editCase(page, tcid);
}

async function recordFrom(page: Page, row: number, how: "Record before" | "Record after" | "Record over"): Promise<void> {
  await stepRows(page).nth(row).click();
  if (how === "Record over") await stepAction(page, how);
  else await insertStep(page, how);
  await page.locator("#start-prepared-recording").click();
}

const recording = () =>
  expect.poll(() => editor.recorder.mode === "recording" && !editor.recorder.preparing, { timeout: 20_000 }).toBe(true);

async function enterLateValue(): Promise<void> {
  await editor.panel.choose("Saved value for Second password", "Create saved value");
  await editor.panel.fill("New value for Second password", LATE_VALUE);
}

async function connectBoth(): Promise<void> {
  const { panel } = editor;
  await panel.waitForScreen("connect");
  await panel.fill("New value for Email", PRACTICE_ACCOUNT.email);
  await panel.fill("New value for Password", PRACTICE_ACCOUNT.password);
  await panel.click("Confirm and continue");
}

function addCase(tcid: string, steps: readonly Omit<Step, "enabled">[]): void {
  seedCase(editor, { tcid, name: tcid, credentials: REFERENCES, steps });
}

function addLateCase(): void {
  addCase("LATE-001", [
    goto("open"), fill("email", "Email", EMAIL), fill("password", "Password", PASSWORD), submit, dashboard,
    goto("again"), fill("late", "Password", LATE),
    { id: "shown", kind: "assert", property: "visibility", operator: "visible", target: { role: "button", name: "Sign in" } },
  ]);
}

async function waitForLateValue(page: Page): Promise<void> {
  addLateCase();
  await connected(EMAIL, PRACTICE_ACCOUNT.email);
  await connected(PASSWORD, PRACTICE_ACCOUNT.password);
  const late = await connected(LATE, "about-to-go");
  await openCase(page, "LATE-001");
  secrets.forgetOnUse = late;
  await recordFrom(page, 7, "Record before");
  await editor.panel.waitForScreen("connect");
}

test("reviews two values before setup acts, fills each once and hands over the same page", async ({ page }) => {
  const traffic: string[] = [];
  page.on("websocket", (socket) => {
    socket.on("framereceived", ({ payload }) => traffic.push(payload.toString()));
    socket.on("framesent", ({ payload }) => traffic.push(payload.toString()));
  });
  await connected(EMAIL, PRACTICE_ACCOUNT.email, { reference: "cred_" + "7".repeat(32), localName: "Admin email" });
  await openCase(page, "ACC-001");
  await stepRows(page).nth(2).click();
  await insertStep(page, "Record before");
  await expect(page.locator("#setup-values")).toHaveText("The browser asks you to connect Email and Password first.");
  await page.locator("#start-prepared-recording").click();

  const { panel } = editor;
  await panel.waitForScreen("connect");
  const shown = await panel.read();
  expect(shown).toMatchObject({ title: "Connect saved values", badge: "Capture off" });
  expect(shown.text).toContain("Record before Step 3 · Capture is off.");
  expect(shown.text).toContain(`Login · ${VITE_URL}`);
  expect(shown.text).toContain("Used by ACC-001, ACC-002, and CUS-001");
  expect(shown.text).not.toContain("cred_");
  expect(target().url()).toBe(`${VITE_URL}/fixtures`);
  expect(seen).toEqual([]);

  await panel.choose("Saved value for Email", "Use Admin email");
  await panel.click("Confirm and continue");
  expect(panel.screen).toBe("connect");
  await panel.fill("New value for Password", PRACTICE_ACCOUNT.password);
  await panel.click("Confirm and continue");
  await recording();
  await expect(target().getByRole("heading", { name: "Dashboard" })).toBeVisible();
  expect(seen.sort()).toEqual(["fill email", "fill password", "submit"]);
  expect(editor.recorder.steps()).toEqual([]);

  await panel.pick(target().getByRole("heading", { name: "Dashboard" }));
  await panel.click("Add check");
  await saveStep(editor, { instruction: "Check the dashboard opens." });
  await panel.press("Stop");
  await expect(stepRows(page)).toHaveCount(4);
  await expect(stepRows(page).nth(2)).toContainText("Check the dashboard opens.");
  await saveCase(page);
  await goBack(page);
  await runCase(page, "ACC-001");
  await expectOutcome(page, "Passed");
  await expect(neededValues(page)).toHaveCount(0);
  expect(traffic.join("\n")).not.toContain(PRACTICE_ACCOUNT.password);
  expect(JSON.stringify(store.readActive(uuidOf("ACC-001")))).not.toContain(PRACTICE_ACCOUNT.password);
});

for (const [how, fills] of [["Record before", 2], ["Record over", 2], ["Record after", 2]] as const) {
  test(`${how} replays direct fills after a repeated Login with one question`, async ({ page }) => {
    addCase("TWICE-001", [
      goto("open"), fill("email", "Email", EMAIL), fill("password", "Password", PASSWORD), submit, dashboard,
      goto("again"), fill("email-2", "Email", EMAIL), fill("password-2", "Password", PASSWORD),
      { ...dashboard, id: "form", target: { role: "button", name: "Sign in" } },
    ]);
    await openCase(page, "TWICE-001");
    await recordFrom(page, 8, how);
    await connectBoth();
    await recording();
    expect([count("fill email"), count("fill password"), count("submit")]).toEqual([fills, fills, 1]);
    expect(editor.recorder.steps()).toEqual([]);
    expect(editor.recorder.edit).toMatchObject({ stepId: "form" });
  });
}

test("a shared block opened from a case asks only for what comes before its step", async ({ page }) => {
  await openCase(page, "ACC-001");
  await stepRows(page).nth(1).click();
  await page.locator("#edit-shared-block").click();
  await recordFrom(page, 1, "Record before");
  const { panel } = editor;
  await panel.waitForScreen("connect");
  const { controls } = await panel.read();
  expect(controls.map(({ name }) => name)).toEqual(["Local name for Email", "New value for Email"]);
  await panel.fill("New value for Email", PRACTICE_ACCOUNT.email);
  await panel.click("Confirm and continue");
  await recording();
  expect(seen).toEqual(["fill email"]);
});

test("a value that disappears after a submission is asked for in place and nothing earlier repeats", async ({ page }) => {
  await waitForLateValue(page);
  const { panel } = editor;
  const shown = await panel.read();
  expect(shown.text).toContain("Earlier steps won’t run again.");
  expect(shown.controls.map(({ name }) => name)).toEqual(["Saved value for Second password"]);
  const before = [...seen];
  expect(count("submit")).toBe(1);
  await enterLateValue();
  await panel.click("Confirm and continue");
  await recording();
  expect(seen).toEqual([...before, "fill password"]);
  await expect(target().getByLabel("Password", { exact: true })).toHaveValue(LATE_VALUE);
  expect(editor.recorder.steps()).toEqual([]);
});

test("a page that changed while waiting is not filled, and the analyst can put it right", async ({ page }) => {
  await waitForLateValue(page);
  const { panel } = editor;
  await target().reload();
  const before = [...seen];
  await enterLateValue();
  await panel.click("Confirm and continue");
  await panel.waitForTitle("Setup stopped");
  await panel.waitForText("The page changed while Atomy waited for the value, so nothing was filled.");
  expect(seen).toEqual(before);
  expect(editor.recorder.mode).toBe("paused");
  await panel.click("Resume");
  await recording();
  expect(seen).toEqual(before);
});

test("cancelling the review keeps capture off, the draft and the selection, and ignores a late answer", async ({ page }) => {
  await openCase(page, "ACC-001");
  await stepRows(page).nth(2).click();
  await insertStep(page, "Record before");
  await page.locator("#start-prepared-recording").click();
  const { panel } = editor;
  await panel.waitForScreen("connect");
  await panel.fill("New value for Password", PRACTICE_ACCOUNT.password);
  await panel.click("Cancel setup");
  await expect.poll(() => editor.recorder.mode).toBe("idle");
  await expect(page.locator("#recording-here")).toHaveCount(0);
  await expect(stepRows(page).nth(2)).toHaveAttribute("aria-selected", "true");
  await expect(stepRows(page)).toHaveCount(3);
  await expect(page.locator("#unsaved-state")).toHaveCount(0);
  expect(seen).toEqual([]);
  expect(store.project(editor.workspaceId).listCredentials()).toEqual([]);

  editor.controller.desk!.receive("panel", {
    type: "connect-values",
    token: "stale",
    answers: [{ key: "0", source: { kind: "new", localName: "Late", value: "late" } }],
  });
  await editor.controller.desk!.settled();
  expect(store.project(editor.workspaceId).listCredentials()).toEqual([]);
  expect(editor.recorder.mode).toBe("idle");
});

test("the manager can cancel while setup waits mid-way, and recording again starts cleanly", async ({ page }) => {
  await waitForLateValue(page);
  const before = [...seen];
  await page.getByRole("button", { name: "Cancel recording" }).click();
  await expect.poll(() => editor.recorder.mode).toBe("idle");
  await expect(page.locator("#recording-here")).toHaveCount(0);
  expect(seen).toEqual(before);
  await target().getByLabel("Email", { exact: true }).fill("typed-by-hand@example.test");
  expect(editor.recorder.steps()).toEqual([]);

  await recordFrom(page, 7, "Record before");
  await editor.panel.waitForScreen("connect");
  await enterLateValue();
  await editor.panel.click("Confirm and continue");
  await recording();
  expect(count("submit")).toBe(2);
});

test("a locked vault is unlocked in the browser and setup carries on by itself", async ({ page }) => {
  await connected(EMAIL, PRACTICE_ACCOUNT.email);
  await connected(PASSWORD, PRACTICE_ACCOUNT.password);
  await openCase(page, "ACC-001");
  secrets.lock();
  await stepRows(page).nth(2).click();
  await insertStep(page, "Record before");
  await expect(page.locator("#setup-values")).toHaveText("The browser asks you to unlock your saved values first.");
  await page.locator("#start-prepared-recording").click();
  const { panel } = editor;
  await panel.waitForScreen("connect");
  expect((await panel.read()).text).toContain("Your keychain is locked");
  expect(seen).toEqual([]);
  await panel.click("Unlock");
  await recording();
  expect(count("submit")).toBe(1);
});

test("a value repaired in Cases while the browser waits lets setup continue", async ({ page }) => {
  await openCase(page, "ACC-001");
  await recordFrom(page, 2, "Record before");
  const { panel } = editor;
  await panel.waitForScreen("connect");
  await connected(EMAIL, PRACTICE_ACCOUNT.email);
  await connected(PASSWORD, PRACTICE_ACCOUNT.password);
  await page.getByRole("button", { name: "Connect values" }).waitFor();
  editor.controller.desk!.valuesChanged();
  await panel.waitForText("These values are connected.");
  await panel.click("Confirm and continue");
  await recording();
  expect(count("submit")).toBe(1);
});

test("says why a value was not saved and keeps asking for it", async ({ page }) => {
  await openCase(page, "ACC-001");
  await recordFrom(page, 2, "Record before");
  secrets.refusal = "The keychain did not accept that value.";
  await connectBoth();
  const { panel } = editor;
  await panel.waitForText("The keychain did not accept that value.");
  expect(seen).toEqual([]);
  secrets.refusal = null;
  await connectBoth();
  await recording();
  expect(count("submit")).toBe(1);
});

test("a chosen value removed while the browser waits is asked for again", async ({ page }) => {
  await connected(EMAIL, PRACTICE_ACCOUNT.email, { reference: `cred_${"7".repeat(32)}`, localName: "Admin email" });
  await openCase(page, "ACC-001");
  await recordFrom(page, 2, "Record before");
  const { panel } = editor;
  await panel.waitForScreen("connect");
  await panel.choose("Saved value for Email", "Use Admin email");
  const project = store.project(editor.workspaceId);
  project.deleteValue(project.listValues()[0]!.handle);
  editor.controller.desk!.valuesChanged();
  await connectBoth();
  await recording();
  expect(count("submit")).toBe(1);
  expect(count("fill email")).toBe(1);
});

test("removing a value setup already filled closes the browser and stops setup", async ({ page }) => {
  await waitForLateValue(page);
  const before = [...seen];
  await openTool(await openSecondManager(page), "Saved values");
  const manager = page.context().pages().at(-1)!;
  await manager.getByRole("button", { name: "Manage Password" }).click();
  await manager.getByRole("button", { name: "Rename or remove it without seeing the value" }).click();
  await manager.getByRole("button", { name: "Remove value…" }).click();
  await manager.getByRole("button", { name: "Remove value", exact: true }).click();
  await expect.poll(() => editor.controller.page).toBeNull();
  await expect.poll(() => editor.recorder.mode).toBe("idle");
  await expect(page.locator("#recording-here")).toHaveCount(0);
  expect(seen).toEqual(before);
});

async function openSecondManager(page: Page): Promise<Page> {
  const second = await page.context().newPage();
  await openProject(second, editor, "Customer Portal");
  return second;
}

test("refuses a review the case has moved past, and a setup that leaves the approved site", async ({ page }) => {
  await openCase(page, "ACC-001");
  await stepRows(page).nth(2).click();
  await insertStep(page, "Record before");
  await expect(page.locator("#setup")).toBeVisible();
  const uuid = uuidOf("ACC-001");
  const active = store.readActive(uuid)!;
  store.saveSnapshot(uuid, { ...active, revisionId: randomUUID(), name: "Changed elsewhere" }, { expectedActiveRevisionId: active.revisionId });
  await page.locator("#start-prepared-recording").click();
  await expect(page.getByRole("alert")).toContainText("The case or its environment changed after you reviewed what runs first.");
  expect(editor.recorder.mode).toBe("idle");

  useEnvironment(store, editor.workspaceId, VITE_URL, { sites: [ALT_VITE_URL] });
  addCase("AWAY-001", [goto("open"), { ...goto("away"), value: `${ALT_VITE_URL}/login` }, fill("email", "Email", EMAIL), dashboard]);
  await openProject(page, editor, "Customer Portal");
  await editCase(page, "AWAY-001");
  await connected(EMAIL, PRACTICE_ACCOUNT.email);
  await recordFrom(page, 3, "Record before");
  await expect(page.locator("#insertion-stopped")).toContainText(`refusing to fill a credential on ${ALT_VITE_URL}`, { timeout: 20_000 });
  expect(editor.recorder.mode).toBe("paused");
  expect(seen).toEqual([]);
});

test("keeps the prompt when saving a value fails and lets the analyst try again", async ({ page }) => {
  await openCase(page, "ACC-001");
  await recordFrom(page, 2, "Record before");
  const { panel } = editor;
  await panel.waitForScreen("connect");
  await panel.fill("New value for Email", PRACTICE_ACCOUNT.email);
  await panel.fill("New value for Password", PRACTICE_ACCOUNT.password);
  secrets.lock();
  await panel.click("Confirm and continue");
  await panel.waitForText("Your keychain is locked");
  expect(seen).toEqual([]);
  await panel.click("Unlock");
  await panel.click("Confirm and continue");
  await recording();
  expect(new SavedValues(secrets).entries(store.project(editor.workspaceId))).toHaveLength(2);
  expect(count("submit")).toBe(1);
});
