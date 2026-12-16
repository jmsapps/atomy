import { describe, expect, it } from "vitest";
import { freezePlan, preflight, type RunPlan } from "./run-plan.js";
import type { CaseDefinition } from "./definition.js";

function definition(overrides: Partial<CaseDefinition> = {}): CaseDefinition {
  return {
    schemaVersion: 1,
    kind: "case",
    uuid: "9a7b3c21-3a65-4e51-8c82-16307b60b721",
    id: "LOGIN-001",
    name: "Successful login",
    revisionId: "b8605fad-e6f3-4f82-a379-03c3a0dc880d",
    sections: [
      {
        id: "credentials",
        name: "Enter credentials",
        steps: [
          { id: "open", kind: "action", enabled: true, action: "goto", value: "/login" },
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
        ],
      },
      {
        id: "verify",
        name: "Verify",
        steps: [
          {
            id: "heading",
            kind: "assert",
            enabled: true,
            target: { role: "heading", name: "Dashboard" },
            operator: "visible",
          },
        ],
      },
    ],
    ...overrides,
  };
}

const BOTH = { credentials: ["qa.username", "qa.password"] };

describe("freezing a plan (RUN-01)", () => {
  it("flattens enabled steps in order with stable occurrence keys", () => {
    const plan = freezePlan(definition(), { baseUrl: "http://127.0.0.1:8751" });
    expect(plan.steps.map((planned) => planned.stepId)).toEqual([
      "open",
      "email",
      "password",
      "heading",
    ]);
    expect(plan.steps[0]?.occurrence).toBe(
      "9a7b3c21-3a65-4e51-8c82-16307b60b721/credentials/open",
    );
    expect(plan.revisionId).toBe("b8605fad-e6f3-4f82-a379-03c3a0dc880d");
  });

  it("drops disabled steps and disabled sections", () => {
    const source = definition();
    const disabled: CaseDefinition = {
      ...source,
      sections: [
        {
          ...source.sections[0]!,
          steps: source.sections[0]!.steps.map((step) =>
            step.id === "email" ? { ...step, enabled: false } : step,
          ),
        },
        { ...source.sections[1]!, enabled: false },
      ],
    };
    const plan = freezePlan(disabled, { baseUrl: "http://127.0.0.1:8751" });
    expect(plan.steps.map((planned) => planned.stepId)).toEqual(["open", "password"]);
  });

  it("collects the credential aliases the plan will need", () => {
    const plan = freezePlan(definition(), { baseUrl: "http://127.0.0.1:8751" });
    expect(plan.requiredCredentials).toEqual(["qa.password", "qa.username"]);
  });

  it("carries a generated instruction for every step", () => {
    const plan = freezePlan(definition(), { baseUrl: "http://127.0.0.1:8751" });
    expect(plan.steps[0]?.instruction).toBe("Open /login.");
    expect(plan.steps[3]?.instruction).toBe('Check that the heading “Dashboard” is visible.');
  });

  it("treats a manual step as a gap rather than required work", () => {
    const source = definition();
    const withManual: CaseDefinition = {
      ...source,
      sections: [
        {
          ...source.sections[0]!,
          steps: [
            ...source.sections[0]!.steps,
            { id: "by-hand", kind: "manual", enabled: true, description: "Check the inbox." },
          ],
        },
        source.sections[1]!,
      ],
    };
    const plan = freezePlan(withManual, { baseUrl: "http://127.0.0.1:8751" });
    expect(plan.steps.find((planned) => planned.stepId === "by-hand")?.required).toBe(false);
  });
});

describe("preflight (RUN-01)", () => {
  const plan = (): RunPlan => freezePlan(definition(), { baseUrl: "http://127.0.0.1:8751" });

  it("passes a complete plan with both aliases available", () => {
    expect(preflight(plan(), BOTH)).toEqual([]);
  });

  it("blocks when a required credential is missing", () => {
    const blockers = preflight(plan(), { credentials: [] });
    expect(blockers.map((blocker) => blocker.kind)).toEqual([
      "missing-credential",
      "missing-credential",
    ]);
    expect(blockers[0]?.detail).toContain("qa.password");
  });

  it("blocks an unsupported action and names the step", () => {
    const source = definition();
    const broken: CaseDefinition = {
      ...source,
      sections: [
        {
          ...source.sections[0]!,
          steps: [{ id: "open", kind: "action", enabled: true, action: "evaluate" as never }],
        },
      ],
    };
    const blockers = preflight(freezePlan(broken, { baseUrl: "http://127.0.0.1:8751" }), BOTH);
    expect(blockers[0]?.kind).toBe("unsupported-action");
    expect(blockers[0]?.stepId).toBe("open");
  });

  it("blocks an unsupported step kind", () => {
    const source = definition();
    const broken: CaseDefinition = {
      ...source,
      sections: [
        { ...source.sections[0]!, steps: [{ id: "shot", kind: "screenshot", enabled: true }] },
      ],
    };
    const blockers = preflight(freezePlan(broken, { baseUrl: "http://127.0.0.1:8751" }), BOTH);
    expect(blockers[0]?.kind).toBe("unsupported-kind");
  });

  it.each([["not-a-url"], ["file:///etc/passwd"], [""]])("blocks the destination %s", (baseUrl) => {
    const blockers = preflight(freezePlan(definition(), { baseUrl }), BOTH);
    expect(blockers.some((blocker) => blocker.kind === "invalid-base-url")).toBe(true);
  });

  it("blocks a case with nothing enabled to run", () => {
    const empty = freezePlan({ ...definition(), sections: [] }, { baseUrl: "http://127.0.0.1:8751" });
    expect(preflight(empty, BOTH).map((blocker) => blocker.kind)).toEqual(["no-steps"]);
  });
});
