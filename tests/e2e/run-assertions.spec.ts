import { expect, test } from "@playwright/test";
import { freezePlan, type CaseDefinition, type Step } from "@atomy/core";
import { runCase } from "@atomy/backend";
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

/** A signed-in case with an immediate check and whatever extra checks are supplied. */
function dashboardCase(extra: readonly Step[]): CaseDefinition {
  const base = loginCase();
  return {
    ...base,
    sections: [
      ...base.sections,
      { id: "delayed", name: "Delayed content", steps: extra },
    ],
  };
}

for (const target of TARGETS) {
  test.describe(`${target.name} authored checks (ST-7.2)`, () => {
    test("a delayed element satisfies a visibility check within the timeout (AT-04)", async () => {
      const plan = freezePlan(
        dashboardCase([
          {
            id: "immediate",
            kind: "assert",
            enabled: true,
            target: { role: "button", name: "Account menu" },
            property: "visibility",
            operator: "visible",
          },
          {
            id: "pending",
            kind: "assert",
            enabled: true,
            target: { role: "heading", name: "Recent activity" },
            property: "visibility",
            operator: "visible",
          },
        ]),
        { baseUrl: target.url },
      );

      const record = await runCase(plan, {
        credentials: CREDENTIALS,
        headless: true,
        timeoutMs: 8000,
      });

      expect(record.outcome, record.reason ?? "").toBe("passed");
      const immediate = record.steps.find((step) => step.stepId === "immediate");
      const delayed = record.steps.find((step) => step.stepId === "pending");
      expect(delayed?.status).toBe("passed");
      expect(delayed?.observed).toBe("visible");

      // The delayed heading is not there when the check starts: it had to retry,
      // where the check on an already-present control did not.
      expect(delayed!.durationMs).toBeGreaterThan(immediate!.durationMs + 200);
    });

    test("a control whose node is replaced still resolves (FW-04)", async () => {
      const plan = freezePlan(
        dashboardCase([
          {
            id: "before",
            kind: "assert",
            enabled: true,
            target: { role: "button", name: "Refresh activity" },
            property: "visibility",
            operator: "visible",
          },
          {
            id: "after",
            kind: "assert",
            enabled: true,
            target: { role: "heading", name: "Recent activity" },
            property: "visibility",
            operator: "visible",
          },
          {
            id: "replaced",
            kind: "assert",
            enabled: true,
            target: { role: "button", name: "Refresh activity" },
            property: "visibility",
            operator: "visible",
          },
        ]),
        { baseUrl: target.url },
      );

      const record = await runCase(plan, {
        credentials: CREDENTIALS,
        headless: true,
        timeoutMs: 8000,
      });

      expect(record.outcome, record.reason ?? "").toBe("passed");
      // The same locator resolves the control before and after its node is replaced.
      expect(record.steps.find((step) => step.stepId === "before")?.status).toBe("passed");
      expect(record.steps.find((step) => step.stepId === "replaced")?.status).toBe("passed");
    });

    test("a wrong expected text fails at its own step with expected and observed", async () => {
      const base = loginCase();
      const wrong: CaseDefinition = {
        ...base,
        sections: [
          ...base.sections,
          {
            id: "text",
            name: "Check the heading text",
            steps: [
              {
                id: "heading-text",
                kind: "assert",
                enabled: true,
                target: { role: "heading", name: "Dashboard" },
                property: "text",
                operator: "equals",
                expected: "Dashboards",
              },
            ],
          },
        ],
      };

      const record = await runCase(freezePlan(wrong, { baseUrl: target.url }), {
        credentials: CREDENTIALS,
        headless: true,
        timeoutMs: 3000,
      });

      expect(record.outcome).toBe("failed");
      const failure = record.steps.find((step) => step.stepId === "heading-text");
      expect(failure?.status).toBe("failed");
      expect(failure?.expected).toBe("Dashboards");
      expect(failure?.observed).toBe("Dashboard");
      expect(failure?.errorCategory).toBe("assertion");
      expect(failure?.reason).toContain("expected Dashboards, observed Dashboard");

      // Only that step failed; everything before it passed.
      const earlier = record.steps.slice(0, record.steps.indexOf(failure!));
      expect(earlier.every((step) => step.status === "passed")).toBe(true);
    });

    test("correcting the expectation makes the same case pass", async () => {
      const base = loginCase();
      const corrected: CaseDefinition = {
        ...base,
        sections: [
          ...base.sections,
          {
            id: "text",
            name: "Check the heading text",
            steps: [
              {
                id: "heading-text",
                kind: "assert",
                enabled: true,
                target: { role: "heading", name: "Dashboard" },
                property: "text",
                operator: "equals",
                expected: "Dashboard",
              },
            ],
          },
        ],
      };

      const record = await runCase(freezePlan(corrected, { baseUrl: target.url }), {
        credentials: CREDENTIALS,
        headless: true,
        timeoutMs: 3000,
      });

      expect(record.outcome, record.reason ?? "").toBe("passed");
      expect(record.steps.find((step) => step.stepId === "heading-text")?.observed).toBe("Dashboard");
    });

    test("supports the other confirmed operators against live controls", async () => {
      const base = loginCase();
      const checks: CaseDefinition = {
        ...base,
        sections: [
          ...base.sections,
          {
            id: "operators",
            name: "Other checks",
            steps: [
              {
                id: "contains",
                kind: "assert",
                enabled: true,
                target: { role: "button", name: "Account menu" },
                property: "text",
                operator: "contains",
                expected: "Account",
              },
              {
                id: "enabled",
                kind: "assert",
                enabled: true,
                target: { role: "button", name: "Account menu" },
                property: "state",
                operator: "enabled",
              },
              {
                id: "hidden",
                kind: "assert",
                enabled: true,
                target: { role: "heading", name: "Sign in" },
                property: "visibility",
                operator: "hidden",
              },
            ],
          },
        ],
      };

      const record = await runCase(freezePlan(checks, { baseUrl: target.url }), {
        credentials: CREDENTIALS,
        headless: true,
        timeoutMs: 3000,
      });

      expect(record.outcome, record.reason ?? "").toBe("passed");
      expect(record.steps.find((step) => step.stepId === "hidden")?.observed).toBe("detached");
    });

    test("an unresolvable target is an error, never a quiet pass", async () => {
      const base = loginCase();
      const broken: CaseDefinition = {
        ...base,
        sections: [
          ...base.sections,
          {
            id: "bad",
            name: "Unresolvable",
            steps: [
              {
                id: "missing",
                kind: "assert",
                enabled: true,
                target: { role: "heading", name: "No Such Heading" },
                property: "visibility",
                property: "visibility",
            operator: "visible",
              },
            ],
          },
        ],
      };

      const record = await runCase(freezePlan(broken, { baseUrl: target.url }), {
        credentials: CREDENTIALS,
        headless: true,
        timeoutMs: 2000,
      });

      expect(record.outcome).toBe("failed");
      const failure = record.steps.find((step) => step.stepId === "missing");
      expect(failure?.status).toBe("failed");
      expect(failure?.observed).toBe("detached");
    });
  });
}
