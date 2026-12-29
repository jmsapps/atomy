import { SavedValues, WorkspaceStore } from "@atomy/backend";
import { resolveInstructions } from "@atomy/core";
import { expect, test, type Page } from "@playwright/test";
import ExcelJS from "exceljs";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { publishCase, reviewStep, saveStep, startEditor, type RunningEditor } from "../support/editor.js";
import { caseRow, downloadCase, expectOutcome, neededValues, openExchange, openProject, runCase } from "../support/manager.js";
import { PRACTICE_ACCOUNT, VITE_URL } from "../support/practice.js";

test.use({ trace: "off", screenshot: "off", video: "off" });

const LOCAL_NAMES = { Email: "Private admin address", Password: "Private admin secret" } as const;
const PLAN_OPTIONS = ["Starter", "Standard", "Premium"];

let editor: RunningEditor;
let root: string;
let store: WorkspaceStore;

test.beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "atomy-journeys-"));
  store = new WorkspaceStore(join(root, "workspace.sqlite"));
  editor = await startEditor({ store, reportsRoot: join(root, "reports") });
});

test.afterEach(async () => {
  await editor.stop();
  store.close();
  rmSync(root, { recursive: true, force: true });
});

const target = () => editor.controller.page!;
const cases = () => store.listCases(editor.workspaceId, {});
const blocks = () => store.listCases(editor.workspaceId, { kind: "block" });
const uuidOf = (tcid: string) => cases().find((row) => row.tcid === tcid)!.uuid;
const stepsOf = (tcid: string) => store.readActive(uuidOf(tcid))!.sections.flatMap((section) => section.steps);
const instructionsOf = (tcid: string) =>
  store.readActive(uuidOf(tcid))!.sections.flatMap((section) => resolveInstructions(section).map(({ text }) => text));
const captured = () => editor.recorder.steps().filter((entry) => entry.sequences.length > 0);

async function openBrowserFromProject(page: Page): Promise<void> {
  store.setWorkspaceStartUrl(editor.workspaceId, `${VITE_URL}/login`);
  await openProject(page, editor);
  await page.getByRole("button", { name: "Open browser", exact: true }).click();
  await expect.poll(() => editor.controller.page?.url() ?? "").toBe(`${VITE_URL}/login`);
}

async function createAndFill(field: keyof typeof LOCAL_NAMES, value: string): Promise<void> {
  const { panel } = editor;
  await panel.pick(target().getByLabel(field, { exact: true }));
  await panel.click("Create saved value");
  await panel.fill("Name in your vault", LOCAL_NAMES[field]);
  await panel.fill("Value", value);
  await panel.click("Save and fill");
  await expect(target().getByLabel(field, { exact: true })).toHaveValue(value);
}

async function type(label: string, value: string): Promise<void> {
  const control = target().getByLabel(label, { exact: true });
  await control.click();
  await control.fill(value);
}

async function pickWithoutSubmitting(): Promise<void> {
  const { panel } = editor;
  const signIn = target().getByRole("button", { name: "Sign in" });
  await panel.pick(signIn);
  await panel.click("Cancel");
  await signIn.focus();
  await target().keyboard.press("Alt+Shift+P");
  await panel.waitForScreen("check");
  await panel.click("Cancel");
  expect(new URL(target().url()).pathname).toBe("/login");
  expect(captured().filter((entry) => entry.step.action === "click")).toEqual([]);
}

async function checkDashboard(): Promise<void> {
  const heading = target().getByRole("heading", { name: "Dashboard" });
  await heading.waitFor();
  await editor.panel.pick(heading);
  await editor.panel.check("Take a screenshot");
  await editor.panel.click("Add check");
}

async function openPlan(customer: string): Promise<void> {
  await target().getByRole("button", { name: "Customers", exact: true }).click();
  await target().getByRole("button", { name: `View ${customer}` }).click();
  await target().getByRole("heading", { name: customer }).waitFor();
}

async function publishAccountTypes(): Promise<void> {
  const { panel } = editor;
  await panel.press("Record");
  await createAndFill("Email", PRACTICE_ACCOUNT.email);
  await createAndFill("Password", PRACTICE_ACCOUNT.password);
  await pickWithoutSubmitting();
  await target().getByRole("button", { name: "Sign in" }).click();
  await checkDashboard();

  await panel.press("Save Step");
  await panel.waitForTitle("Save Step 1");
  await panel.waitForText("4 actions · 1 check · 1 screenshot");
  await panel.click("Cancel");
  await saveStep(editor, { instruction: "Sign in with an administrator account.", expected: "The heading reads “Dashboard”.", block: { name: "Login" } });
  await expect.poll(() => editor.recorder.mode).toBe("recording");
  expect(blocks()).toEqual([]);

  await openPlan("Ada Fairweather");
  const plan = target().getByLabel("Plan", { exact: true });
  const selected = await plan.inputValue();
  await panel.pick(plan);
  await panel.waitForTitle("Check available options");
  const { controls } = await panel.read();
  expect(controls.filter(({ name }) => PLAN_OPTIONS.includes(name)).map(({ name, checked }) => [name, checked])).toEqual(
    PLAN_OPTIONS.map((name) => [name, true]),
  );
  await panel.check("Take a screenshot");
  await panel.click("Add check");
  expect(await plan.inputValue()).toBe(selected);
  await saveStep(editor, { instruction: "Open the customer and check the available plans.", expected: "The only options are the three plans." });
  await panel.press("Stop");
  await panel.waitForTitle("Review and save");
  await panel.waitForText("Ready to save 1 case and 1 new block");
  await publishCase(editor, "Check account types", "ACC-001", "Accounts");
}

