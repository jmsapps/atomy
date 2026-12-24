import { draftFromRecording } from "@atomy/core";
import { openLocalVault, SavedValues, WorkspaceStore } from "@atomy/backend";
import { expect, test, type Page } from "@playwright/test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { saveStep, startEditor, type RunningEditor } from "../support/editor.js";
import { PRACTICE_ACCOUNT, VITE_URL } from "../support/practice.js";

test.use({ trace: "off", screenshot: "off", video: "off" });

let editor: RunningEditor;
let root: string;
let store: WorkspaceStore;

test.beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "atomy-locked-"));
  store = new WorkspaceStore(join(root, "workspace.sqlite"));
  editor = await startEditor({ store });
});

test.afterEach(async () => {
  await editor.stop();
  store.close();
  rmSync(root, { recursive: true, force: true });
});

const target = () => editor.controller.page!;
const blockSteps = (name: string) =>
  store.readActiveBlock(store.listCases(editor.workspaceId, { kind: "block" }).find((row) => row.name === name)!.uuid)!;

async function record(path = "/login"): Promise<void> {
  if (editor.controller.page === null) await editor.controller.openTarget(`${VITE_URL}${path}`);
  else await target().goto(`${VITE_URL}${path}`);
  await editor.panel.press("Record");
}

async function fillFromVault(label: string, value: string): Promise<void> {
  const { panel } = editor;
  await panel.pick(target().getByLabel(label, { exact: true }));
  await panel.click("Create saved value");
  await panel.fill("Value", value);
  await panel.click("Save and fill");
  await expect(target().getByLabel(label, { exact: true })).toHaveValue(value);
}

async function signInFromVault(): Promise<void> {
  await fillFromVault("Email", PRACTICE_ACCOUNT.email);
  await fillFromVault("Password", PRACTICE_ACCOUNT.password);
  await target().getByRole("button", { name: "Sign in" }).click();
  await checkHeading();
}

async function checkHeading(): Promise<void> {
  const heading = target().getByRole("heading", { name: "Dashboard" });
  await heading.waitFor();
  await editor.panel.pick(heading);
  await editor.panel.click("Add check");
}

async function publish(name: string, id: string): Promise<void> {
  const { panel } = editor;
  await panel.press("Stop");
  await panel.waitForTitle("Review and save");
  await panel.fill("Case name", name);
  await panel.fill("Case ID", id);
  await panel.click("Save");
  await panel.waitForText(`${name} · v1 saved`, "toast");
}

async function recordLoginCase(): Promise<void> {
  await record();
  await signInFromVault();
  await saveStep(editor, { instruction: "Sign in.", block: { name: "Login" } });
  await publish("Sign in", "AUTH-001");
}

async function signOut(): Promise<void> {
  await target().getByRole("button", { name: "Account menu" }).click();
  await target().getByRole("menuitem", { name: "Sign out" }).click();
  await target().getByRole("heading", { name: "Sign in" }).waitFor();
}

async function chooseBlock(name: string): Promise<void> {
  await editor.panel.press("Expand recorder");
  await editor.panel.click("Insert");
  await editor.panel.waitForScreen("insert");
  await editor.panel.check(await blockChoice(name));
}

async function blockChoice(name: string): Promise<string> {
  const { controls } = await editor.panel.read();
  return controls.find((control) => control.name.startsWith(name))!.name;
}

async function removeSaved(field: string): Promise<void> {
  const project = store.project(editor.workspaceId);
  const saved = new SavedValues(editor.secrets);
  await saved.remove(project, saved.entries(project).find((entry) => entry.field === field)!.valueId);
}

async function openCase(page: Page, id: string): Promise<void> {
  await page.goto(editor.url);
  await page.getByRole("button", { name: "Library", exact: true }).click();
  await page.getByRole("button", { name: `Open ${id}` }).click();
  await page.getByRole("button", { name: "Run", exact: true }).click();
}

const runsOf = (id: string) =>
  store.listRuns(store.listCases(editor.workspaceId).find((row) => row.tcid === id)!.uuid);

async function expectSignedIn(id: string): Promise<void> {
  await expect.poll(() => runsOf(id)[0]?.outcome, { timeout: 20_000 }).toBe("passed");
}

test("a block holds only the recorded actions, and its case still opens the page and signs in", async ({ page }) => {
  await recordLoginCase();

  const block = blockSteps("Login");
  expect(block.steps.map((step) => step.action)).toEqual(["fill", "fill", "click", undefined]);
  expect(block.inputs).toEqual([]);
  expect(JSON.stringify(block)).not.toContain(PRACTICE_ACCOUNT.password);

  await openCase(page, "AUTH-001");
  await expectSignedIn("AUTH-001");
});

test("a case that fills from the vault without a block saves and runs", async ({ page }) => {
  await record();
  await signInFromVault();
  await saveStep(editor, { instruction: "Sign in." });
  await publish("Sign in directly", "AUTH-002");
  await openCase(page, "AUTH-002");
  await expectSignedIn("AUTH-002");
});

