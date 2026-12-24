import { expect, test, type Page } from "@playwright/test";
import { SavedValues, WorkspaceStore } from "@atomy/backend";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startEditor, type RunningEditor } from "../support/editor.js";
import {
  clickStep,
  editCase,
  goBack,
  openProject,
  saveCase,
  seedCase,
  startPreparedRecording,
  stepAction,
  stepRows,
} from "../support/manager.js";
import { PRACTICE_ACCOUNT, VITE_URL, resetPractice } from "../support/practice.js";

const TARGETS = [
  { name: "Vite React", url: VITE_URL },
] as const;

const SECRET = "typed-in-the-target-only";
const NEEDS_REVIEW = "Review this captured value";

let editor: RunningEditor;
let root: string;
let file: string;
let store: WorkspaceStore;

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

function savedCase(): string {
  return JSON.stringify(store.readActive(store.listCases(editor.workspaceId)[0]!.uuid));
}

function flaggedStep(page: Page) {
  return stepRows(page).filter({ hasText: NEEDS_REVIEW });
}

async function openForReview(page: Page): Promise<void> {
  await expect(flaggedStep(page)).toHaveCount(1);
  await flaggedStep(page).click();
  await expect(page.locator("#unresolved-value")).toBeVisible();
}

async function expectSaveRefused(page: Page): Promise<void> {
  await page.locator("#save-case").click();
  await expect(page.locator("#issue-count")).toContainText("1 thing to fix before saving");
  await expect(page.locator("#issue-count")).toContainText(NEEDS_REVIEW);
  await expect(page.locator("#unresolved-value")).toBeVisible();
  expect(savedCase()).not.toContain(SECRET);
}

for (const target of TARGETS) {
  test.describe(`${target.name} reviewing captured data (ST-8.3, AT-22)`, () => {
    async function recordATypedValue(page: Page): Promise<void> {
      await resetPractice(page, target.url);
      seedCase(editor, {
        tcid: "EDIT-001",
        name: "Edit a customer",
        steps: [
          { id: "open", kind: "action", action: "goto", value: `${target.url}/login` },
          { id: "email", kind: "action", action: "fill", target: { label: "Email" }, value: "{credential: qa.username}" },
          { id: "password", kind: "action", action: "fill", target: { label: "Password" }, value: "{credential: qa.password}" },
          clickStep("sign-in", "Sign in"),
          clickStep("customers", "Customers"),
          clickStep("ada", "View Ada Fairweather"),
          { id: "name", kind: "action", action: "fill", target: { label: "Full name" }, value: "Ada Original" },
        ],
      });
      editor.recorder.setCredentials({ username: PRACTICE_ACCOUNT.email, password: PRACTICE_ACCOUNT.password });
      await openProject(page, editor);
      await editCase(page, "EDIT-001");
      await stepRows(page).last().click();
      await stepAction(page, "Record over");
      await startPreparedRecording(page, editor);

      const targetPage = editor.controller.page!;
      await targetPage.getByLabel("Full name").fill(SECRET);
      await targetPage.keyboard.press("Tab");
      await expect
        .poll(() => editor.recorder.steps().some((entry) => entry.step.unresolved === true))
        .toBe(true);
      await editor.panel.press("Stop");
      await page.locator("#accept-replacement").click();
      await expect(stepRows(page)).toHaveCount(7);
    }

    test("a typed value arrives unconfirmed and blocks Save until reviewed", async ({ page }) => {
      await recordATypedValue(page);

      await openForReview(page);
      await expectSaveRefused(page);

      await page.getByRole("button", { name: "Save as test data" }).click();
      await expect(page.locator("#unresolved-value")).toHaveCount(0);
      await saveCase(page);

      // The confirmed value is what gets stored.
      expect(savedCase()).toContain(SECRET);
    });

    test("switching to a saved value discards the captured text everywhere", async ({ page }) => {
      const reference = `cred_${"a".repeat(32)}`;
      await new SavedValues(editor.secrets).save(
        store.project(editor.workspaceId),
        {},
        { id: reference, role: "username", site: target.url, field: "Full name" },
        "Customer name",
        "Ada Saved",
      );
      await recordATypedValue(page);

      await openForReview(page);
      await page.getByLabel("Or use a saved value").selectOption(reference);
      await expect(page.locator("#unresolved-value")).toHaveCount(0);
      await saveCase(page);

      // The binding replaced the text, and the text survives nowhere.
      expect(savedCase()).toContain(`{credential: ${reference}}`);
      expect(savedCase()).not.toContain(SECRET);

      store.close();
      const bytes = readFileSync(file);
      expect(bytes.includes(Buffer.from(SECRET))).toBe(false);
      store = new WorkspaceStore(file);
    });

    test("an unreviewed capture survives a restart and still blocks Save", async ({ page }) => {
      await recordATypedValue(page);

      await goBack(page);
      await expect(page.getByText("Unsaved edits")).toBeVisible();
      await editor.stop();
      editor = await startEditor({ store });
      await openProject(page, editor);
      await editCase(page, "EDIT-001");
      await page.getByRole("button", { name: "Continue editing" }).click();

      await expect(flaggedStep(page)).toHaveCount(1);
      await expectSaveRefused(page);
    });

    test("discarding the value keeps it out of the saved case", async ({ page }) => {
      await recordATypedValue(page);

      await openForReview(page);
      await page.getByRole("button", { name: "Discard value" }).click();
      await expect(page.locator("#step-value")).toHaveValue("");

      await saveCase(page);
      expect(savedCase()).not.toContain(SECRET);
    });

    test("a credential fill never arrives as an unreviewed capture", async () => {
      editor.recorder.setCredentials({ username: PRACTICE_ACCOUNT.email, password: PRACTICE_ACCOUNT.password });
      await editor.controller.openTarget(`${target.url}/login`);
      await editor.panel.press("Record");
      await editor.recorder.fillConfirmed(editor.controller.page!, [
        { selector: "#email", credential: "qa.username" },
        { selector: "#password", credential: "qa.password" },
      ]);

      await expect.poll(() => editor.recorder.steps().length).toBeGreaterThan(1);
      expect(editor.recorder.steps().every((entry) => entry.step.unresolved !== true)).toBe(true);
    });
  });
}