const latest = (tcid: string) => store.readRun(store.latestRun(uuidOf(tcid))!.runId)!;

function expectOneSignIn(tcid: string): void {
  const run = latest(tcid);
  const wording = run.steps.map((step) => step.instruction);
  expect(wording.filter((text) => text === "Open the login page.")).toHaveLength(1);
  expect(wording.filter((text) => /Email|Password/.test(text))).toHaveLength(2);
  expect(wording.filter((text) => text.includes("Sign in"))).toHaveLength(1);
  expect(run.steps.filter((step) => step.evidencePath)).toHaveLength(2);
  expect(run.steps.every((step) => step.status === "passed")).toBe(true);
}

function filesUnder(folder: string): readonly string[] {
  return readdirSync(folder).flatMap((name) => {
    const path = join(folder, name);
    return statSync(path).isDirectory() ? filesUnder(path) : [path];
  });
}

function expectNothingPrivate(paths: readonly string[]): void {
  for (const path of paths) {
    const bytes = readFileSync(path);
    for (const secret of [...Object.values(PRACTICE_ACCOUNT), ...Object.values(LOCAL_NAMES)]) {
      expect(bytes.includes(Buffer.from(secret)), `${path} holds a private value`).toBe(false);
    }
  }
}

test("Check account types: from an empty vault to a saved case that runs, restarts and exports", async ({ page }) => {
  test.setTimeout(150_000);
  await openBrowserFromProject(page);
  await publishAccountTypes();

  expect(cases().map(({ tcid, name }) => ({ tcid, name }))).toEqual([{ tcid: "ACC-001", name: "Check account types" }]);
  expect(blocks().map(({ name }) => name)).toEqual(["Login"]);
  expect(stepsOf("ACC-001").filter((step) => step.kind === "block").map((step) => step.blockRef!.uuid)).toEqual([blocks()[0]!.uuid]);
  expect(instructionsOf("ACC-001")).toEqual([
    "Sign in with an administrator account.",
    "Open the customer and check the available plans.",
  ]);
  expect(store.history(uuidOf("ACC-001"))).toHaveLength(1);

  await expect(caseRow(page, "ACC-001")).toContainText("Ready");
  await runCase(page, "ACC-001");
  await expectOutcome(page, "Passed");
  await expect(neededValues(page)).toHaveCount(0);
  expectOneSignIn("ACC-001");
  await expect(target().getByRole("heading", { name: "Ada Fairweather" })).toBeVisible();

  const { secrets } = editor;
  const first = store.latestRun(uuidOf("ACC-001"))!.runId;
  await editor.stop();
  editor = await startEditor({ store, secrets, reportsRoot: join(root, "reports") });
  await openProject(page, editor);
  await runCase(page, "ACC-001");
  await expect.poll(() => store.latestRun(uuidOf("ACC-001"))!.runId, { timeout: 30_000 }).not.toBe(first);
  await expectOutcome(page, "Passed");
  await expect(neededValues(page)).toHaveCount(0);
  expect(secrets.prompts).toBe(0);
  expectOneSignIn("ACC-001");

  await openExchange(page, editor);
  await page.getByRole("checkbox", { name: "Include ACC-001" }).check();
  await page.getByRole("button", { name: "Export the report folder" }).click();
  await expect(page.locator("#export-result")).toBeVisible({ timeout: 60_000 });
  const folder = (await page.locator("#export-folder").textContent())!.trim();
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(join(folder, "Test-Results.xlsx"));
  const row = workbook.worksheets[0]!.getRow(2);
  const text = (row.values as unknown[]).map(String).join("\n");
  expect(text).toMatch(/1\. Sign in with an administrator account\.[\s\S]+?\n2\. Open the customer and check the available plans\./);
  expectNothingPrivate(filesUnder(folder));
  expectNothingPrivate([await downloadCase(page, "ACC-001")]);
});

