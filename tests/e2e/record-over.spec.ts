import { expect, test, type Page } from "@playwright/test";
import { freezePlan, type CaseDefinition } from "@atomy/core";
import { runCase, WorkspaceStore } from "@atomy/backend";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { saveStep, startEditor, type RunningEditor } from "../support/editor.js";
import {
  collapseStep,
  editCase,
  insertStep,
  openProject,
  saveCase,
  startPreparedRecording,
  stepAction,
  stepRows,
} from "../support/manager.js";
import { PRACTICE_ACCOUNT, VITE_URL } from "../support/practice.js";

const TARGETS = [
  { name: "Vite React", url: VITE_URL },
] as const;

let editor: RunningEditor;
let root: string;
let store: WorkspaceStore;

function selectedId(page: Page): Promise<string | null> {
  return page.locator("#selected-step-id").getAttribute("data-step-id");
}

async function openSaved(page: Page, startUrl: string, definition: (uuid: string) => CaseDefinition): Promise<Page> {
  const { id, name } = definition("");
  const uuid = store.createCase(editor.workspaceId, id, name);
  store.saveSnapshot(uuid, definition(uuid), { expectedActiveRevisionId: null });
  editor.recorder.setCredentials({ username: PRACTICE_ACCOUNT.email, password: PRACTICE_ACCOUNT.password });
  await editor.controller.openTarget(startUrl);
  await openProject(page, editor);
  await editCase(page, id);
  return editor.controller.page!;
}

/** A case as it looks straight after a workbook import. */
function importedCase(uuid: string): CaseDefinition {
  return {
    schemaVersion: 1,
    kind: "case",
    uuid,
    id: "LOGIN-001",
    name: "Successful login",
    revisionId: "00000000-0000-4000-8000-000000000001",
    sections: [
      {
        id: "imported",
        name: "Imported steps",
        steps: [
          {
            id: "manual-1",
            kind: "manual",
            enabled: true,
            description: "1. Open the sign-in page.\n2. Enter the test account.\n3. Select Sign in.",
            expected: "The dashboard is shown.",
          },
          {
            id: "heading",
            kind: "assert",
            enabled: true,
            target: { role: "heading", name: "Dashboard" },
            property: "visibility",
            operator: "visible",
          },
        ],
      },
    ],
  };
}

test.beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "atomy-recordover-"));
  store = new WorkspaceStore(join(root, "workspace.sqlite"));
  editor = await startEditor({ store });
});

test.afterEach(async () => {
  await editor?.stop();
  store.close();
  rmSync(root, { recursive: true, force: true });
});

