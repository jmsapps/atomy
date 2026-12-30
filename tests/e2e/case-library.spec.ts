import { expect, test, type Locator, type Page } from "@playwright/test";
import WebSocket from "ws";
import { WorkspaceStore } from "@atomy/backend";
import type { Step } from "@atomy/core";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openAt, saveStep, startEditor, type RunningEditor } from "../support/editor.js";
import {
  caseRow,
  chooseFromMenu,
  editCaseDetails,
  expandCase,
  expectOutcome,
  goBack,
  openProject,
  runCase,
  saveCase,
  seedCase,
  showCollection,
} from "../support/manager.js";
import { VITE_URL } from "../support/practice.js";

const OPEN: Step = { id: "open", kind: "action", enabled: true, action: "goto", value: `${VITE_URL}/login` };
const SHOWN: Step = { id: "shown", kind: "assert", enabled: true, property: "visibility", operator: "visible", target: { role: "button", name: "Sign in" } };
const PASSING = [OPEN, SHOWN];

let editor: RunningEditor;
let root: string;
let file: string;
let store: WorkspaceStore;

function seedNamed(cases: Record<string, string>): void {
  for (const [tcid, name] of Object.entries(cases)) seedCase(editor, { tcid, name, steps: PASSING });
}

function group(page: Page, name: string): Locator {
  return page.getByRole("region", { name, exact: true });
}

function selectionBar(page: Page): Locator {
  return page.getByRole("region", { name: "Selected cases" });
}

function select(page: Page, tcid: string): Locator {
  return page.getByRole("checkbox", { name: `Select ${tcid}`, exact: true });
}

function search(page: Page): Locator {
  return page.getByRole("searchbox", { name: "Search cases" });
}

async function openFromRow(page: Page, tcid: string, name: "Revisions" | "Run history"): Promise<void> {
  const row = await expandCase(page, tcid);
  await row.getByRole("button", { name, exact: true }).click();
  await expect(page.getByRole("heading", { name, exact: true })).toBeVisible();
}

async function saveSelectionAs(page: Page, name: string): Promise<void> {
  await selectionBar(page).getByRole("button", { name: "Save as suite" }).click();
  const dialog = page.getByRole("dialog", { name: "Save as suite" });
  await dialog.getByLabel("Suite name").fill(name);
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog).toHaveCount(0);
}

async function batchFinished(count: number): Promise<void> {
  await expect
    .poll(() => store.listBatches(editor.workspaceId, editor.environmentId).filter((batch) => batch.status === "finished").length, { timeout: 40_000 })
    .toBe(count);
}

function commandsSent(page: Page): string[] {
  const sent: string[] = [];
  page.on("websocket", (socket) =>
    socket.on("framesent", ({ payload }) => {
      sent.push((JSON.parse(payload.toString()) as { body: { type: string } }).body.type);
    }),
  );
  return sent;
}

test.beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "atomy-library-"));
  file = join(root, "workspace.sqlite");
  store = new WorkspaceStore(file);
  editor = await startEditor({ store });
});

test.afterEach(async () => {
  await editor?.stop();
  store.close();
  rmSync(root, { recursive: true, force: true });
});

test("rejects stale case commands after another editor switches project", async () => {
  const local = store.createCase(editor.workspaceId, "SAME", "First project");
  const definition = { schemaVersion: 1 as const, kind: "case" as const, uuid: local, id: "SAME", name: "First project", revisionId: randomUUID(), sections: [] };
  const saved = store.saveSnapshot(local, definition);
  const other = store.createWorkspace("Second project").id;
  const second = store.createCase(other, "SAME", "Second project");
  const connect = async () => {
    const socket = new WebSocket(`ws://127.0.0.1:${editor.port}/ws`, {
      headers: { cookie: editor.cookie, origin: `http://127.0.0.1:${editor.port}` },
    });
    await new Promise<void>((resolve, reject) => {
      socket.once("open", resolve);
      socket.once("error", reject);
    });
    return socket;
  };
  const first = await connect();
  const switching = await connect();
  let sequence = 0;
  const send = (socket: WebSocket, body: object) => new Promise<boolean>((resolve) => {
    const id = String(++sequence);
    const receive = (raw: WebSocket.RawData) => {
      const event = JSON.parse(raw.toString());
      if (event.type === "ack" && event.id === id) {
        socket.off("message", receive);
        resolve(event.ok);
      }
    };
    socket.on("message", receive);
    socket.send(JSON.stringify({ id, body }));
  });
  try {
    expect(await send(first, { type: "open-case", caseUuid: local })).toBe(true);
    expect(await send(switching, { type: "switch-project", projectId: other })).toBe(true);
    expect(await send(first, { type: "open-case", caseUuid: local })).toBe(false);
    expect(await send(first, { type: "archive-case", caseUuid: local, archived: true })).toBe(false);
    expect(await send(first, { type: "save-draft", caseUuid: local, payload: "{}", baseRevisionId: null })).toBe(false);
    expect(await send(first, { type: "save-case", caseUuid: local, expectedActiveRevisionId: saved.revisionId, definition: { ...definition, name: "Foreign edit" } })).toBe(false);
    expect(await send(first, { type: "restore-revision", caseUuid: local, revisionId: saved.revisionId })).toBe(false);
    expect(await send(first, { type: "run-case", caseUuid: local })).toBe(false);
    expect(store.history(local)).toHaveLength(1);
    expect(store.getCase(local)?.archived).toBe(false);
    expect(store.readDraft(local)).toBeNull();
    expect(await send(switching, { type: "open-case", caseUuid: second })).toBe(true);
  } finally {
    first.close();
    switching.close();
  }
});

