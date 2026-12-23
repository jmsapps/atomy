import { expect, test } from "@playwright/test";
import { freezePlan, type CaseDefinition, type Step } from "@atomy/core";
import { runCase } from "@atomy/backend";
import { chromium } from "playwright";
import { PRACTICE_ACCOUNT, VITE_URL, resetPractice } from "../support/practice.js";
import { loginCase } from "../support/cases.js";

const TARGETS = [
  { name: "Vite React", url: VITE_URL },
] as const;

const CREDENTIALS = {
  username: PRACTICE_ACCOUNT.email,
  password: PRACTICE_ACCOUNT.password,
} as const;

function sectionsWith(base: CaseDefinition, id: string, name: string, steps: readonly Step[]): CaseDefinition {
  return { ...base, sections: [...base.sections, { id, name, steps }] };
}

for (const target of TARGETS) {
  test.describe(`${target.name} outcomes and stopping (ST-7.3)`, () => {
    test("stops at the first failure so no later step reaches the application", async () => {
      // The check fails before the submit, so the application must never be signed in.
      const base = loginCase();
      const guarded: CaseDefinition = {
        ...base,
        sections: [
          base.sections[0]!,
          {
            id: "submit",
            name: "Sign in and verify",
            steps: [
              {
                id: "precondition",
                kind: "assert",
                enabled: true,
                target: { role: "heading", name: "Sign in" },
                property: "visibility",
                operator: "hidden",
              },
              {
                id: "sign-in",
                kind: "action",
                enabled: true,
                action: "click",
                target: { role: "button", name: "Sign in" },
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

      const record = await runCase(freezePlan(guarded, { baseUrl: target.url }), {
        credentials: CREDENTIALS,
        headless: true,
        timeoutMs: 2000,
      });

      expect(record.outcome).toBe("failed");
      expect(record.steps.find((step) => step.stepId === "precondition")?.status).toBe("failed");

      // Everything downstream is unexecuted, with the reason naming the failure.
      for (const stepId of ["sign-in", "heading"]) {
        const step = record.steps.find((entry) => entry.stepId === stepId);
        expect(step?.status).toBe("unexecuted");
        expect(step?.reason).toContain("precondition failed");
      }
    });

    test("cancelling keeps completed results and leaves the rest unexecuted", async () => {
      const controller = new AbortController();
      const plan = freezePlan(loginCase(), { baseUrl: target.url });

      // Cancel once the run is under way.
      const running = runCase(plan, {
        credentials: CREDENTIALS,
        headless: true,
        signal: controller.signal,
        onProgress: (step) => {
          if (step.stepId === "email") controller.abort();
        },
      });

      const record = await running;

      expect(record.outcome).toBe("cancelled");
      expect(record.reason).toContain("cancelled");

      const completed = record.steps.filter((step) => step.status === "passed");
      const abandoned = record.steps.filter((step) => step.status === "unexecuted");
      expect(completed.length).toBeGreaterThan(0);
      expect(abandoned.length).toBeGreaterThan(0);
      expect(completed.length + abandoned.length).toBe(record.steps.length);
      expect(record.steps.find((step) => step.stepId === "heading")?.status).toBe("unexecuted");
    });

    test("cancelling closes the active row instead of waiting it out", async () => {
      const controller = new AbortController();
      const stuck = sectionsWith(loginCase(), "stuck", "Stuck", [
        { id: "never", kind: "assert", enabled: true, property: "visibility", operator: "visible", target: { role: "heading", name: "Never shown" } },
      ]);
      const began = Date.now();
      const record = await runCase(freezePlan(stuck, { baseUrl: target.url }), {
        credentials: CREDENTIALS,
        headless: true,
        timeoutMs: 60_000,
        signal: controller.signal,
        onProgress: (step) => {
          if (step.stepId === "password") setTimeout(() => controller.abort(), 500);
        },
      });

      expect(record.outcome).toBe("cancelled");
      expect(Date.now() - began).toBeLessThan(30_000);
      expect(record.steps.at(-1)).toMatchObject({ stepId: "never", status: "unexecuted", errorCategory: "cancelled" });
    });

    test("a manual-only case is incomplete without launching a browser", async () => {
      const manual = loginCase();
      const byHand: CaseDefinition = {
        ...manual,
        sections: [{ id: "hand", name: "Hand", steps: [{ id: "inbox", kind: "manual", enabled: true, description: "Check the inbox." }] }],
      };
      const record = await runCase(freezePlan(byHand, { baseUrl: target.url }), {
        browsers: { launch: () => { throw new Error("no browser expected"); } } as never,
      });

      expect(record.outcome).toBe("incomplete");
      expect(record.browser).toBeNull();
    });

    test("an unavailable browser blocks the row", async () => {
      const record = await runCase(freezePlan(loginCase(), { baseUrl: target.url }), {
        credentials: CREDENTIALS,
        browsers: { launch: () => Promise.reject(new Error("missing")) } as never,
      });

      expect(record.outcome).toBe("blocked");
      expect(record.steps.every((step) => step.status === "unexecuted")).toBe(true);
    });

    test("an evidence-free run of actions alone cannot pass", async () => {
      const base = loginCase();
      const actionsOnly: CaseDefinition = {
        ...base,
        sections: base.sections.map((section) => ({
          ...section,
          steps: section.steps.filter((step) => step.kind !== "assert"),
        })),
      };

      const record = await runCase(freezePlan(actionsOnly, { baseUrl: target.url }), {
        credentials: CREDENTIALS,
        headless: true,
      });

      expect(record.steps.every((step) => step.status === "passed")).toBe(true);
      expect(record.outcome).toBe("incomplete");
      expect(record.reason).toBe("no behavioural check was executed");
    });

    test("a manual gap keeps an otherwise clean run out of a pass", async () => {
      const withGap = sectionsWith(loginCase(), "by-hand", "By hand", [
        { id: "inbox", kind: "manual", enabled: true, description: "Check the inbox for a notice." },
      ]);

      const record = await runCase(freezePlan(withGap, { baseUrl: target.url }), {
        credentials: CREDENTIALS,
        headless: true,
      });

      const gap = record.steps.find((step) => step.stepId === "inbox");
      expect(gap?.status).toBe("manual-gap");
      expect(gap?.reason).toContain("by hand");
      expect(record.outcome).toBe("incomplete");
      expect(record.reason).toContain("manual");
    });

    test("a state-changing action happens exactly once", async () => {
      const browser = await chromium.launch({ headless: true });
      const page = await browser.newPage();
      await resetPractice(page, target.url);
      await browser.close();

      // Paginating once must leave page 2, never page 3.
      const paginate = sectionsWith(loginCase(), "paginate", "Paginate", [
        {
          id: "customers",
          kind: "action",
          enabled: true,
          action: "click",
          target: { role: "button", name: "Customers" },
        },
        {
          id: "next",
          kind: "action",
          enabled: true,
          action: "click",
          target: { role: "button", name: "Next" },
        },
        {
          id: "page-two",
          kind: "assert",
          enabled: true,
          target: { name: "Page 2 of 3" },
          property: "visibility",
          operator: "visible",
        },
      ]);

      const record = await runCase(freezePlan(paginate, { baseUrl: target.url }), {
        credentials: CREDENTIALS,
        headless: true,
        timeoutMs: 5000,
      });

      expect(record.outcome, record.reason ?? "").toBe("passed");
      expect(record.steps.filter((step) => step.stepId === "next")).toHaveLength(1);
      expect(record.steps.find((step) => step.stepId === "page-two")?.status).toBe("passed");
    });
  });
}
