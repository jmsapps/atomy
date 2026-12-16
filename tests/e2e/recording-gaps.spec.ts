import { expect, test } from "@playwright/test";
import { freezePlan, type CaseDefinition, type Step } from "@atomy/core";
import { runCase } from "@atomy/backend";
import { PRACTICE_ACCOUNT, PYSX_URL, VITE_URL } from "../support/practice.js";
import { openRecorderTarget, stepSummaries, type RecorderHarness } from "../support/recorder.js";
import { loginCase } from "../support/cases.js";

const TARGETS = [
  { name: "PYSX", url: PYSX_URL },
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