test("View profile: Login stops while signed in, is retried by hand and becomes one reference", async ({ page }) => {
  await openBrowserFromProject(page);
  await publishAccountTypes();
  const { panel } = editor;
  const insertLogin = async (): Promise<void> => {
    await panel.press("Expand recorder");
    await panel.click("Insert");
    await panel.waitForScreen("insert");
    const { controls } = await panel.read();
    await panel.check(controls.find(({ name }) => name.startsWith("Login"))!.name);
    await panel.click("Insert");
  };

  await target().goto(`${VITE_URL}/dashboard`);
  await panel.press("Record");
  await insertLogin();
  await panel.waitForTitle("Login stopped");
  await panel.waitForText("Couldn’t find Email on /dashboard");
  expect(captured()).toEqual([]);
  await target().getByRole("button", { name: "Account menu" }).click();
  await target().getByRole("menuitem", { name: "Sign out" }).click();
  await target().getByRole("heading", { name: "Sign in" }).waitFor();
  expect(editor.recorder.mode).toBe("paused");
  expect(captured()).toEqual([]);
  await panel.click("Resume");
  await expect.poll(() => editor.recorder.mode).toBe("recording");

  await insertLogin();
  await target().getByRole("heading", { name: "Dashboard" }).waitFor();
  await expect.poll(() => editor.recorder.pendingOperations).toBe(1);
  await panel.press("Save Step");
  await panel.waitForTitle("Save Step 1");
  expect(await panel.value("Instruction")).toBe("Sign in with an administrator account.");
  await panel.click("Save Step");
  await target().getByRole("button", { name: "Account menu" }).click();
  await target().getByRole("menuitem", { name: "Profile" }).click();
  await panel.pick(target().getByRole("heading", { name: "Profile" }));
  await panel.click("Add check");
  await saveStep(editor, { instruction: "Open my profile." });
  await panel.press("Stop");
  await panel.waitForTitle("Review and save");
  await panel.choose("Group", "Accounts");
  await publishCase(editor, "View profile", "ACC-002");

  expect(store.listGroups(editor.workspaceId).map(({ name }) => name)).toEqual(["Accounts"]);
  expect(blocks()).toHaveLength(1);
  const steps = stepsOf("ACC-002");
  expect(steps.filter((step) => step.kind === "block")).toHaveLength(1);
  expect(steps.some((step) => step.kind === "manual" || step.target?.name === "Sign out")).toBe(false);
  expect(instructionsOf("ACC-002")).toEqual(["Sign in with an administrator account.", "Open my profile."]);
  expect(steps[0]).toMatchObject({ action: "goto", value: `${VITE_URL}/dashboard` });
  await expect(caseRow(page, "ACC-002")).toContainText("Ready");
  expect(new SavedValues(editor.secrets).entries(store.project(editor.workspaceId))).toHaveLength(2);
});

test("Fill customer details: a standalone block fills whichever customer is open", async ({ page }) => {
  await openBrowserFromProject(page);
  const { panel } = editor;
  await target().getByLabel("Email", { exact: true }).fill(PRACTICE_ACCOUNT.email);
  await target().getByLabel("Password", { exact: true }).fill(PRACTICE_ACCOUNT.password);
  await target().getByRole("button", { name: "Sign in" }).click();
  await openPlan("Ada Fairweather");

  await panel.choose("Record as", "Block", "strip");
  await panel.press("Record");
  await type("Full name", "Shared Contact");
  await type("Email address", "shared.contact@example.test");
  await saveStep(editor, { instruction: "Enter the contact details." });
  await target().getByLabel("Monthly", { exact: true }).check();
  const billing = target().getByRole("group", { name: "Billing contact" }).getByLabel("Notes");
  await billing.click();
  await billing.fill("Invoice by post.");
  await panel.press("Save Step");
  await panel.waitForTitle("Save Step 2");
  await panel.choose("Look inside", "Billing contact · Group");
  await reviewStep(editor, { instruction: "Enter the billing details." });
  await panel.press("Stop");
  await panel.waitForTitle("Save block");
  await panel.fill("Block name", "Fill customer details");
  await panel.waitForText("Ready to save 1 block");
  await panel.click("Save");
  await panel.waitForText("Fill customer details · v1 saved", "toast");
  expect(cases()).toEqual([]);
  expect(blocks().map(({ name }) => name)).toEqual(["Fill customer details"]);
  const block = store.readActiveBlock(blocks()[0]!.uuid)!;
  expect(block.instructions!.map(({ text }) => text)).toEqual(["Enter the contact details.", "Enter the billing details."]);
  expect(block.steps.some((step) => step.action === "goto")).toBe(false);

  await panel.choose("Record as", "Case", "strip");
  await target().goto(`${VITE_URL}/customers`);
  await openPlan("Bruno Castellan");
  const opened = target().url();
  await panel.press("Record");
  await panel.press("Expand recorder");
  await panel.click("Insert");
  await panel.waitForScreen("insert");
  const { controls } = await panel.read();
  await panel.check(controls.find(({ name }) => name.startsWith("Fill customer details"))!.name);
  await panel.click("Insert");
  await expect.poll(() => editor.recorder.pendingOperations).toBe(1);
  expect(target().url()).toBe(opened);
  await expect(target().getByLabel("Customer ID")).toHaveValue(opened.split("/").at(-1)!);
  await expect(target().getByLabel("Full name")).toHaveValue("Shared Contact");
  await expect(target().getByLabel("Monthly", { exact: true })).toBeChecked();
  await expect(target().getByRole("group", { name: "Billing contact" }).getByLabel("Notes")).toHaveValue("Invoice by post.");
});