test.describe("library and case identity (ST-6.3, ST-6.4)", () => {
  test("searches, filters and reopens a case", async ({ page }) => {
    seedNamed({ "LOGIN-001": "Successful login", "LOGIN-002": "Rejected login", "CUST-001": "Edit a customer" });
    await openProject(page, editor);
    await expect(page.getByRole("tab", { name: "Cases 3" })).toBeVisible();
    await expect(group(page, "Ungrouped")).toContainText("3 cases");

    await search(page).fill("LOGIN");
    await expect(group(page, "Ungrouped")).toContainText("2 cases");
    await expect(caseRow(page, "CUST-001")).toHaveCount(0);

    await search(page).fill("customer");
    await expect(caseRow(page, "CUST-001")).toBeVisible();
    await expect(caseRow(page, "LOGIN-001")).toHaveCount(0);

    await search(page).fill("no-such-case");
    await expect(page.locator("#cases-no-match")).toContainText("No cases match");
    await page.getByRole("button", { name: "Clear the search" }).click();

    await editCaseDetails(page, "LOGIN-001");
    await expect(page.getByLabel("Case title")).toHaveValue("Successful login");
    await expect(page.locator("#open-case-id")).toContainText("LOGIN-001");
  });

  test("refuses an archived case's ID in the browser and keeps what was typed", async ({ page }) => {
    seedNamed({ "LOGIN-001": "Successful login" });
    await openProject(page, editor);
    await (await expandCase(page, "LOGIN-001")).getByRole("button", { name: "Archive" }).click();
    await expect(caseRow(page, "LOGIN-001")).toHaveCount(0);

    await openAt(editor, `${VITE_URL}/login`);
    const { panel } = editor;
    await panel.press("Record");
    await panel.waitForButton("Stop", "strip");
    await editor.controller.page!.getByRole("button", { name: "Show recovery options" }).click();
    await saveStep(editor, { instruction: "Show the recovery options." });
    await panel.press("Stop");
    await panel.fill("Case name", "Another login");
    await panel.fill("Case ID", "LOGIN-001");
    await panel.waitForText("LOGIN-001 is in use.");
    const review = await panel.read();
    expect(review.buttons.find((button) => button.name === "Save")?.disabled).toBe(true);
    expect(await panel.value("Case name")).toBe("Another login");
    expect(await panel.value("Case ID")).toBe("LOGIN-001");

    await page.getByRole("button", { name: "Show 1 archived case" }).click();
    await (await expandCase(page, "LOGIN-001")).getByRole("button", { name: "Unarchive" }).click();
    await expect(caseRow(page, "LOGIN-001")).toContainText("Ready · v1");
    expect(store.listCases(editor.workspaceId, {}).map((row) => row.tcid)).toEqual(["LOGIN-001"]);
  });

  test("duplicates a case under a new ID at v1, leaving the source intact", async ({ page }) => {
    seedNamed({ "LOGIN-001": "Successful login" });
    await openProject(page, editor);
    await editCaseDetails(page, "LOGIN-001");
    await page.getByLabel("Case title").fill("Successful sign in");
    await saveCase(page);
    await goBack(page);
    const source = caseRow(page, "LOGIN-001");
    await expect(source).toContainText("v2");

    await source.getByRole("button", { name: "Duplicate" }).click();
    const copy = caseRow(page, "LOGIN-001-COPY");
    await expect(copy).toContainText("Ready · v1");
    await expect(copy).toContainText("Successful sign in (copy)");
    await expect(source).toContainText("Ready · v2");
    await expect(source).toContainText("Successful sign in");

    await source.getByRole("button", { name: "Duplicate" }).click();
    await expect(caseRow(page, "LOGIN-001-COPY-2")).toBeVisible();
    expect(new Set(store.listCases(editor.workspaceId, {}).map((row) => row.uuid)).size).toBe(3);
  });
});

test.describe("revisions, drafts and stale writes (ST-6.5, ST-6.6, ST-6.7)", () => {
  test("saves through v4, restores v2 as v5 and keeps every snapshot readable (AT-17)", async ({ page }) => {
    const uuid = seedCase(editor, { tcid: "LOGIN-001", name: "First pass", steps: PASSING });
    await openProject(page, editor);
    await editCaseDetails(page, "LOGIN-001");
    for (const [index, title] of ["Second pass", "Third pass", "Fourth pass"].entries()) {
      await page.getByLabel("Case title").fill(title);
      await saveCase(page);
      await expect(page.locator("#open-case-id")).toContainText(`v${index + 2}`);
    }
    await goBack(page);

    await openFromRow(page, "LOGIN-001", "Revisions");
    const revisions = page.getByRole("list", { name: "Saved revisions" }).getByRole("listitem");
    await expect(revisions).toHaveCount(4);
    const revision = (label: string) => revisions.filter({ has: page.getByText(label, { exact: true }) });
    await expect(revision("v4")).toContainText(/current/i);

    await revision("v2").getByRole("button").click();
    await expect.soft(revisions).toHaveCount(5);
    await expect.soft(revision("v5")).toContainText(/current/i);
    await expect.soft(revision("v4")).not.toContainText(/current/i);

    await goBack(page);
    await editCaseDetails(page, "LOGIN-001");
    await expect(page.getByLabel("Case title")).toHaveValue("Second pass");
    expect(store.history(uuid).map(({ revisionId }) => store.readRevision(revisionId)?.name)).toEqual([
      "First pass", "Second pass", "Third pass", "Fourth pass", "Second pass",
    ]);
  });

  async function leaveADraft(page: Page): Promise<string> {
    const uuid = seedCase(editor, { tcid: "LOGIN-001", name: "published", steps: PASSING });
    await openProject(page, editor);
    await editCaseDetails(page, "LOGIN-001");
    await page.getByLabel("Case title").fill("work in progress");
    await goBack(page);
    await expect(caseRow(page, "LOGIN-001")).toContainText("Unsaved edits");
    expect(store.readActive(uuid)?.name).toBe("published");

    await editor.stop();
    editor = await startEditor({ store });
    await openProject(page, editor);
    await expandCase(page, "LOGIN-001");
    await page.getByRole("button", { name: "Edit LOGIN-001" }).click();
    await expect(page.locator("#draft-recovery")).toBeVisible();
    return uuid;
  }

  test("recovers an autosaved draft after the editor restarts", async ({ page }) => {
    const uuid = await leaveADraft(page);
    await page.getByRole("button", { name: "Continue editing" }).click();
    await expect(page.getByLabel("Case title")).toHaveValue("work in progress");
    await expect(page.locator("#draft-recovery")).toHaveCount(0);
    await expect(page.locator("#unsaved-state")).toBeVisible();
    expect(store.history(uuid)).toHaveLength(1);
  });

  test("discards a draft and leaves the active content unchanged", async ({ page }) => {
    const uuid = await leaveADraft(page);
    await page.getByRole("button", { name: "Discard edits" }).click();
    await expect(page.locator("#draft-recovery")).toHaveCount(0);
    await page.getByRole("button", { name: "Case details" }).click();
    await expect(page.getByLabel("Case title")).toHaveValue("published");
    await goBack(page);
    await expect(caseRow(page, "LOGIN-001")).toContainText("Ready · v1");
    await expect(caseRow(page, "LOGIN-001")).not.toContainText("Unsaved edits");
    expect(store.readDraft(uuid)).toBeNull();
  });

  test("discards changes from the editor after asking, without reloading", async ({ page }) => {
    const uuid = seedCase(editor, { tcid: "LOGIN-001", name: "published", steps: PASSING });
    await openProject(page, editor);
    await editCaseDetails(page, "LOGIN-001");
    const discard = page.locator("#discard-changes");
    const dialog = page.getByRole("dialog", { name: "Discard your changes?" });
    await expect(discard).toHaveCount(0);
    await page.getByLabel("Case title").fill("second thoughts");
    await expect.poll(() => store.readDraft(uuid)?.payload ?? "").toContain("second thoughts");

    await discard.click();
    await dialog.getByRole("button", { name: "Keep editing" }).click();
    await expect(page.getByLabel("Case title")).toHaveValue("second thoughts");

    await page.getByLabel("Case title").fill("typed just before");
    await discard.click();
    await dialog.getByRole("button", { name: "Discard changes" }).click();
    await expect(page.locator("#unsaved-state")).toHaveCount(0);
    await expect(discard).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Undo", exact: true })).toBeDisabled();
    await expect(page.locator("#case-editor h1")).toBeFocused();
    await page.getByRole("button", { name: "Case details" }).click();
    await expect(page.getByLabel("Case title")).toHaveValue("published");
    await page.waitForTimeout(1800);
    expect(store.readDraft(uuid)).toBeNull();
    expect(store.history(uuid)).toHaveLength(1);
  });

  test("keeps a draft without leaving the editor", async ({ page }) => {
    const uuid = seedCase(editor, { tcid: "LOGIN-001", name: "published", steps: PASSING });
    await openProject(page, editor);
    await editCaseDetails(page, "LOGIN-001");
    await page.getByLabel("Case title").fill("still typing");
    await expect.poll(() => store.readDraft(uuid)?.payload ?? "").toContain("still typing");
    expect(store.history(uuid)).toHaveLength(1);
  });

  test("blocks a stale save from a second window and keeps the losing draft (AT-17)", async ({ page, context }) => {
    const uuid = seedCase(editor, { tcid: "LOGIN-001", name: "v1", steps: PASSING });
    await openProject(page, editor);
    await editCaseDetails(page, "LOGIN-001");
    const second = await context.newPage();
    await openProject(second, editor);
    await editCaseDetails(second, "LOGIN-001");

    await page.getByLabel("Case title").fill("window one");
    await saveCase(page);

    await second.getByLabel("Case title").fill("window two");
    await second.locator("#save-case").click();
    await expect(second.getByRole("alert")).toContainText("changed since this draft was opened");
    await expect(second.getByLabel("Case title")).toHaveValue("window two");
    await expect.poll(() => store.readDraft(uuid)?.payload ?? "").toContain("window two");
    await second.close();

    expect(store.history(uuid)).toHaveLength(2);
    expect(store.readActive(uuid)?.name).toBe("window one");
  });
});

