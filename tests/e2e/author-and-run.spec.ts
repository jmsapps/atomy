import { expect, test } from "@playwright/test";
import { WorkspaceStore } from "@atomy/backend";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { publishCase, startEditor, stopRecording, type RunningEditor } from "../support/editor.js";
import {
  collapseStep,
  editCase,
  expectOutcome,
  goBack,
  insertStep,
  openBrowserAt,
  openProject,
  runCase as runFromRow,
  saveCase,
  stepRows,
} from "../support/manager.js";
import { PRACTICE_ACCOUNT, VITE_URL } from "../support/practice.js";
import { randomUUID } from "node:crypto";
import { runCase } from "../../packages/backend/src/runner.js";
import {
  SCHEMA_VERSION,
  draftFromRecording,
  draftToDefinition,
  freezePlan,
  resolveInstructions,
  type CaseDefinition,
} from "@atomy/core";
import { openRecorderTarget, type RecorderHarness } from "../support/recorder.js";

const TARGETS = [
  { name: "Vite React", url: VITE_URL },
] as const;

let editor: RunningEditor;
let root: string;
let store: WorkspaceStore;

test.beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "atomy-author-"));
  store = new WorkspaceStore(join(root, "workspace.sqlite"));
  editor = await startEditor({ store });
});

test.afterEach(async () => {
  await editor?.stop();
  store.close();
  rmSync(root, { recursive: true, force: true });
});

for (const target of TARGETS) {
  test.describe(`${target.name} author and run (ST-7.5)`, () => {
    test("records, checks, saves and runs a case from an empty project", async ({ page }) => {
      editor.recorder.setCredentials({ username: PRACTICE_ACCOUNT.email, password: PRACTICE_ACCOUNT.password });
      await openProject(page, editor);
      await expect(page.getByText("No cases yet")).toBeVisible();
      await openBrowserAt(page, editor, `${target.url}/login`);

      await editor.panel.press("Record");
      await expect.poll(() => editor.recorder.mode).toBe("recording");
      const targetPage = editor.controller.page!;
      await editor.recorder.fillConfirmed(targetPage, [
        { selector: "#email", credential: "qa.username" },
        { selector: "#password", credential: "qa.password" },
      ]);
      await expect(targetPage.getByLabel("Email", { exact: true })).toHaveValue(PRACTICE_ACCOUNT.email);
      await expect(targetPage.getByLabel("Password", { exact: true })).toHaveValue(PRACTICE_ACCOUNT.password);
      await targetPage.getByRole("button", { name: "Sign in" }).click();
      await targetPage.getByRole("heading", { name: "Dashboard" }).waitFor();
      await stopRecording(editor, page, "Sign in with the practice account.");
      await publishCase(editor, "Successful login", "LOGIN-001");

      await editCase(page, "LOGIN-001");
      await expect(page.getByRole("heading", { name: "Successful login", level: 1 })).toBeVisible();
      await expect(stepRows(page).filter({ hasText: "Enter the session" })).toHaveCount(2);
      await collapseStep(page, 1);
      await expect(stepRows(page)).toHaveText([/Sign in with the practice account\./]);
      await insertStep(page, "Add after");
      await page.getByRole("button", { name: "Add check", exact: true }).click();
      await page.getByLabel("Element", { exact: true }).fill("Dashboard");
      await page.getByLabel("Check", { exact: true }).selectOption("text");
      await page.getByLabel("Must be", { exact: true }).selectOption("equals");
      await page.getByLabel("Expected value", { exact: true }).fill("Dashboards");
      await page.getByRole("button", { name: "Save Step", exact: true }).click();
      await expect(stepRows(page)).toHaveCount(2);
      const editorText = await page.locator("#case-editor").innerText();
      expect(editorText).not.toContain(PRACTICE_ACCOUNT.password);
      expect(editorText).not.toContain("{credential:");
      await saveCase(page);
      await goBack(page);

      await runFromRow(page, "LOGIN-001");
      await expectOutcome(page, "Failed");
      const failedRow = page.getByRole("table", { name: "Run results" }).getByRole("row").filter({ hasText: "Failed" });
      await expect(failedRow).toHaveCount(1);
      await expect(failedRow.getByRole("cell").nth(2)).toContainText("Dashboards");
      await expect(failedRow.getByRole("cell").nth(3)).toContainText(/Dashboard(?!s)/);

      await page.getByRole("button", { name: "Edit failing step" }).click();
      await expect(page.getByLabel("Expected value", { exact: true })).toHaveValue("Dashboards");
      await page.getByLabel("Expected value", { exact: true }).fill("Dashboard");
      await saveCase(page);
      const stepTexts = (await stepRows(page).allInnerTexts()).filter((text) => /^\d+\s/.test(text));
      await goBack(page);
      await page.getByRole("button", { name: "Run again" }).click();
      await expectOutcome(page, "Passed");

      const caseUuid = store.listCases(editor.workspaceId)[0]!.uuid;
      const runs = store.listRuns(caseUuid);
      expect(runs).toHaveLength(2);
      const latest = store.readRun(runs[0]!.runId)!;
      expect(latest.outcome).toBe("passed");
      const executed = latest.steps.map((step) => step.instruction);
      expect(stepTexts).toHaveLength(2);
      expect(stepTexts[0]).toContain("Sign in with the practice account.");
      expect(stepTexts[1]).toContain(executed.at(-1)!);
      expect(executed.join(" ")).toContain("the session username");
      expect(executed.join(" ")).toContain("the session password");
      expect(executed.join(" ")).not.toContain(PRACTICE_ACCOUNT.password);

      // The older run kept its own failure.
      const earlier = store.readRun(runs[1]!.runId)!;
      expect(earlier.outcome).toBe("failed");
      expect(earlier.stale).toBe(true);
    });
  });
}

