import { expect, test, type Page } from "@playwright/test";
import { WorkspaceStore } from "@atomy/backend";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startEditor, type RunningEditor, stopRecording } from "../support/editor.js";
import { PRACTICE_ACCOUNT, VITE_URL, resetPractice, signIn } from "../support/practice.js";

const TARGETS = [
  { name: "Vite React", url: VITE_URL },
] as const;

const SECRET = "typed-in-the-target-only";

let editor: RunningEditor;
let root: string;
let file: string;
let store: WorkspaceStore;

async function openLibrary(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Library", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Library" })).toBeVisible();
}

test.beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "atomy-review-"));
  file = join(root, "workspace.sqlite");
  store = new WorkspaceStore(file);
  editor = await startEditor({ store });
});

test.afterEach(async () => {
  await editor?.stop();
  store.close();
  rmSync(root, { recursive: true, force: true });
});

/**
 * PROJ-02: the list flags the numbered step that needs review. Opening it selects
 * the operation that carries the unreviewed value.
 */
async function openForReview(page: Page): Promise<void> {
  const rows = page.getByRole("listbox", { name: "Case steps" }).getByRole("option");
  await rows.filter({ hasText: "Needs review" }).first().click();
  const expand = page.getByRole("button", { name: /^Expand step/ });
  if ((await expand.count()) > 0) await expand.first().click();
  await rows.filter({ hasText: "Needs review" }).last().click();
}