test.describe("projects and groups in the manager (ST-4.2, ST-25.1)", () => {
  test("keeps two projects with the same case IDs apart through Back and reopen", async ({ page }) => {
    const first = seedCase(editor, { tcid: "0007", name: "The first seven", steps: PASSING });
    await openProject(page, editor);
    expect(editor.controller.page).toBeNull();
    await select(page, "0007").check();
    await goBack(page);

    await page.getByRole("button", { name: "New project" }).click();
    await page.getByLabel("Project name").fill("Second project");
    await page.keyboard.press("Enter");
    await expect(page.getByRole("heading", { name: "Second project", level: 1 })).toBeVisible();
    await expect(page.getByText("No cases yet")).toBeVisible();

    const workspaceId = store.listWorkspaces().find((project) => project.name === "Second project")!.id;
    const second = seedCase({ ...editor, workspaceId }, { tcid: "0007", name: "The second seven", steps: PASSING });
    await goBack(page);
    const projects = page.getByRole("list", { name: "Projects" }).getByRole("listitem");
    await expect(projects).toHaveCount(2);

    await page.getByRole("button", { name: "Open Second project" }).click();
    await expect(caseRow(page, "0007")).toContainText("The second seven");
    await expect(select(page, "0007")).not.toBeChecked();
    await editCaseDetails(page, "0007");
    await page.getByLabel("Case title").fill("The second seven, revised");
    await saveCase(page);
    await goBack(page);
    await expect(caseRow(page, "0007")).toContainText("The second seven, revised");
    await goBack(page);

    await page.getByRole("button", { name: "Open Practice" }).click();
    await expect(caseRow(page, "0007")).toHaveCount(1);
    await expect(caseRow(page, "0007")).toContainText("The first seven");
    await expect(page.getByText("The second seven")).toHaveCount(0);

    await goBack(page);
    await page.reload();
    await page.getByRole("button", { name: "Open Second project" }).click();
    await expect(caseRow(page, "0007")).toContainText("The second seven, revised");
    expect(store.readActive(first)?.name).toBe("The first seven");
    expect(store.readActive(second)?.name).toBe("The second seven, revised");
    expect(store.history(first)).toHaveLength(1);
  });

  test("moves cases into a group and removes it to a chosen destination", async ({ page }) => {
    const moved = seedCase(editor, { tcid: "ACC-001", name: "Check account types", steps: PASSING });
    await openProject(page, editor);
    for (const name of ["Accounts", "Customers"]) {
      await page.getByRole("button", { name: "New group" }).click();
      await page.getByLabel("Group name").fill(name);
      await page.getByRole("button", { name: "Create group" }).click();
      await expect(group(page, name)).toContainText("0 cases");
    }
    await expect(group(page, "Ungrouped")).toContainText("1 case");
    const revisionsBefore = store.history(moved);

    await (await expandCase(page, "ACC-001")).getByRole("button", { name: "Move to group" }).click();
    await page.getByRole("dialog").getByLabel("Group").selectOption("Accounts");
    await page.getByRole("dialog").getByRole("button", { name: "Move", exact: true }).click();
    await expect(group(page, "Accounts")).toContainText("ACC-001");
    await expect(group(page, "Ungrouped")).toHaveCount(0);

    await chooseFromMenu(page, "Edit group Accounts", "Remove group");
    const removal = page.getByRole("dialog", { name: "Remove Accounts?" });
    await expect(removal).toContainText("1 case will move.");
    await removal.getByLabel("Move them to").selectOption("Customers");
    await removal.getByRole("button", { name: "Remove group" }).click();
    await expect(group(page, "Customers")).toContainText("ACC-001");
    await expect(group(page, "Accounts")).toHaveCount(0);

    const customers = store.listGroups(editor.workspaceId).find((entry) => entry.name === "Customers")!;
    expect(store.project(editor.workspaceId).groupOf(moved)).toBe(customers.id);
    expect(store.history(moved)).toEqual(revisionsBefore);
  });

  test("reorders cases inside their group and keeps the order after a reload", async ({ page }) => {
    for (const tcid of ["ACC-001", "ACC-002", "ACC-003"]) seedCase(editor, { tcid, name: tcid, steps: PASSING });
    await openProject(page, editor);
    const ids = group(page, "Ungrouped").locator(".case .id");

    const last = await expandCase(page, "ACC-003");
    await expect(last.getByRole("button", { name: "Move down" })).toBeDisabled();
    await last.getByRole("button", { name: "Move up" }).click();
    await expect(ids).toHaveText(["ACC-001", "ACC-003", "ACC-002"]);
    await last.getByRole("button", { name: "Move up" }).click();
    await expect(ids).toHaveText(["ACC-003", "ACC-001", "ACC-002"]);
    await expect(last.getByRole("button", { name: "Move up" })).toBeDisabled();

    await page.reload();
    await expect(ids).toHaveText(["ACC-003", "ACC-001", "ACC-002"]);
  });

  test("creates a group while moving a case into it", async ({ page }) => {
    const moved = seedCase(editor, { tcid: "ACC-001", name: "Check account types", steps: PASSING });
    store.createGroup(editor.workspaceId, "Customers");
    await openProject(page, editor);

    await (await expandCase(page, "ACC-001")).getByRole("button", { name: "Move to group" }).click();
    const dialog = page.getByRole("dialog", { name: "Move ACC-001" });
    const move = dialog.getByRole("button", { name: "Move", exact: true });
    await dialog.getByRole("combobox", { name: "Group" }).selectOption("New group");
    const name = dialog.getByRole("textbox", { name: "New group" });
    await expect(name).toBeFocused();
    await expect(move).toBeDisabled();

    await name.fill("Customers");
    await move.click();
    await expect(dialog.getByRole("alert")).toContainText("Customers");
    expect(store.project(editor.workspaceId).groupOf(moved)).toBeNull();

    await name.fill("Accounts");
    await name.press("Enter");
    await expect(dialog).toHaveCount(0);
    await expect(group(page, "Accounts")).toContainText("ACC-001");
  });

  test("keeps the project and the draft when a switch is refused mid-recording", async ({ page }) => {
    const uuid = seedCase(editor, { tcid: "ACC-001", name: "Check account types", steps: PASSING });
    store.createWorkspace("Second");
    await openProject(page, editor);
    await editCaseDetails(page, "ACC-001");
    await page.getByLabel("Case title").fill("Halfway through");
    await goBack(page);
    await openAt(editor, `${VITE_URL}/login`);
    await editor.recorder.start(editor.controller.page!);

    await goBack(page);
    await page.getByRole("button", { name: "Open Second" }).click();
    await expect(page.getByRole("alert")).toContainText("Finish or cancel the recording before switching project.");
    await expect(page.getByRole("heading", { name: "Projects", level: 1 })).toBeVisible();
    expect(editor.recorder.mode).toBe("recording");

    await page.getByRole("button", { name: "Open Practice" }).click();
    await expect(caseRow(page, "ACC-001")).toContainText("Unsaved edits");
    expect(store.readDraft(uuid)?.payload).toContain("Halfway through");

    await editor.recorder.cancel(editor.controller.page!);
    await goBack(page);
    await page.getByRole("button", { name: "Open Second" }).click();
    await expect(page.getByRole("heading", { name: "Second", level: 1 })).toBeVisible();
    await expect(caseRow(page, "ACC-001")).toHaveCount(0);
  });
});