test.describe("one reviewed instruction, saved and replayed (ST-3.2)", () => {
  const RESET = `${VITE_URL}/login`;

  async function recordOneInstruction(): Promise<{
    harness: RecorderHarness;
    draft: ReturnType<typeof draftFromRecording>["draft"];
  }> {
    const harness = await openRecorderTarget(RESET);
    const page = harness.page;
    await harness.session.start(page);

    // Navigate, confirm a heading check and take one clean screenshot.
    const { panel } = harness;
    await panel.pick(page.getByRole("heading", { name: "Sign in" }));
    await panel.choose("Property", "Text");
    await panel.click("Add check");
    await expect
      .poll(() => harness.session.steps().some((entry) => entry.step.kind === "assert"))
      .toBe(true);

    await harness.session.captureCheckpoint(page, { caption: "the sign-in page" });

    // REC-03: Save Step collects everything since the last boundary into one
    // numbered instruction, then Stop ends the recording for review.
    expect(await harness.session.requestSaveStep(page)).toBe(true);
    const boundary = await harness.session.confirmSaveStep(page, {
      text: "Open the sign-in page and confirm its heading.",
      expectedResult: "The heading reads “Sign in”.",
    });
    expect(boundary).not.toBeNull();
    expect(harness.session.pendingOperations).toBe(0);

    await harness.session.finish(page);

    const recorded = draftFromRecording(
      harness.session.steps(),
      harness.session.boundaries,
      "First check",
    );
    expect(recorded.blocks).toEqual([]);
    return { harness, draft: recorded.draft };
  }

  test("publishes one numbered instruction holding navigation, check and evidence", async () => {
    const { harness, draft } = await recordOneInstruction();
    try {
      const instructions = resolveInstructions(draft.sections[0]!);
      expect(instructions).toHaveLength(1);
      expect(instructions[0]!.text).toBe("Open the sign-in page and confirm its heading.");
      expect(instructions[0]!.expectedResult).toBe("The heading reads “Sign in”.");

      const kinds = draft.sections[0]!.steps.map((step) => step.kind);
      expect(kinds).toContain("action");
      expect(kinds).toContain("assert");
      expect(kinds).toContain("screenshot");
      expect(instructions[0]!.operationIds).toEqual(draft.sections[0]!.steps.map((step) => step.id));

      // T-1: the published revision is a schema 2 root carrying that boundary.
      const uuid = store.createCase(editor.workspaceId, "M1-001", "First check");
      const definition = draftToDefinition(draft, {
        uuid,
        id: "M1-001",
        revisionId: randomUUID(),
      }) as CaseDefinition;
      const saved = store.saveSnapshot(uuid, definition, { expectedActiveRevisionId: null });

      expect(saved.number).toBe(1);
      expect(saved.parents).toEqual([]);
      expect(store.readActive(uuid)?.schemaVersion).toBe(SCHEMA_VERSION);
      expect(resolveInstructions(store.readActive(uuid)!.sections[0]!)).toHaveLength(1);

      // No secret, and no Atomy control, reached the saved definition.
      const serialized = JSON.stringify(store.readActive(uuid));
      expect(serialized).not.toContain("data-atomy");
      expect(serialized).not.toContain("Take Screenshot");
      expect(serialized).not.toContain(PRACTICE_ACCOUNT.password);
    } finally {
      await harness.stop();
    }
  });

  test("replays clean, fails on a wrong expectation and shows no controls", async () => {
    const { harness, draft } = await recordOneInstruction();
    await harness.stop();

    const uuid = store.createCase(editor.workspaceId, "M1-002", "First check");
    const definition = draftToDefinition(draft, {
      uuid,
      id: "M1-002",
      revisionId: randomUUID(),
    }) as CaseDefinition;

    const plan = freezePlan(definition, { baseUrl: VITE_URL, environmentLabel: "practice" });
    const passed = await runCase(plan, { headless: true });
    expect(passed.outcome).toBe("passed");
    expect(passed.steps.every((step) => step.status !== "failed")).toBe(true);

    // RUN-03: a wrong expected heading fails at the check, not before it.
    const wrong: CaseDefinition = {
      ...definition,
      revisionId: randomUUID(),
      sections: definition.sections.map((section) => ({
        ...section,
        steps: section.steps.map((step) =>
          step.kind === "assert"
            ? { ...step, operator: "equals" as const, property: "text" as const, expected: "Dashboard" }
            : step,
        ),
      })),
    };
    const failed = await runCase(
      freezePlan(wrong, { baseUrl: VITE_URL, environmentLabel: "practice" }),
      { headless: true },
    );
    expect(failed.outcome).toBe("failed");
    const failing = failed.steps.find((step) => step.status === "failed");
    expect(failing?.instruction.toLowerCase()).toContain("check");
    expect(failed.steps.filter((step) => step.status === "failed")).toHaveLength(1);

    // REC-01: replay runs the application alone. No strip, no bridge, no session.
    const replayed = JSON.stringify(passed);
    expect(replayed).not.toContain("data-atomy");
    expect(replayed).not.toContain("Save Step");
  });
});
