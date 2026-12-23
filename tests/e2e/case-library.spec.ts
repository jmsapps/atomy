import { expect, test, type Page } from "@playwright/test";
import WebSocket from "ws";
import { WorkspaceStore } from "@atomy/backend";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startEditor, type RunningEditor } from "../support/editor.js";

let editor: RunningEditor;
let root: string;
let file: string;
let store: WorkspaceStore;

async function openLibrary(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Library", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Library" })).toBeVisible();
}

async function createCase(page: Page, tcid: string, name: string): Promise<void> {
  await openLibrary(page);
  await page.getByLabel("Case ID").fill(tcid);
  await page.getByLabel("Title").fill(name);
  await page.getByRole("button", { name: "Create case" }).click();
  await expect(page.getByRole("cell", { name: tcid, exact: true })).toBeVisible();
}

async function openCase(page: Page, tcid: string): Promise<void> {
  await openLibrary(page);
  await page.getByRole("button", { name: `Open ${tcid}` }).click();
  await expect(page.getByLabel("Case title")).toBeVisible();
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
  const definition = { schemaVersion: 1 as const, kind: "case" as const, uuid: local, id: "SAME", name: "First project", revisionId: crypto.randomUUID(), sections: [] };
  const saved = store.saveSnapshot(local, definition);
  const other = store.createWorkspace("Second project").id;
  const second = store.createCase(other, "SAME", "Second project");
  const connect = async () => {
    const socket = new WebSocket(`ws://127.0.0.1:${editor.port}/ws?token=${editor.token}`, {
      headers: { origin: `http://127.0.0.1:${editor.port}` },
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
  test("creates, searches, filters and reopens a case", async ({ page }) => {
    await page.goto(editor.url);
    await createCase(page, "LOGIN-001", "Successful login");
    await createCase(page, "LOGIN-002", "Rejected login");
    await createCase(page, "CUST-001", "Edit a customer");
    await expect(page.getByText("3 cases")).toBeVisible();

    await page.getByLabel("Search cases").fill("LOGIN");
    await expect(page.getByText("2 cases")).toBeVisible();

    await page.getByLabel("Search cases").fill("customer");
    await expect(page.getByRole("cell", { name: "CUST-001", exact: true })).toBeVisible();

    // An empty result is a state, not a failure.
    await page.getByLabel("Search cases").fill("no-such-case");
    await expect(page.getByText("No cases match.")).toBeVisible();

    await page.getByLabel("Search cases").fill("");
    await openCase(page, "LOGIN-001");
    await expect(page.getByLabel("Case title")).toHaveValue("Successful login");
    await expect(page.locator("#open-case-id")).toContainText("LOGIN-001");
  });

  test("rejects a duplicate case ID, including an archived one", async ({ page }) => {
    await page.goto(editor.url);
    await createCase(page, "LOGIN-001", "Successful login");

    await page.getByLabel("Case ID").fill("LOGIN-001");
    await page.getByLabel("Title").fill("Another");
    await page.getByRole("button", { name: "Create case" }).click();
    await expect(page.getByRole("alert")).toContainText("already exists");

    await page.getByRole("button", { name: "Archive LOGIN-001" }).click();
    await expect(page.getByText("No cases match.")).toBeVisible();

    await page.getByLabel("Case ID").fill("LOGIN-001");
    await page.getByLabel("Title").fill("Another");
    await page.getByRole("button", { name: "Create case" }).click();
    await expect(page.getByRole("alert")).toContainText("already exists");

    // Unarchiving restores visibility without losing the case.
    await page.getByLabel("Show archived cases").check();
    await page.getByRole("button", { name: "Unarchive LOGIN-001" }).click();
    await page.getByLabel("Show archived cases").uncheck();
    await expect(page.getByRole("cell", { name: "LOGIN-001", exact: true })).toBeVisible();
  });

  test("duplicates a case under a new ID at v1, leaving the source intact", async ({ page }) => {
    await page.goto(editor.url);
    await createCase(page, "LOGIN-001", "Successful login");
    await openCase(page, "LOGIN-001");

    await page.getByRole("button", { name: "Add action" }).click();
    await page.getByLabel("Target element").fill("Sign in");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByText("Unsaved changes")).toHaveCount(0);

    await openLibrary(page);
    await page.getByRole("button", { name: "Duplicate LOGIN-001" }).click();
    const cases = page.getByRole("table", { name: "Cases in this workspace" });
    const copyRow = cases.getByRole("row").filter({ hasText: "LOGIN-001-COPY" });
    await expect(copyRow).toContainText("v1");
    await expect(copyRow).toContainText("Successful login (copy)");

    // The source keeps its own identity and its own revision.
    const sourceRow = cases
      .getByRole("row")
      .filter({ has: page.getByRole("button", { name: "Open LOGIN-001", exact: true }) });
    await expect(sourceRow).toContainText("Successful login");
    await expect(sourceRow).toContainText("v1");
  });
});

test.describe("revisions, drafts and stale writes (ST-6.5, ST-6.6, ST-6.7)", () => {
  test("saves through v4, restores v2 as v5 and keeps every snapshot readable (AT-17)", async ({ page }) => {
    await page.goto(editor.url);
    await createCase(page, "LOGIN-001", "Successful login");
    await openCase(page, "LOGIN-001");

    const titles = ["First pass", "Second pass", "Third pass", "Fourth pass"];
    for (const title of titles) {
      await page.getByLabel("Case title").fill(title);
      await page.getByRole("button", { name: "Save", exact: true }).click();
      await expect(page.getByText("Unsaved changes")).toHaveCount(0);
    }

    await openLibrary(page);
    const history = page.getByRole("table", { name: /Saved revisions/ });
    await expect(history).toBeVisible();
    await expect(history.getByRole("row")).toHaveCount(5); // header + v1..v4
    const revisionRow = (label: string) =>
      history.getByRole("row").filter({ has: page.getByRole("button", { name: `Restore ${label}` }) });
    await expect(revisionRow("v4")).toContainText("active");

    await page.getByRole("button", { name: "Restore v2" }).click();
    await expect(history.getByRole("row")).toHaveCount(6);
    await expect(revisionRow("v5")).toContainText("active");
    await expect(revisionRow("v4")).not.toContainText("active");

    // v5 holds v2's content, and every earlier snapshot is still offered.
    await page.getByRole("button", { name: "Case", exact: true }).click();
    await expect(page.getByLabel("Case title")).toHaveValue("Second pass");

    await openLibrary(page);
    for (const revision of ["v1", "v2", "v3", "v4", "v5"]) {
      await expect(page.getByRole("button", { name: `Restore ${revision}` })).toBeVisible();
    }
  });

  test("recovers an autosaved draft after the editor restarts", async ({ page }) => {
    await page.goto(editor.url);
    await createCase(page, "LOGIN-001", "Successful login");
    await openCase(page, "LOGIN-001");

    await page.getByLabel("Case title").fill("published");
    await page.getByRole("button", { name: "Save", exact: true }).click();

    await page.getByLabel("Case title").fill("work in progress");
    await page.getByRole("button", { name: "Autosave draft" }).click();

    // Autosaving leaves the active revision alone.
    await openLibrary(page);
    await expect(page.getByRole("row").filter({ hasText: "LOGIN-001" }).first()).toContainText("draft");

    await editor.stop();
    editor = await startEditor({ store });
    await page.goto(editor.url);

    await openCase(page, "LOGIN-001");
    await expect(page.getByLabel("Case title")).toHaveValue("published");
    await expect(page.locator("#draft-recovery")).toBeVisible();

    await page.getByRole("button", { name: "Recover draft" }).click();
    await expect(page.getByLabel("Case title")).toHaveValue("work in progress");
    await expect(page.locator("#draft-recovery")).toHaveCount(0);
  });

  test("discards a draft and leaves the active content unchanged", async ({ page }) => {
    await page.goto(editor.url);
    await createCase(page, "LOGIN-001", "Successful login");
    await openCase(page, "LOGIN-001");

    await page.getByLabel("Case title").fill("published");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await page.getByLabel("Case title").fill("discard me");
    await page.getByRole("button", { name: "Autosave draft" }).click();

    await editor.stop();
    editor = await startEditor({ store });
    await page.goto(editor.url);
    await openCase(page, "LOGIN-001");

    await page.getByRole("button", { name: "Discard draft" }).click();
    await expect(page.locator("#draft-recovery")).toHaveCount(0);
    await expect(page.getByLabel("Case title")).toHaveValue("published");

    await openLibrary(page);
    await expect(page.getByRole("row").filter({ hasText: "LOGIN-001" }).first()).not.toContainText(
      "draft",
    );
  });

  test("blocks a stale save from a second window and keeps the losing draft (AT-17)", async ({
    page,
    context,
  }) => {
    await page.goto(editor.url);
    await createCase(page, "LOGIN-001", "Successful login");
    await openCase(page, "LOGIN-001");
    await page.getByLabel("Case title").fill("v1");
    await page.getByRole("button", { name: "Save", exact: true }).click();

    // A second window opens the same case at the same revision.
    const second = await context.newPage();
    await second.goto(editor.url);
    await openCase(second, "LOGIN-001");

    await page.getByLabel("Case title").fill("window one");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByText("Unsaved changes")).toHaveCount(0);

    await second.getByLabel("Case title").fill("window two");
    await second.getByRole("button", { name: "Autosave draft" }).click();
    await second.getByRole("button", { name: "Save", exact: true }).click();
    await expect(second.getByRole("alert")).toContainText("changed since this draft was opened");

    // Only the winning save became a revision, and the losing draft survives.
    await openLibrary(page);
    const history = page.getByRole("table", { name: /Saved revisions/ });
    await expect(history.getByRole("row")).toHaveCount(3); // header + v1 + v2

    await second.close();
    expect(store.readActive(store.listCases(editor.workspaceId)[0]!.uuid)?.name).toBe("window one");
    expect(store.readDraft(store.listCases(editor.workspaceId)[0]!.uuid)?.payload).toContain(
      "window two",
    );
  });
});

