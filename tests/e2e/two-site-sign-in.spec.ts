import { WorkspaceStore } from "@atomy/backend";
import { expect, test } from "@playwright/test";
import { mkdtempSync, rmSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openAt, publishCase, saveStep, startEditor, type RunningEditor } from "../support/editor.js";
import { useEnvironment } from "../support/environments.js";
import { openProject, runCase, expectOutcome } from "../support/manager.js";
import { startTwoSiteSignIn, type TwoSiteSignIn } from "../support/two-site-sign-in.js";

test.use({ trace: "off", screenshot: "off", video: "off" });

const USERNAME = "someone@example.test";
const EMAIL = "qa@example.test";
const PASSWORD = "practice-password";

let editor: RunningEditor;
let root: string;
let store: WorkspaceStore;
let sites: TwoSiteSignIn;

test.beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "atomy-two-site-"));
  store = new WorkspaceStore(join(root, "workspace.sqlite"));
  editor = await startEditor({ store });
  sites = await startTwoSiteSignIn();
  useEnvironment(store, editor.workspaceId, sites.app, { sites: [sites.identity] });
});

test.afterEach(async () => {
  await editor.stop();
  await sites.close();
  store.close();
  rmSync(root, { recursive: true, force: true });
});

const target = () => editor.controller.page!;
const field = (label: string) => target().getByLabel(label, { exact: true });

async function startAtApp(): Promise<void> {
  if (editor.controller.page === null) await openAt(editor, `${sites.app}/`);
  else await target().goto(`${sites.app}/`);
  await editor.panel.press("Record");
}

async function save(label: string, value: string, role?: string): Promise<void> {
  const { panel } = editor;
  await panel.pick(field(label));
  await panel.click("Create saved value");
  if (role !== undefined) await panel.choose("Use as", role);
  await panel.fill("Value", value);
  await panel.click("Save and fill");
  await expect(field(label)).toHaveValue(value);
}

async function recordSignIn(block?: { readonly name: string }): Promise<void> {
  await startAtApp();
  await target().getByRole("button", { name: "Sign in with Contoso" }).click();
  await save(USERNAME, EMAIL, "Username");
  await save("Password", PASSWORD);
  await target().getByRole("button", { name: "Continue" }).click();
  const home = target().getByRole("heading", { name: "Home" });
  await home.waitFor();
  await editor.panel.pick(home);
  await editor.panel.click("Add check");
  await saveStep(editor, { instruction: "Sign in.", ...(block === undefined ? {} : { block }) });
  await editor.panel.press("Stop");
  await publishCase(editor, "Sign in", "AUTH-001");
}

for (const [how, block] of [["in a block", { name: "Login" }], ["in the case itself", undefined]] as const) {
  test(`values saved on another site run without asking, recorded ${how}`, async ({ page }) => {
    await recordSignIn(block);
    await openProject(page, editor);
    await expect(page.getByText(/needs? .*(value|Password|someone)/i)).toHaveCount(0);
    await runCase(page, "AUTH-001");
    await expectOutcome(page, "Passed");
  });
}

test("a block saved before sites were recorded still finds its values, even after a wrong connection", async ({ page }) => {
  await recordSignIn({ name: "Login" });
  const database = new DatabaseSync(join(root, "workspace.sqlite"));
  database.prepare("UPDATE revisions SET definition = json_remove(definition, '$.credentials') WHERE json_extract(definition, '$.kind') = 'block'").run();
  database.close();
  const project = store.project(editor.workspaceId);
  for (const { referenceId, field: label, handle } of project.listCredentials()) {
    project.bindCredential({ id: referenceId, role: "password", site: sites.app, field: label }, handle);
  }
  await openProject(page, editor);
  await runCase(page, "AUTH-001");
  await expectOutcome(page, "Passed");
});

test("inserting the block into a new recording uses the saved values", async () => {
  await recordSignIn({ name: "Login" });
  const { panel } = editor;
  await startAtApp();
  await panel.press("Expand recorder");
  await panel.click("Insert");
  await panel.waitForScreen("insert");
  const { controls } = await panel.read();
  await panel.check(controls.find(({ name }) => name.startsWith("Login"))!.name);
  await panel.click("Insert");
  await target().getByRole("heading", { name: "Home" }).waitFor({ timeout: 15_000 });
  await expect.poll(() => editor.recorder.mode).toBe("recording");
});

test("a removed username is asked for as a username, on the site that uses it", async ({ page }) => {
  await recordSignIn({ name: "Login" });
  const project = store.project(editor.workspaceId);
  const { handle } = project.listCredentials().find(({ role }) => role === "username")!;
  project.deleteValue(handle);
  await openProject(page, editor);
  await runCase(page, "AUTH-001");
  const needed = page.getByRole("region", { name: "Saved values this run needs" });
  await expect(needed).toContainText(sites.identity);
  await expect(needed.getByRole("group", { name: USERNAME })).toBeVisible();
  await expect(needed.getByRole("group", { name: "Password" })).toHaveCount(0);
  await expect(needed.getByLabel("New value")).toHaveAttribute("type", "text");
  await needed.getByLabel("New value").fill(EMAIL);
  await needed.getByRole("button", { name: "Continue run" }).click();
  await expectOutcome(page, "Passed");
});

test("an email field is taken as a username, and an unrecognised one offers every saved value", async () => {
  await recordSignIn({ name: "Login" });
  const { panel } = editor;
  await startAtApp();
  await target().getByRole("button", { name: "Sign in with Contoso" }).click();
  await panel.pick(field(USERNAME));
  await panel.click("Use saved value");
  await panel.waitForText(`Use ${USERNAME}`);
  await panel.click(`Use ${USERNAME}`);
  await expect(field(USERNAME)).toHaveValue(EMAIL);

  await target().evaluate(() => document.querySelector("input")!.setAttribute("type", "email"));
  await panel.pick(field(USERNAME));
  await panel.click("Create saved value");
  expect(await panel.value("Use as")).toBe("username");
});
