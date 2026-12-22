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
          // NAV-01: a runnable case opens its own absolute destination.
          { id: "open", kind: "action", enabled: true, action: "goto", value: "http://127.0.0.1:5174/login" },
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
    const plan = freezePlan(definition(), { baseUrl: "http://127.0.0.1:5174" });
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
    const plan = freezePlan(disabled, { baseUrl: "http://127.0.0.1:5174" });
    expect(plan.steps.map((planned) => planned.stepId)).toEqual(["open", "password"]);
  });

  it("collects the credential aliases the plan will need", () => {
    const plan = freezePlan(definition(), { baseUrl: "http://127.0.0.1:5174" });
    expect(plan.requiredCredentials).toEqual(["qa.password", "qa.username"]);
  });

  it("carries a generated instruction for every step", () => {
    const plan = freezePlan(definition(), { baseUrl: "http://127.0.0.1:5174" });
    expect(plan.steps[0]?.instruction).toBe("Open http://127.0.0.1:5174/login.");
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
    const plan = freezePlan(withManual, { baseUrl: "http://127.0.0.1:5174" });
    expect(plan.steps.find((planned) => planned.stepId === "by-hand")?.required).toBe(false);
  });
});

describe("preflight (RUN-01)", () => {
  const plan = (): RunPlan => freezePlan(definition(), { baseUrl: "http://127.0.0.1:5174" });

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
    const blockers = preflight(freezePlan(broken, { baseUrl: "http://127.0.0.1:5174" }), BOTH);
    // A case built only from a broken step also has no destination; both are reported.
    expect(blockers.map((blocker) => blocker.kind)).toContain("unsupported-action");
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
    const blockers = preflight(freezePlan(broken, { baseUrl: "http://127.0.0.1:5174" }), BOTH);
    expect(blockers.map((blocker) => blocker.kind)).toContain("unsupported-kind");
  });

  it.each([["not-a-url"], ["file:///etc/passwd"], [""]])("blocks the destination %s", (baseUrl) => {
    const blockers = preflight(freezePlan(definition(), { baseUrl }), BOTH);
    expect(blockers.some((blocker) => blocker.kind === "invalid-base-url")).toBe(true);
  });

  it("blocks a case with nothing enabled to run", () => {
    const empty = freezePlan({ ...definition(), sections: [] }, { baseUrl: "http://127.0.0.1:5174" });
    expect(preflight(empty, BOTH).map((blocker) => blocker.kind)).toEqual(["no-steps"]);
  });
});

describe("a case that owns its destination (ST-5.2)", () => {
  function startingWith(step: Record<string, unknown> | null): RunPlan {
    const base = definition();
    const [first, ...rest] = base.sections[0]!.steps;
    void first;
    return freezePlan(
      {
        ...base,
        sections: [
          {
            ...base.sections[0]!,
            steps: step === null ? rest : [step as never, ...rest],
          },
          ...base.sections.slice(1),
        ],
      },
      { baseUrl: "http://127.0.0.1:5174" },
    );
  }

  const available = { credentials: ["qa.username", "qa.password"] };

  it("runs when the first browser operation opens an absolute destination", () => {
    const plan = startingWith({
      id: "open",
      kind: "action",
      enabled: true,
      action: "goto",
      value: "http://127.0.0.1:5174/login",
    });
    expect(preflight(plan, available)).toEqual([]);
  });

  it("resolves a legacy root-relative start against the saved destination", () => {
    const plan = startingWith({
      id: "open",
      kind: "action",
      enabled: true,
      action: "goto",
      value: "/login",
    });
    expect(preflight(plan, available)).toEqual([]);
  });

  it.each([
    ["an empty value", ""],
    ["a non-http scheme", "file:///etc/passwd"],
    ["a bare host", "127.0.0.1:5174/login"],
  ])("reports Needs destination for %s", (_label, value) => {
    const plan = startingWith({ id: "open", kind: "action", enabled: true, action: "goto", value });
    const blockers = preflight(plan, available);

    expect(blockers.map((blocker) => blocker.kind)).toContain("needs-destination");
    expect(blockers.find((blocker) => blocker.kind === "needs-destination")?.detail).toContain(
      "Needs destination",
    );
    expect(blockers.find((blocker) => blocker.kind === "needs-destination")?.stepId).toBe("open");
  });

  it("reports Needs destination when the case starts without opening a page", () => {
    const plan = startingWith(null);
    const blocker = preflight(plan, available).find(
      (entry) => entry.kind === "needs-destination",
    );
    expect(blocker?.detail).toContain("starts without opening a page");
  });

  it("refuses a start page carrying embedded credentials", () => {
    const plan = startingWith({
      id: "open",
      kind: "action",
      enabled: true,
      action: "goto",
      value: "http://qa:secret@127.0.0.1:5174/login",
    });
    expect(
      preflight(plan, available).find((entry) => entry.kind === "needs-destination")?.detail,
    ).toContain("embedded credentials");
  });

  it("leaves a manual-only case runnable and documentable without a destination", () => {
    const manual = freezePlan(
      {
        ...definition(),
        sections: [
          {
            id: "by-hand",
            name: "By hand",
            steps: [
              { id: "look", kind: "manual", enabled: true, description: "Look at the screen." },
            ],
          },
        ],
      },
      { baseUrl: "http://127.0.0.1:5174" },
    );
    expect(preflight(manual, { credentials: [] })).toEqual([]);
  });

  it("allows a root-relative path once the case has already opened a page", () => {
    const plan = freezePlan(
      {
        ...definition(),
        sections: [
          {
            id: "main",
            name: "Main",
            steps: [
              {
                id: "open",
                kind: "action",
                enabled: true,
                action: "goto",
                value: "http://127.0.0.1:5174/login",
              },
              { id: "next", kind: "action", enabled: true, action: "goto", value: "/dashboard" },
            ],
          },
        ],
      },
      { baseUrl: "http://127.0.0.1:5174" },
    );
    expect(preflight(plan, { credentials: [] })).toEqual([]);
  });
});

describe("the origins a run may reach (NAV-01, ST-5.2)", () => {
  it("freezes the destination and every deliberate navigation the case names", () => {
    const plan = freezePlan(
      {
        ...definition(),
        sections: [
          {
            id: "main",
            name: "Main",
            steps: [
              {
                id: "open",
                kind: "action",
                enabled: true,
                action: "goto",
                value: "http://127.0.0.1:5174/login",
              },
              {
                id: "partner",
                kind: "action",
                enabled: true,
                action: "goto",
                value: "http://127.0.0.1:5175/login",
              },
              { id: "inner", kind: "action", enabled: true, action: "goto", value: "/dashboard" },
            ],
          },
        ],
      },
      { baseUrl: "http://127.0.0.1:5174" },
    );

    expect([...plan.approvedOrigins].sort()).toEqual([
      "http://127.0.0.1:5174",
      "http://127.0.0.1:5175",
    ]);
  });

  it("adds the origins the project approved, and nothing else", () => {
    const plan = freezePlan(definition(), {
      baseUrl: "http://127.0.0.1:5174",
      approvedOrigins: ["https://sso.example.test/callback", "not a url", "javascript:alert(1)"],
    });

    expect([...plan.approvedOrigins].sort()).toEqual([
      "http://127.0.0.1:5174",
      "https://sso.example.test",
    ]);
  });

  it("lists each origin once however many steps reach it", () => {
    const plan = freezePlan(definition(), { baseUrl: "http://127.0.0.1:5174/login" });
    expect(plan.approvedOrigins).toEqual(["http://127.0.0.1:5174"]);
  });
});