test.describe("projects and groups in the manager (ST-4.2)", () => {
  test("opens offline, creates a project and switches between them", async ({ page }) => {
    await page.goto(editor.url);
    await openLibrary(page);

    // PROJ-01: project management works with no target running.
    expect(editor.controller.page).toBeNull();

    const selector = page.getByLabel("Current project");
    await expect(selector).toBeVisible();
    const firstProject = await selector.inputValue();

    await createCase(page, "0007", "The first seven");
    await expect(page.getByRole("cell", { name: "0007", exact: true })).toBeVisible();

    await page.getByLabel("New project").fill("Second project");
    await page.getByRole("button", { name: "Create project" }).click();
    await expect(page.getByRole("option", { name: "Second project" })).toBeAttached();

    // PROJ-01: the new project is its own library, and can own 0007 too.
    const second = store.listWorkspaces().find((project) => project.name === "Second project")!;
    await selector.selectOption(second.id);
    await expect(page.getByRole("cell", { name: "0007", exact: true })).toHaveCount(0);

    await createCase(page, "0007", "The second seven");
    await expect(page.getByRole("cell", { name: "0007", exact: true })).toBeVisible();

    // Each project kept its own case under the same business ID.
    await selector.selectOption(firstProject);
    await expect(page.getByRole("cell", { name: "0007", exact: true })).toBeVisible();
    await expect(page.getByText("The first seven")).toBeVisible();
    await expect(page.getByText("The second seven")).toHaveCount(0);
  });

  test("rejects a duplicate case ID without losing the typed input", async ({ page }) => {
    await page.goto(editor.url);
    await createCase(page, "0007", "The only seven");

    await page.getByLabel("Case ID").fill("0007");
    await page.getByLabel("Title").fill("Another seven");
    await page.getByRole("button", { name: "Create case" }).click();

    await expect(page.getByRole("alert")).toContainText("0007");
    // The analyst's input survives the refusal, so one edit fixes it.
    await expect(page.getByLabel("Case ID")).toHaveValue("0007");
    await expect(page.getByLabel("Title")).toHaveValue("Another seven");
    await expect(page.getByRole("cell", { name: "0007", exact: true })).toHaveCount(1);
  });

  test("moves cases into a group and removes it to a chosen destination", async ({ page }) => {
    await page.goto(editor.url);
    await createCase(page, "ACC-001", "Check account types");

    await page.getByLabel("New group").fill("Accounts");
    await page.getByRole("button", { name: "Create group" }).click();
    await expect(page.getByText("Accounts · 0")).toBeVisible();

    await page.getByLabel("New group").fill("Customers");
    await page.getByRole("button", { name: "Create group" }).click();
    await expect(page.getByText("Customers · 0")).toBeVisible();
    await expect(page.getByText("Ungrouped · 1")).toBeVisible();

    // Membership moves through the project view; the manager reflects it.
    const project = store.project(editor.workspaceId);
    const accounts = project.listGroups().find((group) => group.name === "Accounts")!;
    const customers = project.listGroups().find((group) => group.name === "Customers")!;
    const moved = project.findByTcid("ACC-001")!.uuid;
    const revisionsBefore = project.history(moved);

    project.moveCase(moved, accounts.id);
    await page.reload();
    await openLibrary(page);
    await expect(page.getByText("Accounts · 1")).toBeVisible();
    await expect(page.getByText("Ungrouped · 0")).toBeVisible();

    // PROJ-03: removing a group says how many cases move, and where.
    await page.getByRole("button", { name: "Remove group Accounts" }).click();
    await expect(page.getByText("1 case(s) will move.")).toBeVisible();
    await page.getByLabel("Move them to").selectOption(customers.id);
    await page.getByRole("button", { name: "Remove group", exact: true }).click();

    await expect(page.getByText("Customers · 1")).toBeVisible();
    await expect(page.getByText("Accounts · 1")).toHaveCount(0);

    // The move preserved the case's revisions and history.
    expect(project.groupOf(moved)).toBe(customers.id);
    expect(project.history(moved)).toEqual(revisionsBefore);
  });

  test("keeps the project and the draft when a switch is refused mid-recording", async ({ page }) => {
    await page.goto(editor.url);
    await createCase(page, "ACC-001", "Check account types");

    const before = store.listWorkspaces().find((project) => project.name === "Second")?.id;
    expect(before).toBeUndefined();
    await page.getByLabel("New project").fill("Second");
    await page.getByRole("button", { name: "Create project" }).click();
    const second = await expect
      .poll(() => store.listWorkspaces().find((project) => project.name === "Second")?.id)
      .not.toBeUndefined()
      .then(() => store.listWorkspaces().find((project) => project.name === "Second")!.id);

    // PROJ-01: an unfinished recording has to be finished or cancelled first.
    await editor.recorder.start(
      await (async () => {
        await editor.controller.openTarget("http://127.0.0.1:5174/login");
        return editor.controller.page!;
      })(),
    );
    expect(editor.recorder.mode).toBe("recording");

    await page.getByLabel("Current project").selectOption(second);
    await expect(
      page.getByRole("region", { name: "Project" }).getByRole("alert"),
    ).toContainText("recording");

    // Nothing moved: the project is unchanged and the case is still here.
    await expect(page.getByRole("cell", { name: "ACC-001", exact: true })).toBeVisible();
    expect(store.project(editor.workspaceId).findByTcid("ACC-001")).not.toBeNull();

    await editor.recorder.cancel(editor.controller.page!);
    await page.getByLabel("Current project").selectOption(second);
    await expect(page.getByRole("cell", { name: "ACC-001", exact: true })).toHaveCount(0);
  });
});