test.describe("a hundred cases by keyboard and pointer (ST-25.2)", () => {
  const TCIDS = Array.from({ length: 100 }, (_, index) => `CASE-${String(index + 1).padStart(3, "0")}`);
  const LAST = TCIDS.at(-1)!;

  test.beforeEach(async ({ page }) => {
    const groups = ["Accounts", "Billing", "Customers", "Reports"].map((name) => store.createGroup(editor.workspaceId, name));
    for (const [index, tcid] of TCIDS.entries()) {
      seedCase(editor, { tcid, name: `Scenario ${index + 1}`, steps: PASSING, groupId: groups[Math.floor(index / 25)]! });
    }
    await page.setViewportSize({ width: 1280, height: 720 });
    await openProject(page, editor);
    await expect(page.locator("[data-case]")).toHaveCount(100);
  });

  async function expectClearOfTheBar(page: Page, tcid: string): Promise<void> {
    const spaceAroundRow = async (): Promise<number> => {
      const row = (await caseRow(page, tcid).boundingBox())!;
      const bar = (await selectionBar(page).boundingBox())!;
      return Math.min(row.y, bar.y - (row.y + row.height));
    };
    await expect
      .configure({ soft: true })
      .poll(spaceAroundRow, { message: `${tcid} is clear of the selection bar` })
      .toBeGreaterThanOrEqual(0);
  }

  test("arrow keys stay in their column from the first row to the last", async ({ page }) => {
    for (const label of ["Select", "Run", "Details for"]) {
      const inRow = (tcid: string) => page.getByLabel(`${label} ${tcid}`, { exact: true });
      await inRow(TCIDS[0]!).focus();
      for (let row = 1; row < 100; row += 1) await page.keyboard.press("ArrowDown");
      await expect(inRow(LAST)).toBeFocused();
      await expect(inRow(LAST)).toBeInViewport();
      await page.keyboard.press("ArrowDown");
      await expect(inRow(LAST)).toBeFocused();
      await page.keyboard.press("ArrowUp");
      await expect(inRow("CASE-099")).toBeFocused();
    }
    await expect(selectionBar(page)).toHaveCount(0);
  });

  test("ticks, expands, runs and returns by keyboard alone", async ({ page }) => {
    const sent = commandsSent(page);
    await goBack(page);
    await page.reload();
    await page.getByRole("button", { name: "Open Practice" }).focus();
    await page.keyboard.press("Enter");
    await select(page, "CASE-098").focus();
    await page.keyboard.press("Space");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await expect(select(page, LAST)).toBeFocused();
    await expectClearOfTheBar(page, LAST);
    await page.keyboard.press("Space");
    await expect(selectionBar(page).getByRole("status")).toHaveText("2 selected");

    const details = page.getByRole("button", { name: `Details for ${LAST}` });
    await details.focus();
    await page.keyboard.press("Enter");
    await expect(details).toHaveAttribute("aria-expanded", "true");
    await expectClearOfTheBar(page, LAST);

    const run = page.getByRole("button", { name: `Run ${LAST}`, exact: true });
    await run.focus();
    const scroll = await page.evaluate(() => window.scrollY);
    expect(scroll).toBeGreaterThan(0);
    await page.keyboard.press("Enter");
    await expectOutcome(page, "Passed");
    await page.getByRole("button", { name: "Back to cases" }).focus();
    await page.keyboard.press("Enter");
    await expect(run).toBeFocused();
    expect(await page.evaluate(() => window.scrollY)).toBe(scroll);
    await expect(selectionBar(page).getByRole("status")).toHaveText("2 selected");
    expect(sent.filter((type) => type === "run-case")).toHaveLength(1);
  });

  test("the pointer reaches the last row, and Back restores focus and scroll", async ({ page }) => {
    await select(page, TCIDS[0]!).check();
    await page.mouse.move(640, 400);
    await expect(async () => {
      await page.mouse.wheel(0, 4000);
      expect(
        await page.evaluate(() => window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 1),
      ).toBe(true);
    }).toPass();
    await expectClearOfTheBar(page, LAST);
    await page.getByRole("button", { name: `Details for ${LAST}` }).click();
    await expect(select(page, LAST)).not.toBeChecked();

    for (const [control, back] of [
      [`Edit ${LAST}`, "#case-editor"],
      ["Revisions", "[aria-label='Saved revisions']"],
      ["Run history", "#history-filters"],
    ] as const) {
      const button = caseRow(page, LAST).getByRole("button", { name: control, exact: true });
      await button.scrollIntoViewIfNeeded();
      const scroll = await page.evaluate(() => window.scrollY);
      expect(scroll).toBeGreaterThan(0);
      await button.click();
      await expect(page.locator(back)).toBeVisible();
      await goBack(page);
      await expect.soft(button).toBeFocused();
      expect(await page.evaluate(() => window.scrollY)).toBe(scroll);
    }
    await expect(selectionBar(page).getByRole("status")).toHaveText("1 selected");
  });
});

