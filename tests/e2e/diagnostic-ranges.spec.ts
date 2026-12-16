import { expect, test, type Page } from "@playwright/test";
import { freezePlan, type CaseDefinition } from "@atomy/core";
import { runCase, WorkspaceStore } from "@atomy/backend";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startEditor, type RunningEditor } from "../support/editor.js";
import { PRACTICE_ACCOUNT, PYSX_URL, VITE_URL } from "../support/practice.js";
import { loginCase } from "../support/cases.js";

const TARGETS = [
  { name: "PYSX", url: PYSX_URL },
  { name: "Vite React", url: VITE_URL },
] as const;

const CREDENTIALS = {
  username: PRACTICE_ACCOUNT.email,
  password: PRACTICE_ACCOUNT.password,
} as const;

let editor: RunningEditor;
let root: string;
let store: WorkspaceStore;

/** Three sections: credentials, submit, then a verification section. */
function multiSectionCase(uuid?: string): CaseDefinition {
  const base = loginCase(uuid === undefined ? {} : { uuid });
  return {
    ...base,
    sections: [
      ...base.sections,
      {
        id: "verify",
        name: "Verify the dashboard",
        steps: [
          {
            id: "account-menu",
            kind: "assert",
            enabled: true,
            target: { role: "button", name: "Account menu" },
            property: "visibility",
            operator: "visible",
          },
        ],
      },
    ],
  };
}

test.beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "atomy-range-"));
  store = new WorkspaceStore(join(root, "workspace.sqlite"));
  editor = await startEditor({ store });
});

test.afterEach(async () => {
  await editor?.stop();
  store.close();
  rmSync(root, { recursive: true, force: true });
});

for (const target of TARGETS) {
  test.describe(`${target.name} diagnostic ranges (ST-8.5)`, () => {
    test("a range through a step runs its setup in order and stays diagnostic", async () => {
      const plan = freezePlan(multiSectionCase(), {
        baseUrl: target.url,
        range: { throughStepId: "sign-in" },
      });

      // Setup is exactly the steps before the chosen one, in order.
      expect(plan.diagnostic).toBe(true);
      expect(plan.setupStepIds).toEqual(["open", "email", "password"]);
      expect(plan.steps.map((planned) => planned.stepId)).toEqual([
        "open",
        "email",
        "password",
        "sign-in",
      ]);

      const record = await runCase(plan, { credentials: CREDENTIALS, headless: true });
      expect(record.steps.every((step) => step.status === "passed")).toBe(true);
      // Every step passed, yet a partial range can never be a full pass.
      expect(record.outcome).toBe("incomplete");
      expect(record.reason).toContain("diagnostic");
    });

    test("replaying a section includes its preceding setup", async () => {
      const plan = freezePlan(multiSectionCase(), {
        baseUrl: target.url,
        range: { sectionId: "verify" },
      });

      // Everything in the two preceding sections runs as setup, in order.
      expect(plan.setupStepIds).toEqual(["open", "email", "password", "sign-in", "heading"]);
      expect(plan.steps.map((planned) => planned.stepId).at(-1)).toBe("account-menu");

      const record = await runCase(plan, { credentials: CREDENTIALS, headless: true });
      expect(record.steps.find((step) => step.stepId === "account-menu")?.status).toBe("passed");
      expect(record.outcome).toBe("incomplete");
    });

    test("warns that the setup repeats a submission", async () => {
      const plan = freezePlan(multiSectionCase(), {
        baseUrl: target.url,
        range: { sectionId: "verify" },
      });
      expect(plan.repeatedSubmissions.map((entry) => entry.stepId)).toEqual(["sign-in"]);
      expect(plan.repeatedSubmissions[0]?.instruction).toContain("Sign in");
    });

    test("a full run carries no diagnostic marking and can pass", async () => {
      const plan = freezePlan(multiSectionCase(), { baseUrl: target.url });
      expect(plan.diagnostic).toBe(false);
      expect(plan.setupStepIds).toEqual([]);

      const record = await runCase(plan, { credentials: CREDENTIALS, headless: true });
      expect(record.outcome, record.reason ?? "").toBe("passed");
    });

    test("the editor previews the setup and can be cancelled before anything runs", async ({
      page,
    }) => {
      const workspace = store.listWorkspaces()[0]!;
      const caseUuid = store.createCase(workspace.id, "LOGIN-001", "Successful login");
      store.saveSnapshot(caseUuid, multiSectionCase(caseUuid), { expectedActiveRevisionId: null });

      await page.goto(editor.url);
      await page.getByLabel("Username / Email").fill(PRACTICE_ACCOUNT.email);
      await page.getByLabel("Password", { exact: true }).fill(PRACTICE_ACCOUNT.password);
      await page.getByRole("button", { name: "Use these credentials" }).click();
      await page.getByLabel("Target URL").fill(`${target.url}/login`);
      await page.getByRole("button", { name: "Open target" }).click();
      await expect(page.getByText("Target open", { exact: true })).toBeVisible();

      await page.getByRole("button", { name: "Library", exact: true }).click();
      await page.getByRole("button", { name: "Open LOGIN-001" }).click();

      const steps = page.getByRole("listbox", { name: "Case steps" }).getByRole("option");
      // Choose a step in the middle, so the range is genuinely partial.
      await steps.filter({ hasText: "Check that the heading “Dashboard”" }).click();
      await page.getByRole("button", { name: "Run to here" }).click();

      // The preview names the setup in order and warns about the submission.
      const setup = page.getByRole("list", { name: "Setup that will run first" });
      await expect(setup.getByRole("listitem")).toHaveCount(4);
      await expect(setup.getByRole("listitem").first()).toContainText("Open /login.");
      await expect(page.locator("#range-warning")).toContainText("repeats 1 submission");
      await expect(page.locator("#range-note")).toContainText("cannot earn a full pass");

      // Cancelling runs nothing.
      await page.getByRole("button", { name: "Cancel", exact: true }).click();
      await expect(page.locator("#range-note")).toHaveCount(0);
      expect(store.listRuns(caseUuid)).toHaveLength(0);

      // Running the range records a diagnostic result.
      await steps.filter({ hasText: "Check that the heading “Dashboard”" }).click();
      await page.getByRole("button", { name: "Run to here" }).click();
      await page.getByRole("button", { name: "Run this range" }).click();
      await expect(page.locator("#run-outcome")).toContainText("Incomplete", { timeout: 60_000 });
      await expect(page.locator("#run-diagnostic")).toBeVisible();
      expect(store.listRuns(caseUuid)).toHaveLength(1);
      expect(store.listRuns(caseUuid)[0]?.outcome).toBe("incomplete");
    });
  });
}
