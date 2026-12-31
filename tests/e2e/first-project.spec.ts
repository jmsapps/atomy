import { expect, test, type Page } from "@playwright/test";
import { startEditor, type RunningEditor } from "../support/editor.js";
import {
  caseRow,
  expectOutcome,
  openEnvironments,
  openProject,
  runCase,
  saveEnvironment,
  seedCase,
  selectEnvironment,
  visibleStep,
} from "../support/manager.js";
import { ALT_VITE_URL, VITE_URL } from "../support/practice.js";
import { useEnvironment } from "../support/environments.js";

let editor: RunningEditor;

test.afterEach(async () => editor?.stop());

const SIGN_IN = [{ id: "open", kind: "action" as const, action: "goto" as const, value: "/login" }, visibleStep("heading", "Sign in")];
const environmentRow = (page: Page, name: string) => page.getByRole("list", { name: "Environments" }).getByRole("listitem").filter({ hasText: name });

test("a new library leads from New project through its first environment to the browser", async ({ page }) => {
  editor = await startEditor({ noProject: true });
  await page.goto(editor.url);
  await expect(page.getByRole("list", { name: "Projects" })).toHaveCount(0);

  await page.getByRole("button", { name: "New project" }).click();
  await page.getByLabel("Project name").fill("Customer Portal");
  await page.getByRole("button", { name: "Create project" }).click();
  await expect(page.getByRole("heading", { name: "Customer Portal", level: 1 })).toBeVisible();
  await expect(page.locator("#environment-url")).toContainText("Add an environment to open the browser or run cases.");

  await page.getByRole("button", { name: "Open browser", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Where does this project run?" })).toBeVisible();
  await saveEnvironment(page, { name: "LOCAL", url: VITE_URL }, "Save and continue");

  await expect(page.getByRole("button", { name: "Environment: LOCAL" })).toBeVisible();
  await expect.poll(() => editor.controller.page?.url() ?? "", { timeout: 20_000 }).toContain(VITE_URL);
  expect(editor.recorder.mode).toBe("idle");
});

test("asks for an environment at the first run and then runs", async ({ page }) => {
  editor = await startEditor({ noEnvironment: true });
  seedCase(editor, { tcid: "LOGIN-001", name: "Sign in page", steps: SIGN_IN });
  await openProject(page, editor);

  await runCase(page, "LOGIN-001");
  await page.getByRole("dialog").getByRole("button", { name: "Cancel" }).click();
  expect(editor.store.listEnvironments(editor.workspaceId)).toEqual([]);

  await runCase(page, "LOGIN-001");
  await saveEnvironment(page, { name: "LOCAL", url: VITE_URL }, "Save and continue");
  await expectOutcome(page, "Passed");
});

test("one save renames an environment and moves it, keeping everything else (ENV-01)", async ({ page }) => {
  editor = await startEditor({ noEnvironment: true });
  const { store, workspaceId } = editor;
  const id = useEnvironment(store, workspaceId, VITE_URL, { name: "QA" });
  const uuid = seedCase(editor, { tcid: "LOGIN-001", name: "Sign in page", steps: SIGN_IN });
  const { revisionId } = store.readActive(uuid)!;
  await openProject(page, editor);
  await runCase(page, "LOGIN-001");
  await expectOutcome(page, "Passed");
  await page.getByRole("button", { name: /^Back to/ }).click();
  store.saveDraft(uuid, JSON.stringify(store.readActive(uuid)), revisionId);

  await openEnvironments(page);
  await page.getByRole("button", { name: "Edit QA" }).click();
  await saveEnvironment(page, { name: "APIC", url: ALT_VITE_URL }, "Save");

  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(environmentRow(page, "APIC")).toContainText(ALT_VITE_URL);
  await expect(environmentRow(page, "APIC")).toContainText("Selected");
  expect(editor.environmentId).toBe(id);
  expect(store.readActive(uuid)!.revisionId).toBe(revisionId);
  expect(store.readDraft(uuid)).not.toBeNull();
  expect(store.latestRun(uuid, id)).toMatchObject({ environmentLabel: "QA", baseUrl: VITE_URL });

  await page.getByRole("button", { name: "Back to cases" }).click();
  await page.getByRole("button", { name: "Open browser", exact: true }).click();
  await expect.poll(() => editor.controller.page?.url() ?? "", { timeout: 20_000 }).toContain(ALT_VITE_URL);
});

test("an address that can't be used says why beside its field and saves nothing", async ({ page }) => {
  editor = await startEditor();
  await openProject(page, editor);
  await openEnvironments(page);
  await page.getByRole("button", { name: "Add environment" }).click();
  const dialog = page.getByRole("dialog", { name: "Add environment" });
  const address = dialog.getByLabel("Base URL");
  await dialog.getByLabel("Name").fill("SIT");

  for (const [typed, problem] of [
    ["127.0.0.1:5174", "http://"],
    ["file:///etc/passwd", "http"],
    ["javascript:alert(1)", "http"],
    ["http://qa:secret@127.0.0.1:5174", "username and password"],
    [`${VITE_URL}/login`, "Cases keep the page paths"],
  ] as const) {
    await address.fill(typed);
    await dialog.getByRole("button", { name: "Add environment" }).click();
    await expect(dialog.getByRole("alert")).toContainText(problem);
    await expect(address).toHaveValue(typed);
    await expect(address).toHaveAttribute("aria-invalid", "true");
  }
  await address.fill(ALT_VITE_URL);
  await dialog.getByLabel("Name").fill("local");
  await dialog.getByRole("button", { name: "Add environment" }).click();
  await expect(dialog.getByRole("alert")).toContainText("LOCAL is already an environment in this project.");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  expect(editor.store.listEnvironments(editor.workspaceId)).toHaveLength(1);
});

test("removal archives by default, restores the same one and deletes only when asked", async ({ page }) => {
  editor = await startEditor();
  const { store, workspaceId } = editor;
  const local = editor.environmentId;
  const uuid = seedCase(editor, { tcid: "LOGIN-001", name: "Sign in page", steps: SIGN_IN });
  await openProject(page, editor);
  await runCase(page, "LOGIN-001");
  await expectOutcome(page, "Passed");
  await page.getByRole("button", { name: /^Back to/ }).click();
  await openEnvironments(page);
  const removing = page.getByRole("dialog", { name: "Remove LOCAL?" });

  await page.getByRole("button", { name: "Remove LOCAL" }).click();
  await expect(removing.getByRole("checkbox", { name: "Permanently delete" })).not.toBeChecked();
  await removing.getByRole("button", { name: "Cancel" }).click();
  expect(editor.environmentId).toBe(local);

  await page.getByRole("button", { name: "Remove LOCAL" }).click();
  await removing.getByRole("button", { name: "Archive" }).click();
  await expect(environmentRow(page, "LOCAL")).toContainText("Archived");
  expect(editor.environmentId).toBe("");
  await page.getByRole("button", { name: "Show 1 run in LOCAL" }).click();
  await expect(page.getByRole("dialog", { name: "Runs in LOCAL" })).toContainText("LOGIN-001");
  await page.getByRole("button", { name: "Close" }).click();

  await page.getByRole("button", { name: "Restore LOCAL" }).click();
  await expect(environmentRow(page, "LOCAL")).not.toContainText("Archived");
  expect(editor.environmentId).toBe("");
  await page.getByRole("button", { name: "Back to cases" }).click();
  await selectEnvironment(page, "LOCAL");
  await expect(caseRow(page, "LOGIN-001")).toContainText("Passed");

  await openEnvironments(page);
  await page.getByRole("button", { name: "Remove LOCAL" }).click();
  await removing.getByRole("checkbox", { name: "Permanently delete" }).check();
  await expect(removing.getByRole("alert")).toContainText("its 1 run with screenshots");
  await removing.getByRole("button", { name: "Delete permanently" }).click();
  await expect(page.getByText("No environments yet")).toBeVisible();
  expect(store.listRuns(uuid)).toEqual([]);
  expect(store.readActive(uuid)).not.toBeNull();

  await page.getByRole("button", { name: "Add environment" }).click();
  await saveEnvironment(page, { name: "LOCAL", url: VITE_URL }, "Add environment");
  await expect(environmentRow(page, "LOCAL")).toBeVisible();
  expect(store.environmentNamed(workspaceId, "LOCAL")!.id).not.toBe(local);
  await page.getByRole("button", { name: "Back to cases" }).click();
  await expect(caseRow(page, "LOGIN-001")).not.toContainText("Passed");
});

test("a site is added once and ticked for the environments that use it", async ({ page }) => {
  editor = await startEditor();
  const { store, workspaceId, environmentId: local } = editor;
  const sit = store.createEnvironment(workspaceId, { name: "SIT", baseUrl: ALT_VITE_URL, sites: [] });
  const sitesOf = (id: string) => store.readEnvironment(id)!.sites;
  const login = "https://login.example.test";
  await openProject(page, editor);
  await openEnvironments(page);
  const sites = page.getByRole("region", { name: "Other sites" });
  const dialog = page.getByRole("dialog");
  const all = dialog.getByRole("checkbox", { name: "All environments" });
  const tick = (name: string) => dialog.getByRole("checkbox", { name });

  await sites.getByRole("button", { name: "Add site" }).click();
  await dialog.getByLabel("Site", { exact: true }).fill(`${login}/start`);
  await expect(dialog.getByRole("button", { name: "Add site" })).toBeDisabled();
  await all.check();
  await expect(tick("LOCAL")).toBeChecked();
  await expect(tick("SIT")).toBeChecked();
  await dialog.getByRole("button", { name: "Add site" }).click();
  await expect(dialog.getByRole("alert")).toContainText("Enter only the site");
  await dialog.getByLabel("Site", { exact: true }).fill(login);
  await dialog.getByRole("button", { name: "Add site" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(sites.getByRole("listitem")).toContainText("All environments");
  expect([sitesOf(local), sitesOf(sit)]).toEqual([[login], [login]]);

  await sites.getByRole("button", { name: `Edit ${login}` }).click();
  await expect(all).toBeChecked();
  await tick("LOCAL").uncheck();
  await expect(all).toHaveJSProperty("indeterminate", true);
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(sites.getByRole("listitem")).toContainText("SIT");
  await expect(sites.getByRole("listitem")).not.toContainText("All environments");
  expect([sitesOf(local), sitesOf(sit)]).toEqual([[], [login]]);

  await page.getByRole("button", { name: "Edit SIT" }).click();
  await saveEnvironment(page, { name: "UAT", url: ALT_VITE_URL }, "Save");
  await expect(sites.getByRole("listitem")).toContainText("UAT");
  expect(sitesOf(sit)).toEqual([login]);

  await sites.getByRole("button", { name: "Add site" }).click();
  await dialog.getByLabel("Site", { exact: true }).fill(ALT_VITE_URL);
  await expect(tick("UAT")).toBeDisabled();
  await expect(dialog).toContainText("Already its base URL");
  await dialog.getByRole("button", { name: "Cancel" }).click();

  await sites.getByRole("button", { name: `Remove ${login}` }).click();
  await expect(sites.getByRole("listitem")).toHaveCount(0);
  expect(sitesOf(sit)).toEqual([]);
});

test("each project remembers its own selection, by keyboard, through a reload", async ({ page }) => {
  editor = await startEditor();
  const { store, workspaceId } = editor;
  const sit = store.createEnvironment(workspaceId, { name: "SIT", baseUrl: ALT_VITE_URL, sites: [] });
  const second = store.createWorkspace("Second").id;
  const local = useEnvironment(store, second, VITE_URL);
  await openProject(page, editor);

  const menu = page.getByRole("button", { name: "Environment: LOCAL" });
  await menu.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("menuitem", { name: "LOCAL" })).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("button", { name: "Environment: SIT" })).toBeFocused();
  await expect(page.locator("#environment-url")).toHaveText(ALT_VITE_URL);

  await openProject(page, editor, "Second");
  await expect(page.getByRole("button", { name: "Environment: LOCAL" })).toBeVisible();
  await openProject(page, editor);
  await expect(page.getByRole("button", { name: "Environment: SIT" })).toBeVisible();
  expect([store.selectedEnvironment(workspaceId)?.id, store.selectedEnvironment(second)?.id]).toEqual([sit, local]);
});
