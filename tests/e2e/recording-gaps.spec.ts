import { expect, test, type Page } from "@playwright/test";
import { freezePlan, type CaseDefinition, type Step } from "@atomy/core";
import { runCase, WorkspaceStore } from "@atomy/backend";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PRACTICE_ACCOUNT, VITE_URL } from "../support/practice.js";
import { openRecorderTarget, stepSummaries, type RecorderHarness } from "../support/recorder.js";
import { saveStep, startEditor, type RunningEditor } from "../support/editor.js";
import {
  collapseStep,
  editCase,
  openProject,
  saveCase,
  startPreparedRecording,
  stepAction,
  stepRows,
} from "../support/manager.js";
import { loginCase } from "../support/cases.js";

const TARGETS = [
  { name: "Vite React", url: VITE_URL },
] as const;

const CREDENTIALS = {
  username: PRACTICE_ACCOUNT.email,
  password: PRACTICE_ACCOUNT.password,
} as const;

for (const target of TARGETS) {
  test.describe(`${target.name} gaps and deliberate actions (ST-8.4, AT-03)`, () => {
    let harness: RecorderHarness;

    test.afterEach(async () => {
      await harness?.stop();
    });

    test("a pause during setup becomes a visible manual gap that replay exposes", async () => {
      harness = await openRecorderTarget(`${target.url}/login`);
      const page = harness.page;
      await harness.session.start(page);

      await page.getByLabel("Email", { exact: true }).fill(PRACTICE_ACCOUNT.email);
      await page.getByLabel("Password", { exact: true }).click();

      // The analyst pauses and does required setup by hand.
      await harness.session.pause(page, "Paused to enter the password by hand.");
      await page.getByLabel("Password", { exact: true }).fill(PRACTICE_ACCOUNT.password);
      await expect.poll(() => harness.session.snapshot().gapFlagged).toBe(true);

      await harness.session.resume(page);

      // The gap is a manual step carrying its reason, not a silent hole.
      const manual = harness.session.steps().filter((entry) => entry.step.kind === "manual");
      expect(manual).toHaveLength(1);
      expect(manual[0]?.step.description).toContain("by hand");
      expect(manual[0]?.step.description).toContain("password");

      // The paused input did not become a step (AT-03).
      expect(JSON.stringify(harness.session.steps())).not.toContain(PRACTICE_ACCOUNT.password);

      await page.getByRole("button", { name: "Sign in" }).click();
      await page.getByRole("heading", { name: "Dashboard" }).waitFor();

      // A fresh run of what was recorded cannot pass: the gap is in the way.
      const recorded = harness.session.steps().map((entry) => entry.step);
      const record = await runCase(
        freezePlan(
          {
            schemaVersion: 1,
            kind: "case",
            uuid: "11111111-1111-4111-8111-111111111111",
            id: "GAP-001",
            name: "Recorded with a gap",
            revisionId: "22222222-2222-4222-8222-222222222222",
            sections: [{ id: "recorded", name: "Recorded", steps: recorded as Step[] }],
          },
          { baseUrl: target.url },
        ),
        { credentials: CREDENTIALS, headless: true, timeoutMs: 4000 },
      );

      expect(record.outcome).not.toBe("passed");
      const gap = record.steps.find((step) => step.status === "manual-gap");
      expect(gap).toBeDefined();
      expect(record.reason).toContain("manual");
    });

    test("a duplicate label is recorded as ambiguous and needs a scope", async () => {
      harness = await openRecorderTarget(`${target.url}/login`);
      const page = harness.page;

      await page.getByLabel("Email", { exact: true }).fill(PRACTICE_ACCOUNT.email);
      await page.getByLabel("Password", { exact: true }).fill(PRACTICE_ACCOUNT.password);
      await page.getByRole("button", { name: "Sign in" }).click();
      await page.getByRole("heading", { name: "Dashboard" }).waitFor();
      await page.getByRole("button", { name: "Customers", exact: true }).click();
      await page.getByRole("button", { name: "View Ada Fairweather" }).click();
      await page.getByRole("heading", { name: "Ada Fairweather" }).waitFor();

      await harness.session.start(page);
      // Both contact fieldsets carry a "Notes" textarea.
      await page.getByRole("group", { name: "Billing contact" }).getByLabel("Notes").fill("Edited");
      await page.getByLabel("Full name").click();

      await expect.poll(() => stepSummaries(harness.session).length).toBeGreaterThan(1);
      const notes = harness.session
        .steps()
        .find((entry) => entry.step.target?.label === "Notes");
      expect(notes?.step.ambiguous).toBe(true);
    });

    test("an ambiguous step resolves once it is scoped, and runs", async () => {
      const base = loginCase();
      const scoped: CaseDefinition = {
        ...base,
        sections: [
          ...base.sections,
          {
            id: "notes",
            name: "Notes",
            steps: [
              {
                id: "customers",
                kind: "action",
                enabled: true,
                action: "click",
                target: { role: "button", name: "Customers" },
              },
              {
                id: "open-ada",
                kind: "action",
                enabled: true,
                action: "click",
                target: { role: "button", name: "View Ada Fairweather" },
              },
              {
                id: "billing-notes",
                kind: "action",
                enabled: true,
                action: "fill",
                target: { label: "Notes" },
                scope: { role: "group", name: "Billing contact" },
                value: "Scoped edit",
              },
              {
                id: "confirm",
                kind: "assert",
                enabled: true,
                target: { label: "Notes" },
                scope: { role: "group", name: "Billing contact" },
                property: "value",
                operator: "equals",
                expected: "Scoped edit",
              },
            ],
          },
        ],
      };

      const record = await runCase(freezePlan(scoped, { baseUrl: target.url }), {
        credentials: CREDENTIALS,
        headless: true,
        timeoutMs: 6000,
      });

      expect(record.outcome, record.reason ?? "").toBe("passed");
      expect(record.steps.find((step) => step.stepId === "confirm")?.observed).toBe("Scoped edit");
    });

    test("an unscoped ambiguous step is blocked before launch", async () => {
      const base = loginCase();
      const unscoped: CaseDefinition = {
        ...base,
        sections: [
          ...base.sections,
          {
            id: "notes",
            name: "Notes",
            steps: [
              {
                id: "billing-notes",
                kind: "action",
                enabled: true,
                action: "fill",
                target: { label: "Notes" },
                ambiguous: true,
                value: "Ambiguous",
              },
            ],
          },
        ],
      };

      const record = await runCase(freezePlan(unscoped, { baseUrl: target.url }), {
        credentials: CREDENTIALS,
        headless: true,
      });
      expect(record.outcome).toBe("blocked");
      expect(record.reason).toContain("scoped");
    });

    test("scrollUntil stops at its condition and is bounded when it cannot be met", async () => {
      const base = loginCase();
      const reaching: CaseDefinition = {
        ...base,
        sections: [
          ...base.sections,
          {
            id: "scroll",
            name: "Scroll",
            steps: [
              {
                id: "reach-feed",
                kind: "action",
                enabled: true,
                action: "scrollUntil",
                target: { role: "heading", name: "Recent activity" },
              },
              {
                id: "in-view",
                kind: "assert",
                enabled: true,
                target: { role: "heading", name: "Recent activity" },
                property: "geometry",
                operator: "inViewport",
              },
            ],
          },
        ],
      };

      const reached = await runCase(freezePlan(reaching, { baseUrl: target.url }), {
        credentials: CREDENTIALS,
        headless: true,
        timeoutMs: 6000,
      });
      expect(reached.outcome, reached.reason ?? "").toBe("passed");

      const unreachable: CaseDefinition = {
        ...reaching,
        sections: [
          ...base.sections,
          {
            id: "scroll",
            name: "Scroll",
            steps: [
              {
                id: "never",
                kind: "action",
                enabled: true,
                action: "scrollUntil",
                target: { role: "heading", name: "No Such Section" },
              },
            ],
          },
        ],
      };

      const began = Date.now();
      const stopped = await runCase(freezePlan(unreachable, { baseUrl: target.url }), {
        credentials: CREDENTIALS,
        headless: true,
        timeoutMs: 2000,
      });
      expect(stopped.outcome).toBe("failed");
      expect(stopped.steps.find((step) => step.stepId === "never")?.reason).toContain("without reaching");
      // Bounded: it gave up rather than scrolling forever.
      expect(Date.now() - began).toBeLessThan(30_000);
    });
  });
}