test("runs and edits a cross-group suite with a hidden selected case (ST-13.2, MVP-29)", async ({ page }) => {
  const { VITE_URL } = await import("../support/practice.js");
  const { randomUUID } = await import("node:crypto");
  const project = editor.workspaceId;
  const a = store.createGroup(project, "A");
  const b = store.createGroup(project, "B");
  const seed = (id: string, group: string) => {
    const uuid = store.createCase(project, id, id);
    store.moveCase(project, uuid, group);
    store.saveSnapshot(uuid, { schemaVersion: 1, kind: "case", uuid, id, name: id, revisionId: randomUUID(), sections: [{ id: "main", name: "Main", steps: [
      { id: "open", kind: "action", action: "goto", value: `${VITE_URL}/login` },
      { id: "check", kind: "assert", property: "visibility", operator: "visible", target: { role: "button", name: "Sign in" }, pauseBefore: true },
    ] }] });
    return uuid;
  };
  const first = seed("FIRST", a);
  const second = seed("SECOND", b);
  const blockUuid = store.createBlock(project, "CHECK", "Check sign in");
  const block = { schemaVersion: 2, kind: "block" as const, uuid: blockUuid, id: "CHECK", name: "Check sign in", revisionId: randomUUID(), inputs: [], steps: [{ id: "check", kind: "assert" as const, property: "visibility" as const, operator: "visible" as const, target: { role: "button", name: "Sign in" } }] };
  const blockRev = store.saveBlock(blockUuid, block).revisionId;
  const secondDefinition = store.readActive(second)!;
  store.saveSnapshot(second, { ...secondDefinition, sections: [{ id: "main", name: "Main", steps: [secondDefinition.sections[0]!.steps[0]!, { id: "use", kind: "block", occurrenceId: "use", blockRef: { uuid: blockUuid, revisionId: blockRev, follow: "latest" } }] }] });
  await page.goto(editor.url);
  await openLibrary(page);
  await page.getByLabel("Select FIRST").check();
  await page.getByLabel("Select SECOND").check();
  await page.getByLabel("Search cases").fill("FIRST");
  await expect(page.getByText("2 selected, 1 hidden by the filter")).toBeVisible();
  await page.getByRole("button", { name: "Review selected" }).click();
  await expect(page.getByText("2 cases · 2 rows")).toBeVisible();
  await page.getByLabel("Suite name").fill("Cross group");
  await page.getByRole("button", { name: "Save as suite" }).click();
  await expect(page.getByRole("button", { name: "Review suite Cross group" })).toBeVisible();
  const third = seed("THIRD", a);
  const old = store.readActive(first)!;
  const revised = store.saveSnapshot(first, { ...old, name: "Revised" });
  await page.getByRole("button", { name: "Review suite Cross group" }).click();
  await expect(page.getByText("2 cases · 2 rows")).toBeVisible();
  await page.getByRole("button", { name: "Run reviewed selection" }).click();
  await expect.poll(() => store.listRuns(first).length, { timeout: 30000 }).toBe(1);
  store.saveBlock(blockUuid, { ...block, steps: [{ ...block.steps[0]!, target: { role: "button", name: "Changed button" } }] });
  const savedSuite = store.readActiveSuite(store.listCases(project, { kind: "suite" })[0]!.uuid)!;
  store.saveSelectionSuite(project, { suiteUuid: savedSuite.uuid, name: savedSuite.name, caseUuids: [first, second, third], expectedRevisionId: savedSuite.revisionId });
  await expect.poll(() => store.listRuns(second).length, { timeout: 30000 }).toBe(1);
  expect(store.listRuns(second)[0]?.outcome).toBe("passed");
  expect(store.listRuns(first)[0]?.revisionId).toBe(revised.revisionId);
  expect(store.listRuns(third)).toHaveLength(0);
  expect(store.listRuns(first)[0]?.outcome).toBe("passed");
  await page.getByRole("button", { name: "Review suite Cross group" }).click();
  await expect(page.getByText("3 cases · 3 rows")).toBeVisible();
  await page.getByRole("button", { name: "Run reviewed selection" }).click();
  await expect.poll(() => store.listRuns(third).length, { timeout: 45000 }).toBe(1);
  expect(store.listRuns(second)[0]?.outcome).toBe("failed");
  await page.getByLabel("Search cases").fill("");
  await page.getByRole("button", { name: "Suites", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Suites", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Edit suite Cross group" }).click();
  await page.getByLabel("Select SECOND").uncheck();
  await page.getByLabel("Select THIRD").check();
  await page.getByRole("button", { name: "Save suite changes" }).click();
  await expect.poll(() => store.readActiveSuite(store.listCases(project, { kind: "suite" })[0]!.uuid)?.entries.map((entry) => entry.caseUuid)).toEqual([first, third]);
});

