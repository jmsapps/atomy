import { expect, test } from "@playwright/test";
import { freezePlan, type CaseDefinition, type Step } from "@atomy/core";
import { runCase } from "@atomy/backend";
import { PRACTICE_ACCOUNT, VITE_URL, resetPractice } from "../support/practice.js";
import { loginCase } from "../support/cases.js";
import { startEditor, type RunningEditor } from "../support/editor.js";
import "../support/chrome-types.js";

const CREDENTIALS = {
  username: PRACTICE_ACCOUNT.email,
  password: PRACTICE_ACCOUNT.password,
} as const;

const PLAN_OPTIONS = ["Starter", "Standard", "Premium"].join("\n");

/** Reach the settings form the Plan dropdown lives on, in the state asked for. */
function caseReachingPlan(checks: readonly Step[], variation = "default"): CaseDefinition {
  const base = loginCase();
  return {
    ...base,
    sections: [
      ...base.sections,
      {
        id: "settings",
        name: "Open settings",
        steps: [
          {
            id: "open-customers",
            kind: "action",
            enabled: true,
            action: "click",
            target: { role: "button", name: "Customers" },
          },
          {
            id: "open-record",
            kind: "action",
            enabled: true,
            action: "click",
            target: { role: "button", name: "View Ada Fairweather" },
          },
          {
            id: "with-variation",
            kind: "action",
            enabled: true,
            action: "goto",
            value: `${VITE_URL}/customers/CUS-0001?planOptions=${variation}`,
          },
        ],
      },
      { id: "checks", name: "Checks", steps: checks },
    ],
  };
}

function optionCheck(overrides: Partial<Step> = {}): Step {
  return {
    id: "plan-options",
    kind: "assert",
    enabled: true,
    target: { label: "Plan" },
    property: "options",
    operator: "containsExactly",
    expected: PLAN_OPTIONS,
    ...overrides,
  } as Step;
}

test.describe("checking the options a dropdown offers (ST-7.2, CHECK-01)", () => {
  test.beforeEach(async ({ page }) => {
    await resetPractice(page, VITE_URL);
  });

  test.afterEach(async ({ page }) => {
    await resetPractice(page, VITE_URL);
  });

  async function run(checks: readonly Step[], variation = "default") {
    return await runCase(freezePlan(caseReachingPlan(checks, variation), { baseUrl: VITE_URL }), {
      credentials: CREDENTIALS,
      headless: true,
      timeoutMs: 4000,
    });
  }

  test("passes on the recorded options and leaves the selection alone", async () => {
    const record = await run([
      optionCheck(),
      {
        id: "selection-kept",
        kind: "assert",
        enabled: true,
        target: { label: "Plan" },
        property: "value",
        operator: "equals",
        expected: "Premium",
      } as Step,
    ]);

    expect(record.outcome, record.reason ?? "").toBe("passed");
    expect(record.steps.find((step) => step.stepId === "plan-options")?.status).toBe("passed");
    expect(record.steps.find((step) => step.stepId === "selection-kept")?.status).toBe("passed");
  });

  test("a reordered list passes unordered and fails when order is required", async () => {
    const unordered = await run([optionCheck()], "reordered");
    expect(unordered.outcome, unordered.reason ?? "").toBe("passed");

    const ordered = await run(
      [optionCheck({ id: "ordered", requireOrder: true } as Partial<Step>)],
      "reordered",
    );
    expect(ordered.outcome).toBe("failed");
    const failure = ordered.steps.find((step) => step.stepId === "ordered");
    expect(failure?.observed).toContain("in a different order");
    expect(failure?.expected).toContain("in that order");
  });

  for (const variation of [
    { state: "missing", observed: "missing Standard" },
    { state: "extra", observed: "unexpected Enterprise" },
    { state: "duplicate", observed: "unexpected Standard" },
  ] as const) {
    test(`identifies a ${variation.state} label without changing the selection`, async () => {
      const record = await run([
        optionCheck(),
        {
          id: "selection-kept",
          kind: "assert",
          enabled: true,
          target: { label: "Plan" },
          property: "value",
          operator: "equals",
          expected: "Premium",
        } as Step,
      ], variation.state);

      expect(record.outcome).toBe("failed");
      expect(record.steps.find((step) => step.stepId === "plan-options")?.observed).toContain(
        variation.observed,
      );
      // CHECK-01: the check reads the list; it never selects anything.
      expect(record.steps.find((step) => step.stepId === "selection-kept")?.status).toBe(
        "unexecuted",
      );
    });
  }

  test("a check on something that is not a dropdown is an error, not a pass", async () => {
    const record = await run([
      optionCheck({ id: "not-a-dropdown", target: { role: "heading", name: "Ada Fairweather" } }),
    ]);

    expect(record.outcome).toBe("failed");
    expect(record.steps.find((step) => step.stepId === "not-a-dropdown")?.observed).toBe(
      "not a dropdown",
    );
  });
});

test.describe("offering the check at the dropdown (ST-7.2, REC-02)", () => {
  let editor: RunningEditor;

  test.afterEach(async () => {
    await editor?.stop();
  });

  test("prefills the observed labels for confirmation", async ({ page }) => {
    editor = await startEditor();
    await page.goto(editor.url);
    await page.getByLabel("Target URL").fill(`${VITE_URL}/login`);
    await page.getByRole("button", { name: "Open browser" }).click();
    await expect(page.getByText("Target open", { exact: true })).toBeVisible();

    const target = editor.controller.page!;
    await target.getByLabel("Email", { exact: true }).fill(PRACTICE_ACCOUNT.email);
    await target.getByLabel("Password", { exact: true }).fill(PRACTICE_ACCOUNT.password);
    await target.getByRole("button", { name: "Sign in" }).click();
    await target.getByRole("button", { name: "Customers", exact: true }).click();
    await target.getByRole("button", { name: "View Ada Fairweather" }).click();
    await target.getByRole("heading", { name: "Ada Fairweather" }).waitFor();

    await editor.recorder.start(target);

    const plan = target.getByLabel("Plan", { exact: true });
    await plan.scrollIntoViewIfNeeded();
    await target.keyboard.down("Control");
    await plan.click({ button: "right", force: true });
    await target.keyboard.up("Control");
    await expect.poll(async () => target.evaluate(() => window.__atomyMenuState?.()?.open)).toBe(true);

    // CHECK-01: a dropdown offers the options check, prefilled with what it shows.
    const picked = await target.evaluate(() => window.__atomyCheckEditor?.());
    expect(picked?.properties).toContain("options");

    await target.evaluate(() => window.__atomySelectProperty?.("options"));
    const prefilled = await target.evaluate(() => window.__atomyCheckEditor?.());
    expect(prefilled?.expected.split("\n")).toEqual(["Starter", "Standard", "Premium"]);
    expect(prefilled?.operators).toEqual(["containsExactly"]);

    await target.evaluate(() => window.__atomyConfirmCheck?.());
    await expect.poll(() => editor.recorder.steps().filter((e) => e.step.kind === "assert").length).toBe(1);

    const check = editor.recorder.steps().find((entry) => entry.step.kind === "assert");
    expect(check?.step).toMatchObject({ property: "options", operator: "containsExactly" });
    expect(check?.step.expected).toContain("Premium");

    await editor.recorder.cancel(target);
  });
});