for (const target of TARGETS) {
  test.describe(`${target.name} replacing imported prose (ST-10.4, AT-02)`, () => {
    async function openImported(page: Page): Promise<Page> {
      const targetPage = await openSaved(page, `${target.url}/login`, importedCase);
      await expect(stepRows(page)).toHaveCount(2);
      return targetPage;
    }

    async function recordOverTheManualStep(page: Page, targetPage: Page): Promise<void> {
      await stepRows(page).first().click();
      await stepAction(page, "Record over");
      await expect(page.locator("#setup-note")).toHaveText("Recording starts at the beginning of the case.");
      await expect(page.getByRole("list", { name: "Runs first" })).toHaveCount(0);
      await startPreparedRecording(page, editor);

      await editor.recorder.fillConfirmed(targetPage, [
        { selector: "#email", credential: "qa.username" },
        { selector: "#password", credential: "qa.password" },
      ]);
      await targetPage.getByRole("button", { name: "Sign in" }).click();
      await targetPage.getByRole("heading", { name: "Dashboard" }).waitFor();

      await editor.panel.press("Stop");
      await expect(page.getByRole("heading", { name: "Replace step 1?" })).toBeVisible();
    }

    test("shows the original prose beside the proposed actions", async ({ page }) => {
      const targetPage = await openImported(page);
      await recordOverTheManualStep(page, targetPage);

      await expect(page.locator("#replace-original")).toContainText("1. Open the sign-in page.");
      const proposed = page.getByRole("list", { name: "Proposed steps" });
      await expect(proposed.getByRole("listitem")).toHaveCount(4);
      await expect(proposed.getByRole("listitem").first()).toContainText("Open");
      await expect(proposed.getByRole("listitem").last()).toContainText("Sign in");
    });

    test("cancelling leaves the imported case exactly as it was (AT-02)", async ({ page }) => {
      const targetPage = await openImported(page);
      await recordOverTheManualStep(page, targetPage);

      await page.locator("#cancel-replacement").click();
      await expect(page.locator("#replacement")).toHaveCount(0);

      await expect(stepRows(page)).toHaveCount(2);
      await expect(stepRows(page).first()).toContainText("1. Open the sign-in page.");
      await expect(page.locator("#unsaved-state")).toHaveCount(0);
    });

    test("accepting replaces the range and leaves other identities alone", async ({ page }) => {
      const targetPage = await openImported(page);
      await stepRows(page).nth(1).click();
      const checkId = await selectedId(page);

      await recordOverTheManualStep(page, targetPage);
      await page.locator("#accept-replacement").click();

      // The prose is gone, the recorded actions are in its place, the check is untouched.
      await expect(stepRows(page).first()).not.toContainText("1. Open the sign-in page.");
      await expect(stepRows(page).last()).toContainText("Dashboard");
      await stepRows(page).last().click();
      expect(await selectedId(page)).toBe(checkId);

      // Undo brings the imported prose back.
      await page.getByRole("button", { name: "Undo" }).click();
      await expect(stepRows(page).first()).toContainText("1. Open the sign-in page.");
      await expect(stepRows(page)).toHaveCount(2);
    });

    test("the original business wording survives in the saved case", async ({ page }) => {
      const targetPage = await openImported(page);
      await recordOverTheManualStep(page, targetPage);
      await page.locator("#accept-replacement").click();
      await saveCase(page);

      const uuid = store.listCases(editor.workspaceId)[0]!.uuid;
      // The first imported revision still holds the original prose, untouched.
      const history = store.history(uuid);
      expect(history.length).toBeGreaterThanOrEqual(2);
      const original = store.readRevision(history[0]!.revisionId)!;
      expect(original.sections[0]!.steps[0]!.description).toContain("1. Open the sign-in page.");
      expect(original.sections[0]!.steps[0]!.expected).toBe("The dashboard is shown.");
    });

    test("a manual-only case cannot pass (AT-02)", async () => {
      const workspace = store.listWorkspaces()[0]!;
      const uuid = store.createCase(workspace.id, "MANUAL-001", "Manual only");
      const definition = importedCase(uuid);
      const manualOnly: CaseDefinition = {
        ...definition,
        id: "MANUAL-001",
        sections: [
          { ...definition.sections[0]!, steps: [definition.sections[0]!.steps[0]!] },
        ],
      };
      store.saveSnapshot(uuid, manualOnly, { expectedActiveRevisionId: null });

      const record = await runCase(freezePlan(manualOnly, { baseUrl: target.url }), {
        headless: true,
      });

      expect(record.outcome).not.toBe("passed");
      expect(record.steps[0]?.status).toBe("manual-gap");
      expect(record.reason).toContain("manual");
    });
  });
}