for (const target of TARGETS) {
  test.describe(`${target.name} recovering an interrupted edit (ST-11.3, MVP-14)`, () => {
    let editor: RunningEditor;
    let root: string;
    let store: WorkspaceStore;

    /** A saved case whose second step opens the account menu. */
    function settingsCase(uuid: string): CaseDefinition {
      const base = loginCase({ uuid });
      return {
        ...base,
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

    async function openCase(page: Page): Promise<void> {
      const uuid = store.createCase(editor.workspaceId, "DASH-002", "Open account settings");
      store.saveSnapshot(uuid, settingsCase(uuid), { expectedActiveRevisionId: null });
      editor.recorder.setCredentials(CREDENTIALS);
      await editor.controller.openTarget(`${target.url}/fixtures`);
      await openProject(page, editor);
      await editCase(page, "DASH-002");
      await collapseStep(page, 1);
      await expect(stepRows(page)).toHaveCount(2);
    }

    /** Record over step 2 and confirm one step, so a checkpoint is written. */
    async function replaceAndCheckpoint(page: Page): Promise<void> {
      await stepRows(page).nth(1).click();
      await stepAction(page, "Record over");
      await startPreparedRecording(page, editor);
      await editor.controller.page!.getByRole("button", { name: "Account menu" }).click();
      await saveStep(editor, { instruction: "Open the account menu." });
      expect(editor.controller.desk!.panelOpen).toBe(false);
    }

    async function closeBrowser(): Promise<void> {
      await editor.controller.page!.close();
      await expect.poll(() => editor.controller.page).toBeNull();
    }

    async function reviewInterruptedEdit(page: Page): Promise<void> {
      await openProject(page, editor);
      const interrupted = page.locator(".interrupted");
      await expect(interrupted).toContainText("A recording for DASH-002 was interrupted.");
      await interrupted.getByRole("button", { name: "Review" }).click();
      await expect(page.locator("#recovered-edit")).toContainText("You were recording over step 2.");
      await collapseStep(page, 1);
    }

    test.beforeEach(async () => {
      root = mkdtempSync(join(tmpdir(), "atomy-editrecover-"));
      store = new WorkspaceStore(join(root, "workspace.sqlite"));
      editor = await startEditor({ store });
    });

    test.afterEach(async () => {
      await editor?.stop();
      store.close();
      rmSync(root, { recursive: true, force: true });
    });

    test("closing the browser mid-replacement keeps both sides, and cancelling restores the original", async ({
      page,
    }) => {
      await openCase(page);
      await replaceAndCheckpoint(page);

      // The browser goes away in the middle of the replacement.
      await closeBrowser();

      // REC-04 / MVP-14: both sides were checkpointed — the position and what it
      // would have replaced.
      const stored = store.listRecordings(editor.workspaceId);
      expect(stored).toHaveLength(1);
      const payload = JSON.parse(stored[0]!.payload) as {
        edit: { boundary: string; stepId: string; replacing: readonly string[] };
      };
      expect(payload.edit.boundary).toBe("replace");
      expect(payload.edit.stepId).toBe("settings");
      expect(payload.edit.replacing).toEqual(["settings"]);

      await reviewInterruptedEdit(page);

      // Review only: the position is named, the confirmed step is listed, and the
      // case is untouched. Nothing ran and no target was opened.
      await expect(
        page.getByRole("list", { name: "Steps you had recorded" }).getByRole("listitem"),
      ).toHaveText(["Open the account menu."]);
      await expect(stepRows(page)).toHaveCount(2);
      await expect(stepRows(page).nth(1)).toContainText("Open account settings.");
      expect(editor.controller.page).toBeNull();

      // Cancelling leaves the original case exactly as it was, with nothing waiting.
      await page.locator("#discard-recovered").click();
      await expect(page.locator("#recovered-edit")).toHaveCount(0);
      await expect(page.locator("#unsaved-state")).toHaveCount(0);
      expect(store.listRecordings(editor.workspaceId)).toEqual([]);
      expect(store.readActive(store.listCases(editor.workspaceId)[0]!.uuid)!.sections[0]!.steps)
        .toHaveLength(5);
    });

    test("preparing the recovered position again resumes once, with no stale operations", async ({
      page,
    }) => {
      await openCase(page);
      await replaceAndCheckpoint(page);
      await closeBrowser();
      await reviewInterruptedEdit(page);
      expect(editor.controller.page).toBeNull();
      expect(editor.recorder.mode).toBe("paused");
      await page.locator("#prepare-recovered").click();

      const setup = page.getByRole("list", { name: "Runs first" });
      await expect(setup.getByRole("listitem")).toHaveCount(4);
      expect(editor.controller.page).toBeNull();
      await startPreparedRecording(page, editor);

      // The interrupted attempt is gone: this recording starts with nothing in it.
      expect(editor.recorder.steps().filter((entry) => entry.sequences.length > 0)).toHaveLength(0);
      expect(store.listRecordings(editor.workspaceId)).toEqual([]);

      const targetPage = editor.controller.page!;
      await targetPage.getByRole("button", { name: "Account menu" }).click();
      await editor.panel.press("Stop");
      await page.locator("#accept-replacement").click();

      // Exactly one replacement landed, and nothing from the first attempt came back.
      await expect(stepRows(page)).toHaveCount(2);
      // The analyst's wording survives the replacement; the operation under it is new.
      await expect(stepRows(page).nth(1)).toContainText("Open account settings.");
      await expect(stepRows(page).nth(1)).toHaveAttribute("data-step-id", /account-menu/);
      await saveCase(page);
      const saved = store.readActive(store.listCases(editor.workspaceId)[0]!.uuid)!;
      expect(saved.sections[0]!.steps.filter((step) => step.target?.name === "Account menu"))
        .toHaveLength(1);
    });
  });
}