test.describe("running and selecting from rows (ST-25.2, PROJ-02)", () => {
  test("expanding or running a row never ticks it, and each Run starts one run", async ({ page }) => {
    const sent = commandsSent(page);
    const uuid = seedCase(editor, { tcid: "LOGIN-001", name: "Successful login", steps: PASSING });
    await openProject(page, editor);
    await expandCase(page, "LOGIN-001");
    await expect(select(page, "LOGIN-001")).not.toBeChecked();

    await runCase(page, "LOGIN-001");
    await expectOutcome(page, "Passed");
    expect(store.listRuns(uuid)).toHaveLength(1);
    expect(sent.filter((type) => type === "run-case")).toHaveLength(1);
    await goBack(page);
    await expect(select(page, "LOGIN-001")).not.toBeChecked();
    await expect(selectionBar(page)).toHaveCount(0);
    await expect(caseRow(page, "LOGIN-001")).toContainText("Passed");

    const [before] = store.listRuns(uuid);
    await runCase(page, "LOGIN-001");
    await expectOutcome(page, "Passed");
    expect(store.listRuns(uuid)).toHaveLength(2);
    expect(store.listRuns(uuid).at(-1)).toEqual(before);
    expect(sent.filter((type) => type === "run-case")).toHaveLength(2);
  });

  test("a double-clicked Run starts one run and can still be cancelled", async ({ page }) => {
    const never = { ...SHOWN, target: { role: "heading", name: "Never shown" } };
    const uuid = seedCase(editor, { tcid: "SLOW-001", name: "Slow check", steps: [OPEN, never] });
    await openProject(page, editor);
    await page.getByRole("button", { name: "Run SLOW-001" }).dblclick();
    await expect(page.locator("#run-outcome")).toContainText("Running step");
    await expect(page.getByRole("alert")).toHaveCount(0);
    await page.getByRole("button", { name: "Cancel run" }).click();
    await expectOutcome(page, "Cancelled");
    expect(store.listRuns(uuid)).toHaveLength(1);
  });

  test("the bar keeps its members across filters, then runs them and clears", async ({ page }) => {
    seedNamed({ "CUST-001": "Edit a customer", "LOGIN-001": "Successful login", "LOGIN-002": "Rejected login" });
    await openProject(page, editor);
    const bar = selectionBar(page);
    await expect(bar).toHaveCount(0);
    await select(page, "LOGIN-002").check();
    await select(page, "CUST-001").check();
    await expect(bar.getByRole("status")).toHaveText("2 selected");

    await search(page).fill("LOGIN");
    await expect(bar.getByRole("status")).toHaveText("2 selected · 1 hidden");
    await search(page).fill("nothing matches");
    await expect(bar.getByRole("status")).toHaveText("2 selected · 2 hidden");

    await bar.getByRole("button", { name: "Review selection" }).click();
    const review = page.getByRole("dialog", { name: "Review selection" });
    await expect(review).toContainText("2 cases");
    await expect(review.getByRole("listitem")).toHaveCount(2);
    await expect(review).toContainText("CUST-001");
    await expect(review).toContainText("LOGIN-002");
    await review.getByRole("button", { name: "Back" }).click();
    await expect.soft(bar.getByRole("button", { name: "Review selection" })).toBeFocused();
    expect(store.listBatches(editor.workspaceId, editor.environmentId)).toHaveLength(0);

    await bar.getByRole("button", { name: "Run selected" }).click();
    const rows = page.getByRole("table", { name: "Batch rows" }).getByRole("row");
    await expect(rows).toHaveCount(3);
    await batchFinished(1);
    expect(store.listBatches(editor.workspaceId, editor.environmentId)).toHaveLength(1);
    expect(store.listBatches(editor.workspaceId, editor.environmentId)[0]!.rows.map((row) => row.run?.outcome)).toEqual(["passed", "passed"]);

    await goBack(page);
    await expect(search(page)).toHaveValue("nothing matches");
    await expect(bar.getByRole("status")).toHaveText("2 selected · 2 hidden");
    await search(page).fill("");
    await expect(select(page, "LOGIN-002")).toBeChecked();
    await expect(select(page, "LOGIN-001")).not.toBeChecked();
    await bar.getByRole("button", { name: "Clear" }).click();
    await expect(bar).toHaveCount(0);
    await expect(select(page, "CUST-001")).not.toBeChecked();
  });

  test("a suite keeps the order cases were ticked and leaves them ticked", async ({ page }) => {
    seedNamed({ "A-001": "First listed", "B-001": "Second listed", "C-001": "Third listed" });
    await openProject(page, editor);
    for (const tcid of ["C-001", "A-001", "B-001"]) await select(page, tcid).check();
    await selectionBar(page).getByRole("button", { name: "Save as suite" }).click();
    await expect(page.getByRole("list", { name: "Cases in this suite" }).getByRole("listitem")).toHaveText([
      /C-001/, /A-001/, /B-001/,
    ]);
    await page.keyboard.press("Escape");
    await saveSelectionAs(page, "Ordered");
    await expect(selectionBar(page).getByRole("status")).toHaveText("3 selected");
    for (const tcid of ["A-001", "B-001", "C-001"]) await expect(select(page, tcid)).toBeChecked();

    const [suite] = store.listCases(editor.workspaceId, { kind: "suite" });
    const tcidOf = (uuid: string) => store.getCase(uuid)!.tcid;
    expect(store.readActiveSuite(suite!.uuid)!.entries.map((entry) => tcidOf(entry.caseUuid))).toEqual(["C-001", "A-001", "B-001"]);

    await showCollection(page, "Suites");
    await expect(page.getByRole("list", { name: "Suites" })).toContainText("3 cases");
    await page.getByRole("button", { name: "Run Ordered" }).click();
    await batchFinished(1);
    expect(store.listBatches(editor.workspaceId, editor.environmentId)[0]!.rows.map((row) => row.run?.tcid)).toEqual(["C-001", "A-001", "B-001"]);
    await goBack(page);
    await expect(page.getByRole("button", { name: "Run Ordered" })).toBeFocused();
  });
});

