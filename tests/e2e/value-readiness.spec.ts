import { FakeProtectedStore, SavedValues, WorkspaceStore } from "@atomy/backend";
import type { VaultStatus } from "@atomy/core";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { seedPracticeLibrary } from "../../fixtures/m7/seed-practice-library.mjs";
import { startEditor, type RunningEditor } from "../support/editor.js";
import { caseRow, editCase, expandCase, expectOutcome, goBack, neededValues, openProject, openTool, runCase, seedCase, stepRows } from "../support/manager.js";
import { ALT_VITE_URL, PRACTICE_ACCOUNT, VITE_URL } from "../support/practice.js";
import { connectValue, useEnvironment } from "../support/environments.js";

test.use({ trace: "off", screenshot: "off", video: "off" });

const EMAIL = "cred_00000000000000000000000000000001";
const PASSWORD = "cred_00000000000000000000000000000002";
const FIELDS = { [EMAIL]: ["username", "Email", PRACTICE_ACCOUNT.email], [PASSWORD]: ["password", "Password", PRACTICE_ACCOUNT.password] } as const;

const PASSWORD_REFERENCE = { id: PASSWORD, role: "password", site: VITE_URL, field: "Password" } as const;

class UnreachableStore extends FakeProtectedStore {
  reachable = false;

  override async status(): Promise<VaultStatus> {
    return this.reachable ? { state: "ready", reason: null } : { state: "unavailable", reason: "Your saved values can’t be opened." };
  }
}

let editor: RunningEditor;
let root: string;
let store: WorkspaceStore;

test.beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "atomy-readiness-"));
  await seedPracticeLibrary(join(root, "library.sqlite"), VITE_URL);
  store = new WorkspaceStore(join(root, "library.sqlite"));
  editor = await startEditor({ store });
});

test.afterEach(async () => {
  await editor.stop();
  store.close();
  rmSync(root, { recursive: true, force: true });
});

async function restartWith(secrets: FakeProtectedStore): Promise<void> {
  await editor.stop();
  editor = await startEditor({ store, secrets });
}

async function saveFor(id: keyof typeof FIELDS, { site = VITE_URL, localName = `My ${FIELDS[id][1]}`, reference = id as string } = {}): Promise<void> {
  const [role, field, value] = FIELDS[id];
  const handle = `value-${randomUUID()}`;
  await editor.secrets.write(handle, value);
  connectValue(store.project(editor.workspaceId), { id: reference, role, site, field }, localName, handle);
}

function addDirectCase(): string {
  return seedCase(editor, {
    tcid: "DIR-001",
    name: "Type the password directly",
    credentials: [PASSWORD_REFERENCE],
    steps: [
      { id: "open", kind: "action", action: "goto", value: `${VITE_URL}/login` },
      { id: "secret", kind: "action", action: "fill", target: { label: "Password" }, value: `{credential: ${PASSWORD}}` },
      { id: "shown", kind: "assert", property: "visibility", operator: "visible", target: { role: "button", name: "Sign in" } },
    ],
  });
}

const open = (page: Page) => openProject(page, editor, "Customer Portal");
const needs = (page: Page, tcid: string) => caseRow(page, tcid).getByRole("button", { name: /^Needs \d values?: / });
const connect = (page: Page) => page.getByRole("dialog", { name: "Connect saved values" });
const uuidOf = (tcid: string) => store.listCases(editor.workspaceId).find((row) => row.tcid === tcid)!.uuid;

async function removeInVault(page: Page, name: string): Promise<void> {
  await openTool(page, "Saved values");
  await page.getByRole("button", { name: `Manage ${name}` }).click();
  await page.getByRole("button", { name: "Authenticate", exact: true }).click();
  await page.getByRole("button", { name: "Remove value…" }).click();
  await page.getByRole("button", { name: "Remove value", exact: true }).click();
  await expect(page.getByRole("button", { name: `Manage ${name}` })).toHaveCount(0);
}