test("refuses publication when a reviewed draft has changed", async ({ page }) => {
  const { definitionToDraft } = await import("@atomy/core");
  const { VITE_URL } = await import("../support/practice.js");
  const seed = (id: string) => {
    const uuid = store.createCase(editor.workspaceId, id, id);
    const definition = { schemaVersion: 1 as const, kind: "case" as const, uuid, id, name: id, revisionId: crypto.randomUUID(), sections: [{ id: "main", name: "Main", steps: [{ id: "open", kind: "action" as const, action: "goto" as const, value: VITE_URL }] }] };
    const revision = store.saveSnapshot(uuid, definition);
    const draft = definitionToDraft(definition);
    store.saveDraft(uuid, JSON.stringify(draft), revision.revisionId);
    return { uuid, revision, draft };
  };
  const first = seed("FIRST");
  const second = seed("SECOND");
  await page.goto(editor.url);
  await openLibrary(page);
  await page.getByRole("button", { name: "Review all" }).click();
  await expect(page.getByText("2 cases · 2 rows")).toBeVisible();
  store.saveDraft(second.uuid, JSON.stringify({ ...second.draft, title: "Changed after review" }), second.revision.revisionId);
  await page.getByRole("button", { name: "Save and review for run" }).click();
  await expect(page.getByRole("alert")).toContainText("review");
  expect(store.history(first.uuid)).toHaveLength(1);
  expect(store.history(second.uuid)).toHaveLength(1);
  expect(store.readDraft(first.uuid)).not.toBeNull();
  expect(store.readDraft(second.uuid)?.payload).toContain("Changed after review");
});