for (const target of TARGETS) {
  test.describe(`${target.name} preparing the live page for an insertion (ST-11.2, REC-04)`, () => {
    /** The story's §8 case: sign in, then open account settings. */
    function settingsCase(uuid: string): CaseDefinition {
      return {
        schemaVersion: 1,
        kind: "case",
        uuid,
        id: "DASH-001",
        name: "Open account settings",
        revisionId: "00000000-0000-4000-8000-000000000011",
        sections: [
          {
            id: "main",
            name: "Main",
            steps: [
              { id: "open", kind: "action", enabled: true, action: "goto", value: `${target.url}/login` },
              {
                id: "email",
                kind: "action",
                enabled: true,
                action: "fill",
                target: { label: "Email" },
                value: "{credential: qa.username}",
              },
              {
                id: "password",
                kind: "action",
                enabled: true,
                action: "fill",
                target: { label: "Password" },
                value: "{credential: qa.password}",
              },
              {
                id: "sign-in",
                kind: "action",
                enabled: true,
                action: "click",
                target: { role: "button", name: "Sign in" },
              },
              {
                id: "settings",
                kind: "action",
                enabled: true,
                action: "click",
                target: { role: "button", name: "Account menu" },
              },
            ],
            instructions: [
              { id: "login-step", operationIds: ["open", "email", "password", "sign-in"], text: "Sign in." },
              { id: "settings-step", operationIds: ["settings"], text: "Open account settings." },
            ],
          },
        ],
      };
    }

    async function openSettingsCase(page: Page): Promise<Page> {
      const targetPage = await openSaved(page, `${target.url}/fixtures`, settingsCase);
      await collapseStep(page, 1);
      await expect(stepRows(page)).toHaveCount(2);
      return targetPage;
    }

    test("previews the setup, warns about the submission and runs nothing until confirmed", async ({
      page,
    }) => {
      const targetPage = await openSettingsCase(page);
      const before = targetPage.url();

      await stepRows(page).nth(1).click();
      await insertStep(page, "Record before");

      const setup = page.getByRole("list", { name: "Runs first" });
      await expect(setup.getByRole("listitem")).toHaveCount(4);
      await expect(setup.getByRole("listitem").first()).toContainText("Open");
      await expect(page.locator("#setup-warning")).toContainText("This submits again: Select the button “Sign in”.");
      // Nothing has been replayed: the browser is exactly where it was.
      expect(targetPage.url()).toBe(before);
      expect(editor.recorder.mode).toBe("idle");

      await page.locator("#cancel-setup").click();
      await expect(page.locator("#setup")).toHaveCount(0);
      expect(targetPage.url()).toBe(before);
      expect(editor.recorder.mode).toBe("idle");
      await expect(stepRows(page)).toHaveCount(2);
    });

    test("records the badge check into its place, then reaches the story's order (MVP-27)", async ({
      page,
    }) => {
      const targetPage = await openSettingsCase(page);

      await stepRows(page).nth(1).click();
      await insertStep(page, "Record before");
      await page.locator("#start-prepared-recording").click();

      const state = page.locator("#recording-here-heading");
      await expect(state).toHaveText("Getting the page ready");
      await expect(state).toHaveText("Recording in the browser", { timeout: 30_000 });
      await expect(targetPage.getByRole("heading", { name: "Dashboard" })).toBeVisible();
      expect(editor.recorder.preparing).toBe(false);

      // The story's §8 insertion: check the administrator badge and keep evidence.
      await editor.panel.pick(targetPage.getByText("Administrator", { exact: true }));
      await editor.panel.click("Add check");
      await expect
        .poll(() => editor.recorder.steps().some((entry) => entry.step.kind === "assert"))
        .toBe(true);
      await editor.panel.press("Take Screenshot");
      await saveStep(editor, { instruction: "Verify the administrator badge." });
      await editor.panel.press("Stop");

      // REC-04: one new step, in the position that was prepared for it.
      await expect(stepRows(page)).toHaveCount(3);
      await expect(stepRows(page).nth(1)).toContainText("Verify the administrator badge.");
      await expect(stepRows(page).nth(2)).toContainText("Open account settings.");
      // Nothing the setup did was captured: the sign-in is still one step.
      await expect(stepRows(page).nth(0)).toContainText("Sign in.");
      await expect(page.locator("#unsaved-state")).toBeVisible();

      // The recorder proposes the element; the analyst says what to check about it.
      await page.getByRole("button", { name: "Expand step 2" }).click();
      await stepRows(page).nth(2).click();
      await page.locator("#step-property").selectOption("text");
      await page.locator("#step-operator").selectOption("equals");
      await page.locator("#step-expected").fill("Administrator");
      await page.getByRole("button", { name: "Collapse step 2" }).click();

      // §9: the link check is built entirely in the editor, against the same case.
      await stepRows(page).nth(2).click();
      await insertStep(page, "Add before");
      const newStep = page.locator("#new-step");
      await newStep.getByRole("button", { name: "Add check" }).click();
      await newStep.getByLabel("Element", { exact: true }).fill("Account menu");
      await newStep.getByLabel("Instruction", { exact: true }).fill("Check the Account menu is visible.");
      await newStep.getByRole("button", { name: "Save Step" }).click();
      await expect(stepRows(page)).toHaveCount(4);

      // The link belongs before the badge, so one move puts it there.
      await stepRows(page).nth(2).click();
      await page.getByRole("button", { name: "Move up" }).click();

      // MVP-27: Login, link, badge, settings.
      await expect(stepRows(page).nth(0)).toContainText("Sign in.");
      await expect(stepRows(page).nth(1)).toContainText("Check the Account menu is visible.");
      await expect(stepRows(page).nth(2)).toContainText("Verify the administrator badge.");
      await expect(stepRows(page).nth(3)).toContainText("Open account settings.");

      // The insertion opens nothing of its own, and only a save publishes it.
      await saveCase(page);
      const saved = store.readActive(store.listCases(editor.workspaceId)[0]!.uuid)!;
      const gotos = saved.sections[0]!.steps.filter(
        (step) => step.kind === "action" && step.action === "goto",
      );
      expect(gotos).toHaveLength(1);
      // The badge's evidence travelled with the step it belongs to.
      expect(saved.sections[0]!.steps.some((step) => step.kind === "screenshot")).toBe(true);
    });

    test("a setup that fails pauses for manual correction and keeps the draft", async ({ page }) => {
      const targetPage = await openSettingsCase(page);
      // The application changed: the control the setup clicks is no longer there.
      await targetPage.getByLabel("Remove the account menu").check();

      await stepRows(page).nth(1).click();
      await insertStep(page, "Record after");
      await page.locator("#start-prepared-recording").click();

      await expect.poll(() => editor.recorder.mode, { timeout: 60_000 }).toBe("paused");
      expect(editor.recorder.insertion?.operationNumber).toBe(5);
      const stopped = page.locator("#insertion-stopped");
      await expect(stopped).toContainText("Could not reach the right page.");
      await expect(stopped).toContainText("Account menu");
      await editor.panel.waitForText("Action 5");

      // REC-04: the draft is exactly as it was, and nothing was recorded.
      await expect(stepRows(page)).toHaveCount(2);
      expect(editor.recorder.steps().filter((entry) => entry.sequences.length > 0)).toHaveLength(0);
    });

    test("recording at a position needs the case saved first", async ({ page }) => {
      await openSettingsCase(page);

      await stepRows(page).nth(1).click();
      await page.getByRole("button", { name: "Move up" }).click();
      await expect(page.locator("#unsaved-state")).toBeVisible();

      // PROJ-04: the setup replays the saved revision, so an unsaved move has to be
      // saved before the live page can be prepared from it.
      await page.getByRole("button", { name: "Insert step", exact: true }).click();
      for (const place of ["Record before", "Record after"]) {
        const item = page.getByRole("menuitem", { name: place });
        await expect(item).toBeDisabled();
        await expect(item).toContainText("Save first");
      }
    });

    test("record over prepares the page and opens nothing early", async ({ page }) => {
      const targetPage = await openSettingsCase(page);
      const before = targetPage.url();

      await stepRows(page).nth(1).click();
      await stepAction(page, "Record over");

      const setup = page.getByRole("list", { name: "Runs first" });
      await expect(setup.getByRole("listitem")).toHaveCount(4);
      expect(targetPage.url()).toBe(before);
      expect(editor.recorder.mode).toBe("idle");

      await startPreparedRecording(page, editor);
      await expect(targetPage.getByRole("heading", { name: "Dashboard" })).toBeVisible();
      await expect(page.locator("#recording-here")).toContainText("Do the new version of step 2");
    });
  });
}