for (const target of TARGETS) {
  test.describe(`${target.name} reviewing captured data (ST-8.3, AT-22)`, () => {
    async function recordATypedValue(page: Page): Promise<Page> {
      await resetPractice(page, target.url);
      await page.goto(editor.url);

      await openLibrary(page);
      await page.getByLabel("Case ID").fill("EDIT-001");
      await page.getByLabel("Title").fill("Edit a customer");
      await page.getByRole("button", { name: "Create case" }).click();
      await page.getByRole("button", { name: "Open EDIT-001" }).click();

      await page.getByLabel("Target URL").fill(`${target.url}/login`);
      await page.getByRole("button", { name: "Open browser" }).click();
      await expect(page.getByText("Target open", { exact: true })).toBeVisible();

      const targetPage = editor.controller.page!;
      await signIn(targetPage, target.url);
      await targetPage.getByRole("button", { name: "Customers", exact: true }).click();
      await targetPage.getByRole("button", { name: "View Ada Fairweather" }).click();
      await targetPage.getByRole("heading", { name: "Ada Fairweather" }).waitFor();

      await page.getByRole("button", { name: "Record", exact: true }).click();
      await expect.poll(() => editor.recorder.mode).toBe("recording");
      // Type straight into the target — an unconfirmed capture.
      await targetPage.getByLabel("Full name").fill(SECRET);
      await targetPage.getByLabel("Email address").click();
      await expect
        .poll(() => editor.recorder.steps().some((entry) => entry.step.unresolved === true))
        .toBe(true);

      // REC-02: the typed value is left undecided, which is what this reviews.
      await targetPage.close();
      await expect.poll(() => editor.recorder.mode).toBe("stopped");
      await page.getByRole("button", { name: "Insert recorded steps" }).click();
      return targetPage;
    }

    test("a typed value arrives unconfirmed and blocks Save until reviewed", async ({ page }) => {
      await recordATypedValue(page);

      const steps = page.getByRole("listbox", { name: "Case steps" }).getByRole("option");
      await expect(steps.filter({ hasText: "Needs review" })).toHaveCount(1);

      await openForReview(page);
      await expect(page.locator("#unresolved-value")).toBeVisible();

      // Saving is refused while the marker stands.
      await page.getByRole("button", { name: "Save", exact: true }).click();
      // OPS-02: the refusal names the step and what to do about it.
      await expect(page.getByRole("alert").first()).toContainText("Review this captured value");
      await expect(page.locator("#unresolved-value")).toHaveCount(1);

      await page.getByRole("button", { name: "Keep this value as test data" }).click();
      await expect(page.locator("#unresolved-value")).toHaveCount(0);
      await page.getByRole("button", { name: "Save", exact: true }).click();
      await expect(page.getByText("Unsaved changes")).toHaveCount(0);

      // The confirmed value is what gets stored.
      const caseUuid = store.listCases(editor.workspaceId)[0]!.uuid;
      expect(JSON.stringify(store.readActive(caseUuid))).toContain(SECRET);
    });

    test("switching to a session binding discards the captured text everywhere", async ({ page }) => {
      await recordATypedValue(page);

      const steps = page.getByRole("listbox", { name: "Case steps" }).getByRole("option");
      await openForReview(page);
      await page.getByRole("button", { name: "Use session username" }).click();

      await expect(page.locator("#unresolved-value")).toHaveCount(0);
      await page.getByRole("button", { name: "Save", exact: true }).click();
      await expect(page.getByText("Unsaved changes")).toHaveCount(0);

      // The binding replaced the text, and the text survives nowhere.
      const caseUuid = store.listCases(editor.workspaceId)[0]!.uuid;
      const saved = JSON.stringify(store.readActive(caseUuid));
      expect(saved).toContain("{credential: qa.username}");
      expect(saved).not.toContain(SECRET);

      store.close();
      const bytes = readFileSync(file);
      expect(bytes.includes(Buffer.from(SECRET))).toBe(false);
      store = new WorkspaceStore(file);
    });

    test("an unreviewed capture survives a restart and still blocks Save", async ({ page }) => {
      await recordATypedValue(page);

      await page.getByRole("button", { name: "Autosave draft" }).click();
      await editor.stop();
      editor = await startEditor({ store });
      await page.goto(editor.url);

      await openLibrary(page);
      await page.getByRole("button", { name: "Open EDIT-001" }).click();
      await page.getByRole("button", { name: "Recover draft" }).click();

      const steps = page.getByRole("listbox", { name: "Case steps" }).getByRole("option");
      await expect(steps.filter({ hasText: "Needs review" })).toHaveCount(1);

      await page.getByRole("button", { name: "Save", exact: true }).click();
      // OPS-02: the refusal names the step and what to do about it.
      await expect(page.getByRole("alert").first()).toContainText("Review this captured value");
      await expect(page.locator("#unresolved-value")).toHaveCount(1);
    });

    test("discarding the value keeps it out of the saved case", async ({ page }) => {
      await recordATypedValue(page);

      const steps = page.getByRole("listbox", { name: "Case steps" }).getByRole("option");
      await openForReview(page);
      await page.getByRole("button", { name: "Discard value" }).click();

      await page.getByRole("button", { name: "Save", exact: true }).click();
      await expect(page.getByText("Unsaved changes")).toHaveCount(0);

      const caseUuid = store.listCases(editor.workspaceId)[0]!.uuid;
      expect(JSON.stringify(store.readActive(caseUuid))).not.toContain(SECRET);
    });

    test("a credential fill never arrives as an unreviewed capture", async ({ page }) => {
      await resetPractice(page, target.url);
      await page.goto(editor.url);
      await page.getByLabel("Username / Email").fill(PRACTICE_ACCOUNT.email);
      await page.getByLabel("Password", { exact: true }).fill(PRACTICE_ACCOUNT.password);
      await page.getByRole("button", { name: "Use these credentials" }).click();
      await page.getByLabel("Target URL").fill(`${target.url}/login`);
      await page.getByRole("button", { name: "Open browser" }).click();
      await expect(page.getByText("Target open", { exact: true })).toBeVisible();

      await page.getByRole("button", { name: "Record", exact: true }).click();
      await expect.poll(() => editor.recorder.mode).toBe("recording");
      await page.getByRole("button", { name: "Find form fields" }).click();
      await page.getByRole("checkbox", { name: "Confirm Email" }).check();
      await page.getByRole("checkbox", { name: "Confirm Password" }).check();
      await page.getByRole("button", { name: "Fill selected fields" }).click();

      await expect.poll(() => editor.recorder.steps().length).toBeGreaterThan(1);
      expect(editor.recorder.steps().every((entry) => entry.step.unresolved !== true)).toBe(true);
    });
  });
}