test("retains a stale suite edit and retries on the same identity", async ({ page }) => {
  const uuid = store.createCase(editor.workspaceId, "ONE", "One");
  store.saveSnapshot(uuid, { schemaVersion: 1, kind: "case", uuid, id: "ONE", name: "One", revisionId: crypto.randomUUID(), sections: [] });
  const suite = store.saveSelectionSuite(editor.workspaceId, { name: "Original suite", caseUuids: [uuid] });
  await page.goto(editor.url);
  await openLibrary(page);
  await page.getByRole("button", { name: "Edit suite Original suite" }).click();
  await page.getByLabel("Suite name").fill("My revision");
  store.saveSelectionSuite(editor.workspaceId, { suiteUuid: suite.uuid, expectedRevisionId: suite.revisionId, name: "Other revision", caseUuids: [uuid] });
  await page.getByRole("button", { name: "Save suite changes" }).click();
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(page.getByLabel("Suite name")).toHaveValue("My revision");
  await expect(page.getByRole("button", { name: "Save suite changes" })).toBeVisible();
  await page.getByRole("button", { name: "Review current suite revision and keep my edits" }).click();
  await page.getByRole("button", { name: "Save suite changes" }).click();
  await expect(page.getByRole("button", { name: "Review suite My revision" })).toBeVisible();
  expect(store.listCases(editor.workspaceId, { kind: "suite" })).toHaveLength(1);
  expect(store.readActiveSuite(suite.uuid)?.name).toBe("My revision");
});

