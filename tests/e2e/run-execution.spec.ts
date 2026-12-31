import { expect, test } from "@playwright/test";
import { freezePlan, preflight, type Step } from "@atomy/core";
import { runCase } from "@atomy/backend";
import { PRACTICE_ACCOUNT, ALT_VITE_URL, VITE_URL } from "../support/practice.js";
import { appendStep, loginCase, withSteps } from "../support/cases.js";

const TARGETS = [
  { name: "Vite React", url: VITE_URL, other: ALT_VITE_URL },
] as const;

const CREDENTIALS = {
  username: PRACTICE_ACCOUNT.email,
  password: PRACTICE_ACCOUNT.password,
} as const;

for (const target of TARGETS) {
  test.describe(`${target.name} immutable run plans (ST-7.1)`, () => {
    test("runs the same frozen case twice in separate contexts", async () => {
      const plan = freezePlan(loginCase(), { baseUrl: target.url, environmentLabel: "Practice" });

      const first = await runCase(plan, { credentials: CREDENTIALS, headless: true });
      const second = await runCase(plan, { credentials: CREDENTIALS, headless: true });

      for (const record of [first, second]) {
        expect(record.outcome, record.reason ?? "").toBe("passed");
        expect(record.steps.map((step) => step.stepId)).toEqual([
          "open",
          "email",
          "password",
          "sign-in",
          "heading",
        ]);
        expect(record.steps.every((step) => step.status === "passed")).toBe(true);
      }

      // Separate runs, separate identities, and no shared session: the second run
      // had to sign in again rather than finding itself already signed in.
      expect(second.runId).not.toBe(first.runId);
      expect(second.steps.find((step) => step.stepId === "sign-in")?.status).toBe("passed");
      expect(first.revisionId).toBe(second.revisionId);
    });

    test("an edit made mid-run cannot change what the run does", async () => {
      const original = loginCase();
      const plan = freezePlan(original, { baseUrl: target.url });

      // The case is edited while the run is in flight.
      const running = runCase(plan, { credentials: CREDENTIALS, headless: true });
      const edited = appendStep(original, "submit", {
        id: "extra",
        kind: "action",
        enabled: true,
        action: "click",
        target: { role: "button", name: "Account menu" },
      });
      expect(edited.sections[1]?.steps).toHaveLength(3);

      const record = await running;
      expect(record.steps.map((step) => step.stepId)).toEqual([
        "open",
        "email",
        "password",
        "sign-in",
        "heading",
      ]);
      expect(record.steps.some((step) => step.stepId === "extra")).toBe(false);
      expect(record.outcome).toBe("passed");
    });

    test("blocks before launch when a required credential is missing (AT-21)", async () => {
      const plan = freezePlan(loginCase(), { baseUrl: target.url });
      expect(preflight(plan, { credentials: [] })).not.toEqual([]);

      const record = await runCase(plan, { headless: true });

      expect(record.outcome).toBe("blocked");
      expect(record.reason).toContain("qa.username");
      expect(record.durationMs).toBe(0);
      // Nothing ran, so nothing was typed anywhere.
      expect(record.steps.every((step) => step.status === "unexecuted")).toBe(true);
    });

    test("refuses to carry a credential to another origin (AT-21)", async () => {
      const plan = freezePlan(
        withSteps(loginCase(), "credentials", [
          // The case navigates away from its own destination before filling.
          { id: "open", kind: "action", enabled: true, action: "goto", value: `${target.other}/login` },
          {
            id: "email",
            kind: "action",
            enabled: true,
            action: "fill",
            target: { label: "Email" },
            value: "{credential: qa.username}",
          },
        ]),
        { baseUrl: target.url, approvedOrigins: [target.other] },
      );

      const record = await runCase(plan, { credentials: CREDENTIALS, headless: true });

      expect(record.outcome).toBe("failed");
      const fill = record.steps.find((step) => step.stepId === "email");
      expect(fill?.status).toBe("failed");
      expect(fill?.reason).toContain("refusing to fill a credential on");
      expect(fill?.reason).toContain(new URL(target.other).origin);
    });

    test("blocks an unsupported step before any browser work", async () => {
      const plan = freezePlan(
        appendStep(loginCase(), "submit", { id: "video", kind: "video" as Step["kind"], enabled: true }),
        { baseUrl: target.url },
      );

      const record = await runCase(plan, { credentials: CREDENTIALS, headless: true });
      expect(record.outcome).toBe("blocked");
      expect(record.reason).toContain("video");
    });
  });
}
