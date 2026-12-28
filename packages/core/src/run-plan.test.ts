import { describe, expect, it } from "vitest";
import {
  freezePlan,
  preflight,
  resolveSetup,
  type EditPosition,
  type RunPlan,
  type SetupPlan,
} from "./run-plan.js";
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
        { ...source.sections[0]!, steps: [{ id: "shot", kind: "screenshot" as never, enabled: true }] },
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

describe("resolving the setup an edit position needs (ST-11.1, EDIT-02)", () => {
  const SIGN_IN: CaseDefinition = {
    ...definition(),
    sections: [
      {
        ...definition().sections[0]!,
        steps: [
          ...definition().sections[0]!.steps,
          {
            id: "sign-in",
            kind: "action",
            enabled: true,
            action: "click",
            target: { role: "button", name: "Sign in" },
          },
        ],
      },
      definition().sections[1]!,
    ],
  };

  const LOGIN_BLOCK = {
    schemaVersion: 1,
    kind: "block" as const,
    uuid: "block-login",
    id: "BLK-LOGIN",
    name: "Sign in",
    revisionId: "block-rev-1",
    inputs: [{ name: "landing", type: "text" as const, required: false, default: "Dashboard" }],
    steps: [
      { id: "open", kind: "action" as const, enabled: true, action: "goto" as const, value: "http://127.0.0.1:5174/login" },
      {
        id: "submit",
        kind: "action" as const,
        enabled: true,
        action: "click" as const,
        target: { role: "button", name: "Sign in" },
      },
    ],
  };

  const resolveBlock = (binding: { uuid: string }) =>
    binding.uuid === LOGIN_BLOCK.uuid ? LOGIN_BLOCK : null;

  function withBlocks(...occurrences: readonly string[]): CaseDefinition {
    return {
      ...definition(),
      sections: [
        {
          id: "main",
          name: "Main",
          steps: [
            ...occurrences.map((occurrenceId) => ({
              id: occurrenceId,
              kind: "block" as const,
              enabled: true,
              occurrenceId,
              blockRef: {
                uuid: LOGIN_BLOCK.uuid,
                revisionId: LOGIN_BLOCK.revisionId,
                id: LOGIN_BLOCK.id,
                name: LOGIN_BLOCK.name,
              },
              bindings: {},
            })),
            {
              id: "heading",
              kind: "assert" as const,
              enabled: true,
              operator: "visible" as const,
              target: { role: "heading", name: "Dashboard" },
            },
          ],
        },
      ],
    };
  }

  const at = (
    source: CaseDefinition,
    position: EditPosition,
    extra: Parameters<typeof resolveSetup>[1] | Record<string, never> = {},
  ): SetupPlan =>
    resolveSetup(source, {
      baseUrl: "http://127.0.0.1:5174",
      available: BOTH,
      position,
      ...extra,
    } as never);

  it("stops before the selected step and never includes it", () => {
    const plan = at(SIGN_IN, { boundary: "before", stepId: "sign-in" });
    expect(plan.setup.map((planned) => planned.stepId)).toEqual(["open", "email", "password"]);
    expect(plan.blockers).toEqual([]);
  });

  it("includes the selected step when the edit lands after it", () => {
    const plan = at(SIGN_IN, { boundary: "after", stepId: "sign-in" });
    expect(plan.setup.map((planned) => planned.stepId)).toEqual([
      "open",
      "email",
      "password",
      "sign-in",
    ]);
  });

  it("runs the whole case when the edit is appended", () => {
    const plan = at(SIGN_IN, { boundary: "append" });
    expect(plan.setup.map((planned) => planned.stepId)).toEqual([
      "open",
      "email",
      "password",
      "sign-in",
      "heading",
    ]);
  });

  it("leaves the first navigation to the setup when the edit lands after it", () => {
    const plan = at(SIGN_IN, { boundary: "after", stepId: "open" });
    expect(plan.setup.map((planned) => planned.stepId)).toEqual(["open"]);
    expect(plan.blockers).toEqual([]);
  });

  it("runs nothing at all when the edit lands before the first navigation", () => {
    const plan = at(SIGN_IN, { boundary: "before", stepId: "open" });
    expect(plan.setup).toEqual([]);
    // An empty setup is a position, not a fault: there is simply nothing to replay.
    expect(plan.blockers).toEqual([]);
  });

  it("clears a reference's whole expansion, or none of it", () => {
    const source = withBlocks("login-1");
    const before = at(source, { boundary: "before", stepId: "login-1" }, { resolveBlock } as never);
    const after = at(source, { boundary: "after", stepId: "login-1" }, { resolveBlock } as never);

    expect(before.setup).toEqual([]);
    expect(after.setup.map((planned) => planned.stepId)).toEqual([
      "login-1/open",
      "login-1/submit",
    ]);
  });

  it("keeps two uses of the same block apart", () => {
    const source = withBlocks("login-1", "login-2");
    const plan = at(source, { boundary: "after", stepId: "login-2" }, { resolveBlock } as never);
    expect(plan.setup.map((planned) => planned.stepId)).toEqual([
      "login-1/open",
      "login-1/submit",
      "login-2/open",
      "login-2/submit",
    ]);
  });

  it("refuses a nested step named without its occurrence and executes nothing", () => {
    const source = withBlocks("login-1", "login-2");
    const plan = at(source, { boundary: "before", stepId: "submit" }, { resolveBlock } as never);

    expect(plan.setup).toEqual([]);
    expect(plan.blockers.map((blocker) => blocker.kind)).toEqual(["invalid-position"]);
    expect(plan.blockers[0]?.detail).toContain("used 2 times");
  });

  it("resolves the same nested step once its occurrence names it", () => {
    const source = withBlocks("login-1", "login-2");
    const plan = at(
      source,
      { boundary: "before", stepId: "submit", occurrence: "9a7b3c21-3a65-4e51-8c82-16307b60b721/main/login-2/submit" },
      { resolveBlock } as never,
    );
    expect(plan.setup.map((planned) => planned.stepId)).toEqual([
      "login-1/open",
      "login-1/submit",
      "login-2/open",
    ]);
  });

  it("refuses a position the case does not run and executes nothing", () => {
    const plan = at(SIGN_IN, { boundary: "before", stepId: "no-such-step" });
    expect(plan.setup).toEqual([]);
    expect(plan.blockers.map((blocker) => blocker.kind)).toEqual(["invalid-position"]);
  });

  it("treats a disabled step as absent, both as setup and as a position", () => {
    const source: CaseDefinition = {
      ...SIGN_IN,
      sections: SIGN_IN.sections.map((section) => ({
        ...section,
        steps: section.steps.map((step) => (step.id === "email" ? { ...step, enabled: false } : step)),
      })),
    };

    expect(at(source, { boundary: "before", stepId: "sign-in" }).setup.map((planned) => planned.stepId))
      .toEqual(["open", "password"]);
    const onDisabled = at(source, { boundary: "after", stepId: "email" });
    expect(onDisabled.setup).toEqual([]);
    expect(onDisabled.blockers.map((blocker) => blocker.kind)).toEqual(["invalid-position"]);
  });

  it("names the replaced operations without running them", () => {
    const source = withBlocks("login-1");
    const plan = at(source, { boundary: "replace", stepId: "login-1" }, { resolveBlock } as never);

    expect(plan.setup).toEqual([]);
    expect(plan.replaced.map((planned) => planned.stepId)).toEqual([
      "login-1/open",
      "login-1/submit",
    ]);
  });

  it("warns that the setup repeats a submission", () => {
    const plan = at(SIGN_IN, { boundary: "after", stepId: "sign-in" });
    expect(plan.repeatedSubmissions.map((entry) => entry.stepId)).toEqual(["sign-in"]);
    expect(plan.repeatedSubmissions[0]?.instruction).toContain("Sign in");
  });

  it("requires only the saved values the setup itself fills", () => {
    const upTo = at(SIGN_IN, { boundary: "before", stepId: "password" }, {
      available: { credentials: [] },
    } as never);
    // The case needs both; the setup that stops short of the password field needs one.
    expect(upTo.requiredCredentials).toEqual(["qa.username"]);
    expect(upTo.blockers.map((blocker) => blocker.kind)).toEqual(["missing-credential"]);

    const bound = at(SIGN_IN, { boundary: "before", stepId: "password" }, {
      available: { credentials: ["qa.username"] },
    } as never);
    expect(bound.blockers).toEqual([]);
  });

  it("reports a setup that cannot reach a destination", () => {
    const source: CaseDefinition = {
      ...SIGN_IN,
      sections: SIGN_IN.sections.map((section) => ({
        ...section,
        steps: section.steps.filter((step) => step.id !== "open"),
      })),
    };
    const plan = at(source, { boundary: "before", stepId: "sign-in" });
    expect(plan.blockers.map((blocker) => blocker.kind)).toEqual(["needs-destination"]);
  });

  it("folds the chosen row into the setup, one row at a time", () => {
    const source: CaseDefinition = {
      ...SIGN_IN,
      sections: SIGN_IN.sections.map((section) => ({
        ...section,
        steps: section.steps.map((step) =>
          step.id === "email" ? { ...step, value: "{dataset: email}" } : step,
        ),
      })),
    };
    const row = (id: string, email: string) => ({ id, values: { email } });

    const first = at(source, { boundary: "before", stepId: "sign-in" }, {
      row: row("row-1", "ada@example.test"),
      available: BOTH,
    } as never);
    const second = at(source, { boundary: "before", stepId: "sign-in" }, {
      row: row("row-2", "grace@example.test"),
      available: BOTH,
    } as never);

    expect(first.datasetRowId).toBe("row-1");
    expect(first.setup[1]?.step.value).toBe("ada@example.test");
    expect(second.setup[1]?.step.value).toBe("grace@example.test");
    expect(first.setup[1]?.occurrence).not.toBe(second.setup[1]?.occurrence);
  });

  it("leaves the diagnostic range semantics alone", () => {
    const range = freezePlan(SIGN_IN, {
      baseUrl: "http://127.0.0.1:5174",
      range: { throughStepId: "sign-in" },
    });
    // EDIT-04: a run range includes the step it names; an edit boundary does not.
    expect(range.steps.map((planned) => planned.stepId)).toContain("sign-in");
    expect(range.diagnostic).toBe(true);
    expect(at(SIGN_IN, { boundary: "before", stepId: "sign-in" }).setup.map((planned) => planned.stepId))
      .not.toContain("sign-in");
  });
});