test("removing a shared value flags every case that fills it, and one repair clears them all", async ({ page }) => {
  await saveFor(EMAIL);
  await saveFor(PASSWORD);
  const direct = addDirectCase();
  const revisions = [direct, uuidOf("ACC-001")].map((uuid) => store.history(uuid).length);
  await open(page);
  await expect(caseRow(page, "ACC-001")).toContainText("Ready");

  await removeInVault(page, "My Password");
  await goBack(page);
  for (const tcid of ["ACC-001", "ACC-002", "CUS-001", "DIR-001"]) {
    await expect(needs(page, tcid)).toHaveText("Needs 1 value");
    await expect(page.getByRole("button", { name: `Run ${tcid}`, exact: true })).toBeEnabled();
  }

  await needs(page, "ACC-001").click();
  const row = caseRow(page, "ACC-001");
  await expect(row).toContainText(VITE_URL);
  await expect(row).toContainText("Used by ACC-001, ACC-002, CUS-001, and DIR-001");
  await expect(row).not.toContainText("cred_");

  await editCase(page, "DIR-001");
  await stepRows(page).nth(1).click();
  await expect(page.locator("#case-editor")).toContainText("Password");
  await page.locator("#case-editor").getByRole("button", { name: "Connect values" }).click();
  await expect(connect(page).getByRole("button", { name: "Confirm for this site" })).toBeDisabled();
  await connect(page).getByLabel("New value for Password").fill(PRACTICE_ACCOUNT.password);
  await connect(page).getByRole("button", { name: "Confirm for this site" }).click();
  await expect(connect(page)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Connect values" })).toHaveCount(0);
  await expect(stepRows(page).nth(1)).toHaveAttribute("aria-selected", "true");
  await expect(stepRows(page).nth(1)).toBeFocused();

  await goBack(page);
  for (const tcid of ["ACC-001", "ACC-002", "CUS-001", "DIR-001"]) await expect(caseRow(page, tcid)).toContainText("Ready");
  expect([direct, uuidOf("ACC-001")].map((uuid) => store.history(uuid).length)).toEqual(revisions);
  expect(store.listRuns(uuidOf("ACC-001"))).toEqual([]);

  await runCase(page, "ACC-001");
  await expectOutcome(page, "Passed");
});

test("repairs with an existing value from the keyboard and leaves the draft, filter and selection alone", async ({ page }) => {
  await saveFor(EMAIL);
  await saveFor(PASSWORD, { reference: "cred_" + "9".repeat(32), localName: "Password" });
  await open(page);
  await page.getByRole("searchbox", { name: "Search cases" }).fill("ACC");
  await page.getByRole("checkbox", { name: "Select ACC-002", exact: true }).check();
  await expect(needs(page, "ACC-001")).toHaveText("Needs 1 value");

  await needs(page, "ACC-001").focus();
  await page.keyboard.press("Enter");
  const button = caseRow(page, "ACC-001").getByRole("button", { name: "Connect values" });
  await button.focus();
  await page.keyboard.press("Enter");
  const choice = connect(page).getByLabel("Saved value for Password");
  await expect(choice).toBeFocused();
  await expect(choice).toHaveValue("");
  await page.keyboard.press("Escape");
  await expect(connect(page)).toHaveCount(0);
  await expect(button).toBeFocused();
  await expect(needs(page, "ACC-001")).toHaveText("Needs 1 value");

  await page.keyboard.press("Enter");
  await choice.selectOption({ label: "Use Password" });
  await connect(page).getByRole("button", { name: "Confirm for this site" }).focus();
  await page.keyboard.press("Enter");
  await expect(caseRow(page, "ACC-001")).toContainText("Ready");
  await expect(page.getByRole("button", { name: "Details for ACC-001", exact: true })).toBeFocused();
  await expect(page.getByRole("searchbox", { name: "Search cases" })).toHaveValue("ACC");
  await expect(page.getByRole("checkbox", { name: "Select ACC-002", exact: true })).toBeChecked();
  const repaired = store.project(editor.workspaceId).listCredentials().filter((entry) => entry.referenceId === PASSWORD);
  expect(repaired).toHaveLength(1);
});

test("returns focus to the case row even when the refreshed list arrives after the repair closes", async ({ page }) => {
  const delayed = new Set(["value-readiness"]);
  await page.routeWebSocket(/\/ws/, (client) => {
    const server = client.connectToServer();
    server.onMessage((message) => {
      const { type } = JSON.parse(String(message)) as { type: string };
      if (delayed.has(type)) setTimeout(() => client.send(message), 500);
      else client.send(message);
    });
  });
  await saveFor(EMAIL);
  await saveFor(PASSWORD, { reference: "cred_" + "9".repeat(32), localName: "Password" });
  await open(page);
  await expect(needs(page, "ACC-001")).toHaveText("Needs 1 value");
  await expandCase(page, "ACC-001");

  await caseRow(page, "ACC-001").getByRole("button", { name: "Connect values" }).press("Enter");
  await connect(page).getByLabel("Saved value for Password").selectOption({ label: "Use Password" });
  await connect(page).getByRole("button", { name: "Confirm for this site" }).press("Enter");

  await expect(connect(page)).toHaveCount(0);
  await expect(caseRow(page, "ACC-001")).toContainText("Ready");
  await expect(page.getByRole("button", { name: "Details for ACC-001", exact: true })).toBeFocused();
});

async function pickByTyping(page: Page, form: Locator, field: string): Promise<void> {
  const choice = form.getByLabel(`Saved value for ${field}`);
  await choice.focus();
  await page.keyboard.type("Use");
  await expect(choice.locator("option:checked")).toHaveText(`Use My ${field} · LOCAL`);
}

test("keeps the saved value picked with real key presses in another environment", async ({ page }) => {
  await saveFor(EMAIL);
  await saveFor(PASSWORD);
  useEnvironment(store, editor.workspaceId, ALT_VITE_URL, { name: "SIT" });
  await open(page);
  await expandCase(page, "ACC-001");
  await caseRow(page, "ACC-001").getByRole("button", { name: "Connect values" }).click();

  await pickByTyping(page, connect(page), "Email");
  await pickByTyping(page, connect(page), "Password");
  await connect(page).getByRole("button", { name: "Confirm for this site" }).click();
  await expect(connect(page)).toHaveCount(0);
  await expect(caseRow(page, "ACC-001")).toContainText("Ready");
});

test("runs in another environment after picking saved values with real key presses", async ({ page }) => {
  await saveFor(EMAIL);
  await saveFor(PASSWORD);
  useEnvironment(store, editor.workspaceId, ALT_VITE_URL, { name: "SIT" });
  await open(page);
  await runCase(page, "ACC-001");
  await pickByTyping(page, neededValues(page), "Email");
  await pickByTyping(page, neededValues(page), "Password");
  await neededValues(page).getByRole("button", { name: "Continue run" }).click();
  await expectOutcome(page, "Passed");
});

test("names the other site a value was saved for before filling it here", async ({ page }) => {
  await saveFor(EMAIL, { site: ALT_VITE_URL });
  await saveFor(PASSWORD, { site: ALT_VITE_URL });
  await open(page);
  await expect(needs(page, "ACC-001")).toHaveText("Needs 2 values");
  await expandCase(page, "ACC-001");
  await expect(caseRow(page, "ACC-001")).toContainText("Login needs Email and Password");
  await caseRow(page, "ACC-001").getByRole("button", { name: "Connect values" }).click();
  await connect(page).getByLabel("Saved value for Email").selectOption({ label: `Use My Email · ${ALT_VITE_URL}` });
  await expect(connect(page)).toContainText(`My Email was saved for ${ALT_VITE_URL}. Confirming lets Atomy fill it on ${VITE_URL} too.`);
  await connect(page).getByRole("button", { name: "Confirm for this site" }).click();
  await expect(connect(page)).toHaveCount(0);
  await expect(needs(page, "ACC-001")).toHaveText("Needs 1 value");
  const sites = store.project(editor.workspaceId).listCredentials().filter((entry) => entry.referenceId === EMAIL).map((entry) => entry.site);
  expect(sites.sort()).toEqual([VITE_URL, ALT_VITE_URL].sort());
});

test("tells a locked or unreachable vault apart from a missing value", async ({ page }) => {
  const secrets = new UnreachableStore();
  secrets.reachable = true;
  await restartWith(secrets);
  await saveFor(EMAIL);
  await saveFor(PASSWORD);
  secrets.reachable = false;
  await open(page);
  const unavailable = caseRow(page, "ACC-001").getByRole("button", { name: "Values unavailable: ACC-001" });
  await expect(unavailable).toBeVisible();
  await unavailable.click();
  secrets.reachable = true;
  await caseRow(page, "ACC-001").getByRole("button", { name: "Check again" }).click();
  await expect(caseRow(page, "ACC-001")).toContainText("Ready");

  const lockable = new FakeProtectedStore();
  await restartWith(lockable);
  await saveFor(EMAIL);
  lockable.lock();
  await open(page);
  await caseRow(page, "ACC-001").getByRole("button", { name: /^(Values locked|Needs \d values?): ACC-001$/ }).click();
  await expect(caseRow(page, "ACC-001")).toContainText("Your keychain is locked");
  await caseRow(page, "ACC-001").getByRole("button", { name: "Unlock" }).click();
  await expect(caseRow(page, "ACC-001")).not.toContainText("Your keychain is locked");
});

test("reviews every value a run needs together, continues once and does not ask again", async ({ page }) => {
  await saveFor(EMAIL, { reference: "cred_" + "8".repeat(32) });
  await open(page);
  await runCase(page, "ACC-001");
  const panel = neededValues(page);
  await expect(panel.getByRole("button", { name: "Continue run" })).toBeDisabled();
  await panel.getByLabel("Saved value for Email").selectOption({ label: "Use My Email" });
  await expect(panel.getByRole("button", { name: "Continue run" })).toBeDisabled();
  await panel.getByLabel("New value for Password").fill(PRACTICE_ACCOUNT.password);
  await panel.getByRole("button", { name: "Continue run" }).click();
  await expectOutcome(page, "Passed");
  expect(store.listRuns(uuidOf("ACC-001"))).toHaveLength(1);
  await page.getByRole("button", { name: "Run again" }).click();
  await expect.poll(() => store.listRuns(uuidOf("ACC-001")).length, { timeout: 30_000 }).toBe(2);
  await expect(panel).toHaveCount(0);
});

test("ignores disabled fills and never lends a value to another project", async ({ page }) => {
  const direct = addDirectCase();
  const active = store.readActive(direct)!;
  store.saveSnapshot(direct, {
    ...active, revisionId: randomUUID(),
    sections: active.sections.map((section) => ({ ...section, steps: section.steps.map((step) => ({ ...step, enabled: step.id !== "secret" })) })),
  }, { expectedActiveRevisionId: active.revisionId });
  const other = store.createWorkspace("Elsewhere").id;
  await editor.secrets.write("other", "unused-value");
  useEnvironment(store, other, VITE_URL);
  connectValue(store.project(other), PASSWORD_REFERENCE, "Other project password", "other");

  await open(page);
  await expect(caseRow(page, "DIR-001")).toContainText("Ready");
  await expect(needs(page, "ACC-001")).toHaveText("Needs 2 values");
  await expandCase(page, "ACC-001");
  await caseRow(page, "ACC-001").getByRole("button", { name: "Connect values" }).click();
  await expect(connect(page)).not.toContainText("Other project password");
});

test("keeps a long title and its notice readable in a library of 100 cases", async ({ page }) => {
  const title = `Reach the account page ${"through every step of a very long description ".repeat(4)}`.trim();
  for (let index = 1; index <= 97; index += 1) {
    const tcid = `BIG-${String(index).padStart(3, "0")}`;
    seedCase(editor, {
      tcid,
      credentials: [PASSWORD_REFERENCE],
      name: index === 97 ? title : `Case ${index}`,
      steps: [
        { id: "open", kind: "action", action: "goto", value: `${VITE_URL}/login` },
        { id: "secret", kind: "action", action: "fill", target: { label: "Password" }, value: `{credential: ${PASSWORD}}` },
      ],
    });
  }
  await open(page);
  await page.setViewportSize({ width: 760, height: 720 });
  await expect(needs(page, "BIG-097")).toHaveText("Needs 1 value");
  await needs(page, "BIG-097").click();
  await expect(caseRow(page, "BIG-097").getByRole("button", { name: "Connect values" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});
