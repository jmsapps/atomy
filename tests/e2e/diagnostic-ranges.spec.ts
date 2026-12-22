import { expect, test, type Page } from "@playwright/test";
import {
  freezePlan,
  resolveSetup,
  type CaseDefinition,
  type EditPosition,
  type SetupPlan,
} from "@atomy/core";
import {
  credentialValues,
  executeAction,
  executeAssertion,
  runCase,
  WorkspaceStore,
} from "@atomy/backend";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startEditor, type RunningEditor } from "../support/editor.js";
import { PRACTICE_ACCOUNT, VITE_URL } from "../support/practice.js";
import { loginCase } from "../support/cases.js";

const TARGETS = [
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
      await page.getByRole("button", { name: "Open browser" }).click();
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

for (const target of TARGETS) {
  test.describe(`${target.name} setup boundaries for an edit (ST-11.1, EDIT-02)`, () => {
    const credentials = credentialValues({
      username: PRACTICE_ACCOUNT.email,
      password: PRACTICE_ACCOUNT.password,
    });

    /** Run exactly what the boundary resolved, at the live page, and nothing else. */
    async function replay(page: Page, setup: SetupPlan): Promise<void> {
      const execution = { page, baseUrl: target.url, credentials, timeoutMs: 10_000 };
      for (const planned of setup.setup) {
        if (planned.step.kind === "assert") await executeAssertion(execution, planned.step);
        else await executeAction(execution, planned.step);
      }
    }

    function at(position: EditPosition): SetupPlan {
      return resolveSetup(multiSectionCase(), {
        position,
        baseUrl: target.url,
        available: { credentials: ["qa.username", "qa.password"] },
      });
    }

    test("before the selected step leaves the page in front of it", async ({ page }) => {
      const setup = at({ boundary: "before", stepId: "sign-in" });
      expect(setup.blockers).toEqual([]);
      expect(setup.setup.map((planned) => planned.stepId)).toEqual(["open", "email", "password"]);

      await replay(page, setup);

      // The credentials are in, the submission has not happened: the edit lands here.
      await expect(page.getByLabel("Email", { exact: true })).toHaveValue(PRACTICE_ACCOUNT.email);
      await expect(page.getByRole("button", { name: "Sign in" })).toBeVisible();
      await expect(page.getByRole("heading", { name: "Dashboard" })).toHaveCount(0);
    });

    test("after the selected step includes it, so the page has moved on", async ({ page }) => {
      const setup = at({ boundary: "after", stepId: "sign-in" });
      expect(setup.setup.map((planned) => planned.stepId)).toEqual([
        "open",
        "email",
        "password",
        "sign-in",
      ]);

      await replay(page, setup);
      await expect(page.getByRole("heading", { name: "Dashboard" })).toBeVisible();
    });

    test("an invalid position executes nothing at all", async ({ page }) => {
      const setup = at({ boundary: "before", stepId: "no-such-step" });
      expect(setup.blockers.map((blocker) => blocker.kind)).toEqual(["invalid-position"]);
      expect(setup.setup).toEqual([]);

      await replay(page, setup);
      // Nothing ran, so nothing was opened.
      expect(page.url()).toBe("about:blank");
    });

    test("the setup warns that it repeats the submission it replays", () => {
      const setup = at({ boundary: "after", stepId: "sign-in" });
      expect(setup.repeatedSubmissions.map((entry) => entry.stepId)).toEqual(["sign-in"]);
    });
  });
}

for (const target of TARGETS) {
  test.describe(`${target.name} a breakpoint in diagnostic replay (ST-11.3, MVP-32)`, () => {
    /** The login case with Pause before marked on the sign-in click. */
    function withBreakpoint(uuid?: string): CaseDefinition {
      const base = uuid === undefined ? multiSectionCase() : multiSectionCase(uuid);
      return {
        ...base,
        sections: base.sections.map((section) => ({
          ...section,
          steps: section.steps.map((step) =>
            step.id === "sign-in" ? { ...step, pauseBefore: true } : step,
          ),
        })),
      };
    }

    test("a marked operation adds no step and no instruction of its own", () => {
      const plan = freezePlan(withBreakpoint(), { baseUrl: target.url });
      const marked = plan.steps.find((planned) => planned.stepId === "sign-in")!;

      expect(marked.step.pauseBefore).toBe(true);
      // MVP-32: the marker is not content. It leaves the instruction untouched and
      // creates nothing of its own in the plan.
      expect(marked.instruction).not.toContain("Pause");
      expect(plan.steps.map((planned) => planned.stepId)).toEqual([
        "open",
        "email",
        "password",
        "sign-in",
        "heading",
        "account-menu",
      ]);
    });

    test("an ordinary run passes straight through it and can still pass", async () => {
      const plan = freezePlan(withBreakpoint(), { baseUrl: target.url });
      let paused = 0;

      const record = await runCase(plan, {
        credentials: CREDENTIALS,
        headless: true,
        onPause: async () => {
          paused += 1;
        },
      });

      expect(paused).toBe(0);
      expect(record.outcome, record.reason ?? "").toBe("passed");
    });

    test("the editor waits at the breakpoint until the analyst continues", async ({ page }) => {
      const workspace = store.listWorkspaces()[0]!;
      const caseUuid = store.createCase(workspace.id, "PAUSE-001", "Stops at the sign-in");
      store.saveSnapshot(caseUuid, withBreakpoint(caseUuid), { expectedActiveRevisionId: null });

      await page.goto(editor.url);
      await page.getByLabel("Username / Email").fill(PRACTICE_ACCOUNT.email);
      await page.getByLabel("Password", { exact: true }).fill(PRACTICE_ACCOUNT.password);
      await page.getByRole("button", { name: "Use these credentials" }).click();
      await page.getByLabel("Target URL").fill(`${target.url}/login`);
      await page.getByRole("button", { name: "Open browser" }).click();
      await expect(page.getByText("Target open", { exact: true })).toBeVisible();

      await page.getByRole("button", { name: "Library", exact: true }).click();
      await page.getByRole("button", { name: "Open PAUSE-001" }).click();

      const steps = page.getByRole("listbox", { name: "Case steps" }).getByRole("option");
      await steps.filter({ hasText: "Check that the heading “Dashboard”" }).click();
      await page.getByRole("button", { name: "Run to here" }).click();
      await page.getByRole("button", { name: "Run this range" }).click();

      // MVP-32: the replay stops in front of the marked operation and waits.
      await expect(page.locator("#run-paused-step")).toContainText("Sign in", { timeout: 60_000 });
      // It is genuinely waiting: the run has not finished while the notice is up.
      await expect(page.locator("#cancel-run")).toBeEnabled();
      await expect(page.locator("#run-outcome")).not.toContainText("Incomplete");

      await page.locator("#resume-run").click();
      await expect(page.locator("#run-outcome")).toContainText("Incomplete", { timeout: 60_000 });
      await expect(page.locator("#run-paused")).toHaveCount(0);
      expect(store.listRuns(caseUuid)[0]?.outcome).toBe("incomplete");
    });

    test("a diagnostic replay stops in front of it and stays Incomplete", async () => {
      const plan = freezePlan(withBreakpoint(), {
        baseUrl: target.url,
        range: { throughStepId: "heading" },
      });
      const stops: string[] = [];

      const record = await runCase(plan, {
        credentials: CREDENTIALS,
        headless: true,
        onPause: async (planned) => {
          stops.push(planned.stepId);
        },
      });

      // It stopped once, in front of the operation that carries the marker, and the
      // operation itself still ran once the replay continued.
      expect(stops).toEqual(["sign-in"]);
      expect(record.steps.find((step) => step.stepId === "sign-in")?.status).toBe("passed");
      // EDIT-04: a partial range can never be a full pass, breakpoint or not.
      expect(record.outcome).toBe("incomplete");
      expect(record.steps.some((step) => step.instruction.includes("Pause"))).toBe(false);
    });
  });
}