describe("a frozen plan and a followed block (ST-12.2, PROJ-05)", () => {
  it("keeps byte-identical steps after the active child changes", () => {
    let label = "Sign in";
    let revisionId = "child-1";
    const source = definition({
      sections: [
        {
          id: "main",
          name: "Main",
          steps: [
            {
              id: "use",
              kind: "block",
              enabled: true,
              occurrenceId: "use",
              blockRef: { uuid: "child", revisionId: "child-1", follow: "latest" },
            },
          ],
        },
      ],
    });
    const options = {
      baseUrl: "http://127.0.0.1:5174",
      resolveBlock: () => ({
        schemaVersion: 1,
        kind: "block" as const,
        uuid: "child",
        id: "BLK-CHILD",
        name: "Child",
        revisionId,
        inputs: [],
        steps: [{ id: "press", kind: "action" as const, enabled: true, action: "click" as const, target: { name: label } }],
      }),
    };

    const old = freezePlan(source, options);
    const before = JSON.stringify(old.steps);
    label = "Continue";
    revisionId = "child-2";
    const next = freezePlan(source, options);

    expect(JSON.stringify(old.steps)).toBe(before);
    expect(old.steps[0]?.blockRevisionIds).toEqual(["child-1"]);
    expect(next.steps[0]?.blockRevisionIds).toEqual(["child-2"]);
    expect(next.steps[0]?.step.target?.name).toBe("Continue");
    expect(next.steps[0]?.occurrence).toBe(old.steps[0]?.occurrence);
  });
});

