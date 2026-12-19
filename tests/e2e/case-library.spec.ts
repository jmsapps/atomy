import { expect, test, type Page } from "@playwright/test";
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