test("one case, a filtered selection, a group and the project run 1, 3, 3 and 4 rows (MVP-08)", async ({ page }) => {
  test.setTimeout(120_000);
  const project = editor.workspaceId;
  const [a, b] = ["A", "B"].map((name) => store.createGroup(project, name)) as [string, string];
  const tableUuid = store.createDataset(project, "BUTTONS", "Buttons");
  const table = store.saveDataset(tableUuid, {
    schemaVersion: 1, kind: "dataset", uuid: tableUuid, id: "BUTTONS", name: "Buttons", revisionId: randomUUID(),
    columns: [{ name: "button", type: "text", required: true }],
    rows: [{ id: "wrong", values: { button: "No such button" } }, { id: "right", values: { button: "Sign in" } }],
  });
  const rowsCase = seedCase(editor, { tcid: "A-ROWS", name: "Two rows", steps: PASSING, groupId: a });
  const definition = store.readActive(rowsCase)!;
  store.saveSnapshot(
    rowsCase,
    {
      ...definition,
      revisionId: randomUUID(),
      dataset: { uuid: tableUuid, revisionId: table.revisionId, rows: ["wrong", "right"] },
      sections: [{ id: "steps", name: "Steps", steps: [OPEN, { ...SHOWN, target: { role: "button", name: "{dataset: button}" } }] }],
    },
    { expectedActiveRevisionId: definition.revisionId },
  );
  const single = seedCase(editor, { tcid: "A-ONE", name: "One row", steps: PASSING, groupId: a });
  seedCase(editor, { tcid: "B-ONE", name: "Other group", steps: PASSING, groupId: b });
  const results = () =>
    store.listBatches(project, editor.environmentId)[0]!.rows.map((row) => `${row.run?.tcid}${row.run?.datasetRowId == null ? "" : `/${row.run.datasetRowId}`} ${row.run?.outcome}`);
  const finished = async (batches: number): Promise<void> => {
    await batchFinished(batches);
    await expect(page.getByRole("group", { name: "Batch progress" })).toHaveCount(0);
  };

  await openProject(page, editor);
  await runCase(page, "B-ONE");
  await expectOutcome(page, "Passed");
  expect(store.findRuns(project, {}).map((run) => run.tcid)).toEqual(["B-ONE"]);
  await goBack(page);

  await select(page, "A-ROWS").check();
  await search(page).fill("B-ONE");
  await select(page, "B-ONE").check();
  await expect(selectionBar(page).getByRole("status")).toHaveText("2 selected · 1 hidden");
  await selectionBar(page).getByRole("button", { name: "Run selected" }).click();
  await finished(1);
  expect(results()).toEqual(["A-ROWS/wrong failed", "A-ROWS/right passed", "B-ONE passed"]);
  await goBack(page);
  await search(page).fill("");

  await page.getByRole("button", { name: "Run group A" }).click();
  await expect.poll(() => store.listBatches(project, editor.environmentId).length).toBe(2);
  store.moveCase(project, single, b);
  await finished(2);
  expect(results().map((row) => row.split(" ")[0]).sort()).toEqual(["A-ONE", "A-ROWS/right", "A-ROWS/wrong"]);
  await expect(page.getByRole("table", { name: "Batch rows" }).getByRole("row")).toHaveCount(4);
  await goBack(page);

  await page.getByRole("button", { name: "Run all" }).click();
  await finished(3);
  expect(results()).toHaveLength(4);
  expect(results().filter((row) => row.endsWith("failed"))).toEqual(["A-ROWS/wrong failed"]);
  expect(store.findRuns(project, {})).toHaveLength(11);
});

test.describe("showing the case just saved in the browser (REC-03, ST-25.2)", () => {
  test.beforeEach(async ({ page }) => {
    await editor.stop();
    editor = await startEditor({ store, openManager: () => undefined });
    seedNamed({ "LOGIN-001": "Successful login", "LOGIN-002": "Rejected login" });
    await openProject(page, editor);
    await select(page, "LOGIN-001").check();
    await search(page).fill("LOGIN");
    await expect(page.locator("[data-case]")).toHaveCount(2);
  });

  async function saveFromTheBrowser(): Promise<void> {
    const { panel } = editor;
    await openAt(editor, `${VITE_URL}/login`);
    await panel.press("Record");
    await panel.waitForButton("Stop", "strip");
    await editor.controller.page!.getByRole("button", { name: "Show recovery options" }).click();
    await saveStep(editor, { instruction: "Show the recovery options." });
    await panel.press("Stop");
    await panel.fill("Case name", "Recover an account");
    await panel.fill("Case ID", "REC-001");
    await panel.click("Save");
    await panel.waitForText("Recover an account · v1 saved", "toast");
  }

  test("View in Cases clears a filter that hides it, and the filter can be put back", async ({ page }) => {
    await saveFromTheBrowser();
    await editor.panel.click("View in Cases", "toast");

    const run = page.getByRole("button", { name: "Run REC-001" });
    await expect(run).toBeFocused();
    await expect(run).toBeInViewport();
    await expect(page.locator("#filter-cleared")).toContainText("“LOGIN” was cleared");
    await expect(selectionBar(page).getByRole("status")).toHaveText("1 selected");
    await expect(select(page, "REC-001")).not.toBeChecked();

    await page.keyboard.press("Enter");
    await expectOutcome(page, "Incomplete");
    const saved = store.listCases(editor.workspaceId, {}).find((row) => row.tcid === "REC-001")!;
    expect(store.listRuns(saved.uuid)).toHaveLength(1);
    expect(store.history(saved.uuid)).toHaveLength(1);
    await goBack(page);

    await page.getByRole("button", { name: "Search “LOGIN” again" }).click();
    await expect(search(page)).toHaveValue("LOGIN");
    await expect(caseRow(page, "REC-001")).toHaveCount(0);
    await expect(page.locator("#filter-cleared")).toHaveCount(0);
    await expect(select(page, "LOGIN-001")).toBeChecked();
  });

  test("switching back to the manager also shows it under a filter that would hide it", async ({ page }) => {
    await saveFromTheBrowser();
    await page.bringToFront();
    await expect(caseRow(page, "REC-001")).toBeVisible();
    await expect(page.getByRole("button", { name: "Search “LOGIN” again" })).toBeVisible();
  });
});