describe("collection selection (MVP-08, MVP-29)", () => {
  it("resolves all scopes and freezes rows, group labels and revisions", async () => {
    const { previewCollection, freezeCollection } = await import("./collection-plan.js");
    const first = definition({ uuid: "a", revisionId: "a1", dataset: { uuid: "table", revisionId: "table1", rows: ["one", "two"] } });
    const second = definition({ uuid: "b", revisionId: "b1" });
    const third = definition({ uuid: "c", revisionId: "c1" });
    const definitions = [first, second, third];
    const cases = [
      { uuid: "a", groupId: "A", groupName: "Group A", archived: false, hasDraft: false, activeRevisionId: "a1" },
      { uuid: "b", groupId: "A", groupName: "Group A", archived: false, hasDraft: false, activeRevisionId: "b1" },
      { uuid: "c", groupId: "B", groupName: "Group B", archived: false, hasDraft: false, activeRevisionId: "c1" },
    ];
    const sources = {
      cases,
      readRevision: (id: string) => definitions.find((item) => item.revisionId === id) ?? null,
      readDataset: () => ({ schemaVersion: 1, kind: "dataset" as const, uuid: "table", id: "table", name: "table", revisionId: "table1", columns: [], rows: [{ id: "one", values: {} }, { id: "two", values: {} }] }),
      resolveBlock: () => null,
      destination: () => ({ baseUrl: "http://127.0.0.1:5174", environmentLabel: "Local", approvedOrigins: [] }),
      launchSettings: { browser: "chromium" },
    };
    const preview = (selection: Parameters<typeof previewCollection>[0]) => previewCollection(selection, sources);
    expect(preview({ kind: "case", caseUuid: "c" }).rowCount).toBe(1);
    expect(preview({ kind: "checked", caseUuids: ["a", "c", "a"] }).rowCount).toBe(3);
    expect(preview({ kind: "group", groupId: "A" }).rowCount).toBe(3);
    expect(preview({ kind: "all" }).rowCount).toBe(4);
    const before = preview({ kind: "all" });
    const frozen = freezeCollection(before, preview({ kind: "all" }), { runSavedDrafts: false });
    cases[0]!.groupName = "Changed";
    expect(frozen[0]?.groupName).toBe("Group A");
    expect(() => freezeCollection(before, preview({ kind: "all" }), { runSavedDrafts: false })).toThrow(/changed/);
    expect(() => freezeCollection(preview({ kind: "checked", caseUuids: [] }), preview({ kind: "checked", caseUuids: [] }), { runSavedDrafts: false })).toThrow(/problems/);
  });

  it("keeps suite order and legacy pins, reports missing members, and requires a draft choice", async () => {
    const { previewCollection, freezeCollection } = await import("./collection-plan.js");
    const old = definition({ uuid: "a", revisionId: "old" });
    const latest = definition({ uuid: "a", revisionId: "latest" });
    const other = definition({ uuid: "b", revisionId: "other" });
    const sources = {
      cases: [
        { uuid: "a", groupId: "A", groupName: "A", archived: false, hasDraft: true, activeRevisionId: "latest" },
        { uuid: "b", groupId: "B", groupName: "B", archived: false, hasDraft: false, activeRevisionId: "other" },
      ],
      readRevision: (id: string) => [old, latest, other].find((item) => item.revisionId === id) ?? null,
      readDataset: () => null,
      resolveBlock: () => null,
      destination: () => ({ baseUrl: "http://127.0.0.1:5174", environmentLabel: "Local", approvedOrigins: [] }),
      launchSettings: {},
    };
    const suite = { kind: "suite" as const, entries: [{ caseUuid: "b" }, { caseUuid: "a", revisionId: "old" }] };
    const preview = previewCollection(suite, sources);
    expect(preview.members.map((member) => [member.caseUuid, member.plans[0]?.revisionId])).toEqual([["b", "other"], ["a", "old"]]);
    expect(() => freezeCollection(preview, preview, { runSavedDrafts: false })).toThrow(/drafts/);
    expect(freezeCollection(preview, preview, { runSavedDrafts: true })).toHaveLength(2);
    const missing = previewCollection({ kind: "suite", entries: [{ caseUuid: "missing" }] }, sources);
    expect(missing.problems).toEqual(["missing is missing or archived"]);
    expect(() => freezeCollection(missing, missing, { runSavedDrafts: true })).toThrow(/problems/);
    const unsaved = previewCollection({ kind: "all" }, {
      ...sources,
      cases: [...sources.cases, { uuid: "draft", groupId: null, groupName: "Ungrouped", archived: false, hasDraft: true, activeRevisionId: null }],
    });
    expect(unsaved.caseCount).toBe(3);
    expect(unsaved.problems).toContain("draft has no saved revision");
    expect(() => freezeCollection(unsaved, unsaved, { runSavedDrafts: true })).toThrow(/problems/);
  });
});