test("a missing destination records a blocked collection row and leaves the library usable", async ({ page }) => {
  const { VITE_URL } = await import("../support/practice.js");
  const uuid = store.createCase(editor.workspaceId, "RELATIVE", "Relative start");
  store.saveSnapshot(uuid, { schemaVersion: 1, kind: "case", uuid, id: "RELATIVE", name: "Relative start", revisionId: crypto.randomUUID(), sections: [{ id: "main", name: "Main", steps: [{ id: "open", kind: "action", action: "goto", value: "/login" }] }] });
  await page.goto(editor.url);
  await openLibrary(page);
  await page.getByRole("button", { name: "Review RELATIVE" }).click();
  await page.getByRole("button", { name: "Run reviewed selection" }).click();
  await expect.poll(() => store.listRuns(uuid)[0]?.outcome).toBe("blocked");
  await page.reload();
  await openLibrary(page);
  await expect(page.getByRole("button", { name: "Open RELATIVE" })).toBeVisible();
  store.setWorkspaceStartUrl(editor.workspaceId, VITE_URL);
  await page.getByRole("button", { name: "Review RELATIVE" }).click();
  await page.getByRole("button", { name: "Run reviewed selection" }).click();
  await expect.poll(() => store.listRuns(uuid).length).toBe(2);
  expect(store.listRuns(uuid)[0]?.outcome).not.toBe("blocked");
});

test("a missing pinned table does not retain run ownership", async ({ page }) => {
  const { VITE_URL } = await import("../support/practice.js");
  const uuid = store.createCase(editor.workspaceId, "MISSING", "Missing table");
  const definition = { schemaVersion: 1 as const, kind: "case" as const, uuid, id: "MISSING", name: "Missing table", revisionId: crypto.randomUUID(), sections: [{ id: "main", name: "Main", steps: [{ id: "open", kind: "action" as const, action: "goto" as const, value: VITE_URL }] }] };
  store.importEntityRevision(editor.workspaceId, "case", { ...definition, dataset: { uuid: crypto.randomUUID(), revisionId: crypto.randomUUID(), rows: ["missing"] } }, false);
  await page.goto(editor.url);
  await openCase(page, "MISSING");
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: "Run", exact: true }).click();
  await expect.poll(() => store.listRuns(uuid)[0]?.outcome).toBe("blocked");
  store.saveSnapshot(uuid, definition);
  await page.reload();
  await openCase(page, "MISSING");
  await page.getByRole("button", { name: "Run", exact: true }).click();
  await expect.poll(() => store.listRuns(uuid).length).toBe(2);
  expect(store.listRuns(uuid)[0]?.outcome).not.toBe("blocked");
});