test("runs and edits a cross-group suite with a hidden selected case (ST-13.2, MVP-29)", async ({ page }) => {
  test.setTimeout(120_000);
  const project = editor.workspaceId;
  const a = store.createGroup(project, "A");
  const b = store.createGroup(project, "B");
  const seed = (id: string, groupId: string) =>
    seedCase(editor, { tcid: id, name: id, groupId, steps: [OPEN, { ...SHOWN, pauseBefore: true }] });
  const first = seed("FIRST", a);
  const second = seed("SECOND", b);
  const blockUuid = store.createBlock(project, "CHECK", "Check sign in");
  const block = { schemaVersion: 2, kind: "block" as const, uuid: blockUuid, id: "CHECK", name: "Check sign in", revisionId: randomUUID(), inputs: [], steps: [SHOWN] };
  const blockRev = store.saveBlock(blockUuid, block).revisionId;
  const secondDefinition = store.readActive(second)!;
  store.saveSnapshot(second, { ...secondDefinition, revisionId: randomUUID(), sections: [{ id: "main", name: "Main", steps: [OPEN, { id: "use", kind: "block", enabled: true, occurrenceId: "use", blockRef: { uuid: blockUuid, revisionId: blockRev, follow: "latest" } }] }] });
  const suite = () => store.readActiveSuite(store.listCases(project, { kind: "suite" })[0]!.uuid)!;

  await openProject(page, editor);
  await select(page, "FIRST").check();
  await select(page, "SECOND").check();
  await search(page).fill("FIRST");
  await expect(selectionBar(page).getByRole("status")).toHaveText("2 selected · 1 hidden");
  await selectionBar(page).getByRole("button", { name: "Review selection" }).click();
  const members = page.getByRole("dialog", { name: "Review selection" }).getByRole("listitem");
  await expect(members).toHaveText([/FIRST.*A/, /SECOND.*B/]);
  await page.keyboard.press("Escape");
  await saveSelectionAs(page, "Cross group");

  const third = seed("THIRD", a);
  const old = store.readActive(first)!;
  const revised = store.saveSnapshot(first, { ...old, revisionId: randomUUID(), name: "Revised" });
  await showCollection(page, "Suites");
  await page.getByRole("button", { name: "Run Cross group" }).click();
  await expect.poll(() => store.listRuns(first).length, { timeout: 30_000 }).toBe(1);
  store.saveBlock(blockUuid, { ...block, revisionId: randomUUID(), steps: [{ ...SHOWN, target: { role: "button", name: "Changed button" } }] });
  store.saveSelectionSuite(project, { suiteUuid: suite().uuid, name: suite().name, caseUuids: [first, second, third], expectedRevisionId: suite().revisionId });
  await expect.poll(() => store.listRuns(second).length, { timeout: 30_000 }).toBe(1);
  expect(store.listRuns(second)[0]?.outcome).toBe("passed");
  expect(store.listRuns(first)[0]?.revisionId).toBe(revised.revisionId);
  expect(store.listRuns(first)[0]?.outcome).toBe("passed");
  expect(store.listRuns(third)).toHaveLength(0);
  await expect(page.getByRole("group", { name: "Batch progress" })).toHaveCount(0);
  await expect(page.getByRole("table", { name: "Batch rows" }).getByRole("row")).toHaveCount(3);

  await page.reload();
  await expect(page.getByRole("table", { name: "Batch rows" }).getByRole("row")).toHaveCount(3);
  await goBack(page);
  await showCollection(page, "Suites");
  await expect(page.getByRole("list", { name: "Suites" })).toContainText("3 cases");
  await page.getByRole("button", { name: "Run Cross group" }).click();
  await expect.poll(() => store.listRuns(third).length, { timeout: 45_000 }).toBe(1);
  expect(store.listRuns(second)[0]?.outcome).toBe("failed");
  await expect(page.getByRole("group", { name: "Batch progress" })).toHaveCount(0);

  await goBack(page);
  await page.getByRole("button", { name: "Edit Cross group" }).click();
  const dialog = page.getByRole("dialog", { name: "Edit suite" });
  await dialog.getByRole("checkbox", { name: "SECOND" }).uncheck();
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole("list", { name: "Suites" })).toContainText("2 cases");
  expect(suite().entries.map((entry) => entry.caseUuid)).toEqual([first, third]);

  await page.getByRole("button", { name: "Edit Cross group" }).click();
  await dialog.getByRole("checkbox", { name: "THIRD" }).uncheck();
  await dialog.getByRole("checkbox", { name: "SECOND" }).check();
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(() => suite().entries.map((entry) => entry.caseUuid)).toEqual([first, second]);
  expect(store.project(project).groupOf(second)).toBe(b);
});

test("refuses publication when a reviewed draft has changed", async ({ page }) => {
  const { definitionToDraft } = await import("@atomy/core");
  const seed = (tcid: string) => {
    const uuid = seedCase(editor, { tcid, name: tcid, steps: [OPEN] });
    const draft = definitionToDraft(store.readActive(uuid)!);
    const revisionId = store.getCase(uuid)!.activeRevisionId!;
    store.saveDraft(uuid, JSON.stringify(draft), revisionId);
    return { uuid, revisionId, draft };
  };
  const first = seed("FIRST");
  const second = seed("SECOND");
  await openProject(page, editor);
  await page.getByRole("button", { name: "Run all" }).click();
  const review = page.getByRole("dialog", { name: "Review selection" });
  await expect(review).toContainText("2 cases");
  await expect(review.getByText("Unsaved edits")).toHaveCount(2);
  store.saveDraft(second.uuid, JSON.stringify({ ...second.draft, title: "Changed after review" }), second.revisionId);
  await review.getByRole("button", { name: "Save and run" }).click();
  await expect(page.getByRole("alert")).toContainText(/review/i);
  expect(store.history(first.uuid)).toHaveLength(1);
  expect(store.history(second.uuid)).toHaveLength(1);
  expect(store.readDraft(first.uuid)).not.toBeNull();
  expect(store.readDraft(second.uuid)?.payload).toContain("Changed after review");
  expect(store.listBatches(editor.workspaceId, editor.environmentId)).toHaveLength(0);
});