test("a URL the analyst entered during the step stays in the block", async () => {
  await record();
  await target().goto(`${VITE_URL}/fixtures`);
  await target().getByLabel("Send signed-in visitors off the sign-in page").check();
  await expect.poll(() => editor.recorder.pendingOperations).toBe(2);
  await saveStep(editor, { instruction: "Open the fixtures.", block: { name: "Fixtures" } });
  const { blocks } = draftFromRecording(editor.recorder.steps(), editor.recorder.boundaries);
  expect(blocks[0]!.steps.map((step) => step.action)).toEqual(["goto", "check"]);
});

test("inserting asks nothing, runs on the open page and never reloads it between blocks", async () => {
  const { panel } = editor;
  await record();
  await fillFromVault("Email", PRACTICE_ACCOUNT.email);
  await saveStep(editor, { instruction: "Enter the email.", block: { name: "Enter email" } });
  await fillFromVault("Password", PRACTICE_ACCOUNT.password);
  await saveStep(editor, { instruction: "Enter the password.", block: { name: "Enter password" } });
  await publish("Enter both", "AUTH-003");

  await record();
  await target().evaluate(() => Object.assign(window, { untouched: true }));
  for (const name of ["Enter email", "Enter password"]) {
    await chooseBlock(name);
    const { controls, text } = await panel.read();
    expect(controls.map((control) => control.name).filter((label) => /cred|value/i.test(label))).toEqual([]);
    expect(text).not.toContain("cred");
    await panel.click("Insert");
    await expect.poll(() => editor.recorder.mode).toBe("recording");
  }
  await expect(target().getByLabel("Email", { exact: true })).toHaveValue(PRACTICE_ACCOUNT.email);
  await expect(target().getByLabel("Password", { exact: true })).toHaveValue(PRACTICE_ACCOUNT.password);
  expect(await target().evaluate(() => (window as unknown as { untouched?: boolean }).untouched)).toBe(true);
});

test("a block on the wrong page stops and says what it could not find", async () => {
  await recordLoginCase();
  await editor.panel.press("Record");
  await chooseBlock("Login");
  await editor.panel.click("Insert");
  await editor.panel.waitForTitle("Login stopped");
  await editor.panel.waitForText("Couldn’t find Email on /dashboard");
});

test("inserting a block asks for a removed value, and saving it repairs every test", async ({ page }) => {
  const { panel } = editor;
  await recordLoginCase();
  await signOut();
  const before = store.project(editor.workspaceId).listCredentials().find((entry) => entry.field === "Password")!;
  await removeSaved("Password");

  await record();
  await chooseBlock("Login");
  await panel.click("Insert");
  await panel.waitForTitle("Save Password to your vault");
  await panel.waitForText("Login needs Password, and it isn’t in your vault.");
  await panel.click("Cancel");
  await panel.waitForScreen("insert");
  expect(editor.recorder.pendingOperations).toBe(0);

  await panel.click("Insert");
  await panel.fill("Value", PRACTICE_ACCOUNT.password);
  await panel.click("Save and insert");
  await target().getByRole("heading", { name: "Dashboard" }).waitFor();
  await expect.poll(() => editor.recorder.mode).toBe("recording");
  const after = store.project(editor.workspaceId).listCredentials().find((entry) => entry.field === "Password")!;
  expect(after.referenceId).toBe(before.referenceId);

  await openCase(page, "AUTH-001");
  await expectSignedIn("AUTH-001");
});

test("running a test asks for a removed value by its field name", async ({ page }) => {
  await recordLoginCase();
  await removeSaved("Password");

  await openCase(page, "AUTH-001");
  const needed = page.getByRole("region", { name: "Saved values this run needs" });
  await expect(needed.getByRole("group", { name: "Password" })).toBeVisible();
  await expect(needed).not.toContainText("cred_");
  await expect(needed.getByLabel("New local name")).toHaveValue("Password");
  await expect(needed.getByLabel("New value")).toHaveAttribute("type", "password");
  await needed.getByLabel("New value").fill(PRACTICE_ACCOUNT.password);
  await needed.getByRole("button", { name: "Save for Password" }).click();
  await needed.getByRole("button", { name: "Continue run" }).click();
  await expectSignedIn("AUTH-001");
});

test("on Windows, values are saved, survive a restart, run, and can be changed but not shown", async ({ page }) => {
  const vault = () => openLocalVault({ folder: join(root, "vault"), platform: "win32" });
  await editor.stop();
  editor = await startEditor({ store, vault: vault() });
  await recordLoginCase();

  await editor.stop();
  editor = await startEditor({ store, vault: vault() });
  await openCase(page, "AUTH-001");
  await expectSignedIn("AUTH-001");

  await page.getByRole("button", { name: "Saved values", exact: true }).click();
  await page.getByRole("button", { name: "Manage Password" }).click();
  await expect(page.getByText("can’t show it on this computer")).toBeVisible();
  await expect(page.getByRole("button", { name: "Show" })).toHaveCount(0);
  await page.getByRole("button", { name: "Change" }).click();
  await page.getByLabel("New value").fill("not-the-password");
  await page.getByRole("button", { name: "Save new value" }).click();
  await expect(page.getByText("Saved. The next run uses the new value.")).toBeVisible();

  await openCase(page, "AUTH-001");
  await expect.poll(() => runsOf("AUTH-001")[0]?.outcome, { timeout: 30_000 }).toBe("failed");
});
