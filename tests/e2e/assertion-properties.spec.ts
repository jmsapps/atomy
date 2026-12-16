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

function withChecks(checks: readonly Step[]): CaseDefinition {
  const base = loginCase();
  return { ...base, sections: [...base.sections, { id: "checks", name: "Checks", steps: checks }] };
}

for (const target of TARGETS) {
  test.describe(`${target.name} behavioural checks (ST-8.2)`, () => {
    async function run(checks: readonly Step[], timeoutMs = 4000) {
      return await runCase(freezePlan(withChecks(checks), { baseUrl: target.url }), {
        credentials: CREDENTIALS,
        headless: true,
        timeoutMs,
      });
    }

    test("evaluates every property against the signed-in page", async () => {
      const record = await run([
        {
          id: "state-enabled",
          kind: "assert",
          enabled: true,
          target: { role: "button", name: "Account menu" },
          property: "state",
          operator: "enabled",
        },
        {
          id: "count-one",
          kind: "assert",
          enabled: true,
          target: { role: "button", name: "Account menu" },
          property: "count",
          operator: "equals",
          expected: "1",
        },
        {
          id: "url-contains",
          kind: "assert",
          enabled: true,
          property: "url",
          operator: "contains",
          expected: "/dashboard",
        },
        {
          id: "geometry",
          kind: "assert",
          enabled: true,
          target: { role: "heading", name: "Dashboard" },
          property: "geometry",
          operator: "inViewport",
        },
        {
          id: "text-matches",
          kind: "assert",
          enabled: true,
          target: { role: "heading", name: "Dashboard" },
          property: "text",
          operator: "matches",
          expected: "^Dash",
        },
      ]);

      expect(record.outcome, record.reason ?? "").toBe("passed");
      expect(record.steps.find((step) => step.stepId === "count-one")?.observed).toBe("1");
      expect(record.steps.find((step) => step.stepId === "url-contains")?.observed).toContain(
        "/dashboard",
      );
      expect(record.steps.find((step) => step.stepId === "geometry")?.observed).toBe("in the viewport");
    });

    test("distinguishes hidden from detached", async () => {
      // The sign-in heading is gone from the dashboard entirely.
      const detached = await run([
        {
          id: "gone",
          kind: "assert",
          enabled: true,
          target: { role: "heading", name: "Sign in" },
          property: "visibility",
          operator: "detached",
        },
      ]);
      expect(detached.outcome, detached.reason ?? "").toBe("passed");
      expect(detached.steps.find((step) => step.stepId === "gone")?.observed).toBe("detached");

      // Asking for "visible" on the same missing element fails.
      const missing = await run([
        {
          id: "gone",
          kind: "assert",
          enabled: true,
          target: { role: "heading", name: "Sign in" },
          property: "visibility",
          operator: "visible",
        },
      ]);
      expect(missing.outcome).toBe("failed");
      expect(missing.steps.find((step) => step.stepId === "gone")?.observed).toBe("detached");
    });

    test("reports a wrong count with the number it actually saw", async () => {
      const record = await run([
        {
          id: "too-many",
          kind: "assert",
          enabled: true,
          target: { role: "button", name: "Account menu" },
          property: "count",
          operator: "greaterThan",
          expected: "5",
        },
      ]);
      expect(record.outcome).toBe("failed");
      const failure = record.steps.find((step) => step.stepId === "too-many");
      expect(failure?.expected).toBe("more than 5 matches");
      expect(failure?.observed).toBe("1");
    });

    test("respects case and whitespace options", async () => {
      const caseSensitive = await run([
        {
          id: "lower",
          kind: "assert",
          enabled: true,
          target: { role: "heading", name: "Dashboard" },
          property: "text",
          operator: "equals",
          expected: "dashboard",
        },
      ]);
      expect(caseSensitive.outcome).toBe("failed");

      const ignoringCase = await run([
        {
          id: "lower",
          kind: "assert",
          enabled: true,
          target: { role: "heading", name: "Dashboard" },
          property: "text",
          operator: "equals",
          expected: "dashboard",
          caseSensitive: false,
        },
      ]);
      expect(ignoringCase.outcome, ignoringCase.reason ?? "").toBe("passed");
    });

    test("an incompatible operator fails validation before the page is read", async () => {
      const record = await run([
        {
          id: "bad",
          kind: "assert",
          enabled: true,
          target: { role: "heading", name: "Dashboard" },
          property: "visibility",
          operator: "contains",
          expected: "Dash",
        },
      ]);
      expect(record.outcome).toBe("blocked");
      expect(record.reason).toContain("cannot be used with visibility");
    });

    test("a credential check reports only its empty state, never the value", async () => {
      const base = loginCase();
      // Check the password field before anything is typed into it.
      const earlyCheck: CaseDefinition = {
        ...base,
        sections: [
          {
            id: "credentials",
            name: "Enter credentials",
            steps: [
              base.sections[0]!.steps[0]!,
              {
                id: "password-empty",
                kind: "assert",
                enabled: true,
                target: { label: "Password" },
                property: "value",
                operator: "empty",
              },
              ...base.sections[0]!.steps.slice(1),
              {
                id: "password-set",
                kind: "assert",
                enabled: true,
                target: { label: "Password" },
                property: "value",
                operator: "nonempty",
              },
            ],
          },
          base.sections[1]!,
        ],
      };

      const record = await runCase(freezePlan(earlyCheck, { baseUrl: target.url }), {
        credentials: CREDENTIALS,
        headless: true,
        timeoutMs: 4000,
      });

      expect(record.outcome, record.reason ?? "").toBe("passed");
      expect(record.steps.find((step) => step.stepId === "password-empty")?.observed).toBe("empty");
      expect(record.steps.find((step) => step.stepId === "password-set")?.observed).toBe("nonempty");
      expect(JSON.stringify(record)).not.toContain(PRACTICE_ACCOUNT.password);
    });

    test("honours a per-step timeout and reports the last observation", async () => {
      const began = Date.now();
      const record = await run(
        [
          {
            id: "never",
            kind: "assert",
            enabled: true,
            target: { role: "heading", name: "Dashboard" },
            property: "text",
            operator: "equals",
            expected: "Never going to match",
            timeoutMs: 1200,
          },
        ],
        8000,
      );
      const elapsed = Date.now() - began;

      expect(record.outcome).toBe("failed");
      const failure = record.steps.find((step) => step.stepId === "never");
      expect(failure?.observed).toBe("Dashboard");
      // The step's own budget applied, not the run's larger one.
      expect(failure!.durationMs).toBeGreaterThanOrEqual(1000);
      expect(failure!.durationMs).toBeLessThan(5000);
      expect(elapsed).toBeLessThan(20_000);
    });
  });
}