test("retains a stale suite edit and retries on the same identity", async ({ page }) => {
  const uuid = seedCase(editor, { tcid: "ONE", name: "One" });
  const suite = store.saveSelectionSuite(editor.workspaceId, { name: "Original suite", caseUuids: [uuid] });
  await openProject(page, editor);
  await showCollection(page, "Suites");
  await page.getByRole("button", { name: "Edit Original suite" }).click();
  const dialog = page.getByRole("dialog", { name: "Edit suite" });
  await dialog.getByLabel("Suite name").fill("My revision");
  store.saveSelectionSuite(editor.workspaceId, { suiteUuid: suite.uuid, expectedRevisionId: suite.revisionId, name: "Other revision", caseUuids: [uuid] });
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog.getByRole("alert")).toBeVisible();
  await expect(dialog.getByLabel("Suite name")).toHaveValue("My revision");
  expect(store.readActiveSuite(suite.uuid)?.name).toBe("Other revision");

  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Run My revision" })).toBeVisible();
  expect(store.listCases(editor.workspaceId, { kind: "suite" })).toHaveLength(1);
  expect(store.readActiveSuite(suite.uuid)?.name).toBe("My revision");
});

test("a missing start page records a blocked collection row and leaves the cases usable", async ({ page }) => {
  const uuid = seedCase(editor, { tcid: "RELATIVE", name: "No start page", steps: [SHOWN] });
  await openProject(page, editor);
  await expect(page.getByRole("button", { name: /^Needs a start page: RELATIVE/ })).toBeVisible();
  await select(page, "RELATIVE").check();
  await selectionBar(page).getByRole("button", { name: "Run selected" }).click();
  await page.getByRole("dialog", { name: "Review run" }).getByRole("button", { name: "Run", exact: true }).click();
  await expect.poll(() => store.listRuns(uuid)[0]?.outcome).toBe("blocked");
  await expect.poll(() => new URL(page.url()).pathname).toContain("/runs/result/");

  const saved = store.readActive(uuid)!;
  store.saveSnapshot(uuid, { ...saved, revisionId: randomUUID(), sections: [{ ...saved.sections[0]!, steps: [{ ...OPEN, value: "/login" }, SHOWN] }] });
  await page.reload();
  await goBack(page);
  await select(page, "RELATIVE").check();
  await selectionBar(page).getByRole("button", { name: "Run selected" }).click();
  await expect.poll(() => store.listRuns(uuid).length, { timeout: 20_000 }).toBe(2);
  expect(store.listRuns(uuid)[0]?.outcome).not.toBe("blocked");
});

test("a missing pinned table does not retain run ownership", async ({ page }) => {
  const uuid = store.createCase(editor.workspaceId, "MISSING", "Missing table");
  const definition = { schemaVersion: 1 as const, kind: "case" as const, uuid, id: "MISSING", name: "Missing table", revisionId: randomUUID(), sections: [{ id: "main", name: "Main", steps: [OPEN] }] };
  store.importEntityRevision(editor.workspaceId, "case", { ...definition, dataset: { uuid: randomUUID(), revisionId: randomUUID(), rows: ["missing"] } }, false);
  await openProject(page, editor);
  await runCase(page, "MISSING");
  await page.getByRole("button", { name: "Approve and run" }).click();
  await expect.poll(() => store.listRuns(uuid)[0]?.outcome).toBe("blocked");
  await expectOutcome(page, "Blocked");

  store.saveSnapshot(uuid, { ...definition, revisionId: randomUUID() });
  await goBack(page);
  await runCase(page, "MISSING");
  await expect.poll(() => store.listRuns(uuid).length, { timeout: 20_000 }).toBe(2);
  expect(store.listRuns(uuid)[0]?.outcome).not.toBe("blocked");
});

test("an Incomplete or Failed result explains itself on hover, focus and click (RUN-03)", async ({ page }) => {
  const missing: Step = { ...SHOWN, id: "missing", target: { role: "button", name: "No such button" }, timeoutMs: 500 } as Step;
  seedCase(editor, { tcid: "NO-CHECK", name: "Only opens the page", steps: [OPEN] });
  seedCase(editor, { tcid: "BROKEN", name: "Looks for a missing button", steps: [OPEN, missing] });
  seedCase(editor, { tcid: "GOOD", name: "Finds Sign in", steps: PASSING });
  await openProject(page, editor);
  for (const [tcid, outcome] of [["NO-CHECK", "Incomplete"], ["BROKEN", "Failed"], ["GOOD", "Passed"]] as const) {
    await runCase(page, tcid);
    await expectOutcome(page, outcome);
    await goBack(page);
  }

  const tip = page.getByRole("tooltip");
  const incomplete = caseRow(page, "NO-CHECK").getByRole("button", { name: "Incomplete" });
  await expect(tip).toHaveCount(0);
  await incomplete.hover();
  await expect(tip).toContainText("The step ran, but this case doesn’t check anything yet.");
  await expect(tip).toBeInViewport({ ratio: 1 });
  await tip.hover();
  await expect(tip).toBeVisible();
  await search(page).hover();
  await expect(tip).toHaveCount(0);

  await select(page, "NO-CHECK").focus();
  await page.keyboard.press("Tab");
  await expect(incomplete).toBeFocused();
  await expect(incomplete).toHaveAccessibleDescription(/doesn’t check anything yet/);
  await page.keyboard.press("Escape");
  await expect(tip).toHaveCount(0);
  await incomplete.click();
  await expect(tip).toBeVisible();

  await caseRow(page, "BROKEN").getByRole("button", { name: "Failed" }).hover();
  await expect(tip.filter({ hasText: "Failed at step 2" })).toBeVisible();
  await expect(caseRow(page, "GOOD").getByRole("button", { name: "Passed" })).toHaveCount(0);

  await openFromRow(page, "NO-CHECK", "Run history");
  await page.getByRole("list", { name: "Past runs" }).getByRole("button", { name: "Incomplete" }).hover();
  await expect(tip).toContainText("Add a check");
});