for (const target of TARGETS) {
  test.describe(`${target.name} replacing near the end of a long case (ST-11.2, REC-04)`, () => {
    function longCase(uuid: string): CaseDefinition {
      const checks = Array.from({ length: 49 }, (_, index) => ({
        id: `check-${index + 1}`,
        kind: "assert" as const,
        enabled: true,
        target: { role: "heading", name: "Sign in" },
        property: "visibility" as const,
        operator: "visible" as const,
      }));
      return {
        schemaVersion: 1,
        kind: "case",
        uuid,
        id: "LONG-001",
        name: "Fifty steps",
        revisionId: "00000000-0000-4000-8000-000000000021",
        sections: [
          {
            id: "main",
            name: "Main",
            steps: [
              { id: "open", kind: "action", enabled: true, action: "goto", value: `${target.url}/login` },
              ...checks,
            ],
          },
        ],
      };
    }

    test("prepares the page from 48 earlier operations and keeps the list at fifty", async ({
      page,
    }) => {
      await openSaved(page, `${target.url}/fixtures`, longCase);
      const rows = stepRows(page);
      await expect(rows).toHaveCount(50);

      // Step 49 is near the end: everything before it has to replay first.
      await rows.nth(48).click();
      await stepAction(page, "Record over");
      const setup = page.getByRole("list", { name: "Runs first" });
      await expect(setup.getByRole("listitem")).toHaveCount(48);

      await startPreparedRecording(page, editor);

      const targetPage = editor.controller.page!;
      expect(new URL(targetPage.url()).pathname).toBe("/login");
      // One gesture that stays on the page, so the replacement is one operation.
      await targetPage.getByLabel("Email", { exact: true }).click();

      await editor.panel.press("Stop");
      await expect(page.getByRole("heading", { name: "Replace step 49?" })).toBeVisible();

      await page.locator("#accept-replacement").click();

      // One operation replaced one operation: the list is still fifty steps, and
      // none of the forty-eight setup operations joined the step.
      await expect(rows).toHaveCount(50);
      await expect(rows.nth(48)).toContainText("Email");
      await expect(page.locator("#unsaved-state")).toBeVisible();

      await page.getByRole("button", { name: "Undo" }).click();
      await expect(rows.nth(48)).toContainText("Check that the heading");
    });
  });
}
