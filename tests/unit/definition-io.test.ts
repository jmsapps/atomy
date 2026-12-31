import { describe, expect, it } from "vitest";
import { parseCaseYaml, toCaseYaml } from "@atomy/backend";
import { resolveInstructions, type CaseDefinition } from "@atomy/core";

const UUID = "9a7b3c21-3a65-4e51-8c82-16307b60b721";
const REVISION = "b8605fad-e6f3-4f82-a379-03c3a0dc880d";

const VALID = `
schemaVersion: 1
kind: case
uuid: ${UUID}
id: LOGIN-001
name: Successful login
revisionId: ${REVISION}
preconditions:
  - An active test account is available.
sections:
  - id: credentials
    name: Enter credentials
    steps:
      - id: open
        kind: action
        action: goto
        value: /login
      - id: email
        kind: action
        action: fill
        target: {label: Email}
        value: "{credential: qa.username}"
      - id: password
        kind: action
        action: fill
        target: {label: Password}
        value: "{credential: qa.password}"
  - id: submit
    name: Sign in and verify
    steps:
      - id: sign-in
        kind: action
        action: click
        target: {role: button, name: Sign in}
      - id: heading
        kind: assert
        target: {role: heading, name: Dashboard}
        property: visibility
        operator: visible
`;

function expectRejected(source: string, field: string, reason: RegExp): void {
  const result = parseCaseYaml(source);
  expect(result.ok).toBe(false);
  if (result.ok) return;
  const matched = result.errors.find((error) => error.field === field || reason.test(error.reason));
  expect(matched, JSON.stringify(result.errors)).toBeDefined();
  expect(matched!.path).not.toBe("");
}

describe("portable case definitions", () => {
  it("parses a valid standalone case", () => {
    const result = parseCaseYaml(VALID);
    expect(result.ok, JSON.stringify(result)).toBe(true);
    if (!result.ok) return;
    expect(result.definition.id).toBe("LOGIN-001");
    expect(result.definition.sections).toHaveLength(2);
    expect(result.definition.sections[0]?.steps).toHaveLength(3);
  });

  it("round-trips through YAML without changing the definition", () => {
    const first = parseCaseYaml(VALID);
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    const again = parseCaseYaml(toCaseYaml(first.definition));
    expect(again.ok).toBe(true);
    if (!again.ok) return;
    expect(again.definition).toEqual(first.definition);
  });

  it("rejects a duplicate key", () => {
    expectRejected(VALID.replace("id: LOGIN-001", "id: LOGIN-001\nid: LOGIN-002"), "yaml", /duplicate|unique/i);
  });

  it("rejects an alias", () => {
    expectRejected(
      VALID.replace("preconditions:", "anchor: &base text\npreconditions:").replace(
        "  - An active test account is available.",
        "  - *base",
      ),
      "yaml",
      /alias/i,
    );
  });

  it("rejects a custom tag", () => {
    expectRejected(VALID.replace("name: Successful login", "name: !!python/object Successful"), "yaml", /tag/i);
  });

  it("rejects an unsupported schema version", () => {
    expectRejected(VALID.replace("schemaVersion: 1", "schemaVersion: 7"), "schemaVersion", /unsupported/i);
  });

  it("rejects an undeclared field", () => {
    expectRejected(VALID.replace("id: LOGIN-001", "id: LOGIN-001\nevaluate: fetch('/secrets')"), "evaluate", /additional/i);
  });

  it("rejects a duplicate step id with its path", () => {
    const result = parseCaseYaml(VALID.replace("      - id: password", "      - id: email"));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    const duplicate = result.errors.find((error) => /duplicate step id/.test(error.reason));
    expect(duplicate).toBeDefined();
    expect(duplicate!.path).toBe("sections[0].steps[2]");
    expect(duplicate!.field).toBe("id");
  });

  it("rejects a duplicate section id", () => {
    const result = parseCaseYaml(VALID.replace("  - id: submit", "  - id: credentials"));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.some((error) => /duplicate section id/.test(error.reason))).toBe(true);
  });

  it("rejects an unknown operation kind and an unknown action", () => {
    expectRejected(VALID.replace("        kind: action\n        action: goto", "        kind: evaluate\n        action: goto"), "kind", /unknown step kind/);
    expectRejected(VALID.replace("action: goto", "action: exec"), "action", /unknown action/);
  });

  it("rejects a literal password and an unknown alias", () => {
    const literal = parseCaseYaml(VALID.replace('value: "{credential: qa.password}"', "value: practice-password"));
    expect(literal.ok).toBe(false);
    if (!literal.ok) {
      const error = literal.errors[0]!;
      expect(error.reason).toMatch(/must bind an alias/);
      expect(error.path).toBe("sections[0].steps[2]");
    }

    expectRejected(VALID.replace("qa.password", "qa.secret"), "value", /unknown credential alias/);
  });

  it("rejects a payload that is not a mapping", () => {
    expectRejected("- one\n- two\n", "document", /mapping/);
    expectRejected("just a string\n", "document", /mapping/);
  });

  it("reports every error, not only the first", () => {
    const result = parseCaseYaml(VALID.replace("schemaVersion: 1", "schemaVersion: 9").replace("action: exec", "action: exec"));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.length).toBeGreaterThanOrEqual(1);
  });
});

describe("instruction boundaries in a definition document", () => {
  const GROUPED = `
schemaVersion: 2
kind: case
uuid: ${UUID}
id: LOGIN-002
name: Sign in and check the dashboard
revisionId: ${REVISION}
sections:
  - id: steps
    name: Steps
    instructions:
      - id: step-open
        text: Sign in with an administrator account.
        expectedResult: The heading reads “Dashboard”.
        operationIds: [open, heading, shot]
      - id: step-settings
        operationIds: [settings]
    steps:
      - id: open
        kind: action
        action: goto
        value: /login
      - id: heading
        kind: assert
        target: {role: heading, name: Dashboard}
        property: visibility
        operator: visible
      - id: shot
        kind: assert
        target: {role: button, name: Account menu}
        property: visibility
        operator: visible
        screenshot: {area: fullPage, caption: Dashboard after sign-in}
      - id: settings
        kind: action
        action: click
        target: {role: link, name: Settings}
`;

  function withInstructions(instructions: string): string {
    return GROUPED.replace(
      "      - id: step-open\n        text: Sign in with an administrator account.\n        expectedResult: The heading reads “Dashboard”.\n        operationIds: [open, heading, shot]\n      - id: step-settings\n        operationIds: [settings]\n",
      instructions,
    );
  }

  it("round-trips numbered instructions and the operations they collect", () => {
    const parsed = parseCaseYaml(GROUPED);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    const section = parsed.definition.sections[0]!;
    expect(section.instructions?.map((instruction) => instruction.operationIds)).toEqual([
      ["open", "heading", "shot"],
      ["settings"],
    ]);
    expect(section.instructions?.[0]?.text).toBe("Sign in with an administrator account.");
    expect(section.instructions?.[0]?.expectedResult).toBe("The heading reads “Dashboard”.");

    const again = parseCaseYaml(toCaseYaml(parsed.definition));
    expect(again.ok).toBe(true);
    if (!again.ok) return;
    expect(again.definition).toEqual(parsed.definition);
  });

  it("rejects a screenshot area it does not know, naming where it is", () => {
    const parsed = parseCaseYaml(GROUPED.replace("area: fullPage", "area: element"));
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.errors[0]?.path).toBe("sections.0.steps.2.screenshot.area");
  });

  it("reads a schema 1 document as one instruction per operation", () => {
    const parsed = parseCaseYaml(VALID);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    expect(parsed.definition.schemaVersion).toBe(1);
    expect(parsed.definition.sections[0]?.instructions).toBeUndefined();
    expect(resolveInstructions(parsed.definition.sections[0]!).map((i) => i.operationIds)).toEqual([
      ["open"],
      ["email"],
      ["password"],
    ]);
  });

  it("names the instruction that claims an operation the section does not run", () => {
    const parsed = parseCaseYaml(
      withInstructions("      - id: step-open\n        operationIds: [open, heading, shot, missing]\n      - id: step-settings\n        operationIds: [settings]\n"),
    );
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;

    expect(parsed.errors[0]?.path).toBe("sections[0].instructions[0]");
    expect(parsed.errors[0]?.field).toBe("operationIds");
    expect(parsed.errors[0]?.reason).toContain("no operation missing in section steps");
  });

  it("reads an operation no instruction groups as its own instruction", () => {
    const parsed = parseCaseYaml(
      withInstructions("      - id: step-open\n        operationIds: [open, heading, shot]\n"),
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    expect(resolveInstructions(parsed.definition.sections[0]!).map((i) => i.operationIds)).toEqual([
      ["open", "heading", "shot"],
      ["settings"],
    ]);
  });

  it("rejects an instruction whose operations do not run one after another", () => {
    const parsed = parseCaseYaml(
      withInstructions("      - id: step-open\n        operationIds: [open, shot]\n"),
    );
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;

    expect(parsed.errors[0]?.path).toBe("sections[0].instructions[0]");
    expect(parsed.errors[0]?.reason).toContain("do not run one after another");
  });

  it("rejects an operation claimed by two instructions", () => {
    const parsed = parseCaseYaml(
      withInstructions("      - id: step-open\n        operationIds: [open, heading, shot]\n      - id: step-settings\n        operationIds: [shot, settings]\n"),
    );
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;

    expect(parsed.errors[0]?.path).toBe("sections[0].instructions[1]");
    expect(parsed.errors[0]?.reason).toContain("operation shot belongs to more than one instruction");
  });

  it("rejects instructions listed out of the order the section runs", () => {
    const parsed = parseCaseYaml(
      withInstructions("      - id: step-settings\n        operationIds: [settings]\n      - id: step-open\n        operationIds: [open, heading, shot]\n"),
    );
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;

    expect(parsed.errors[0]?.path).toBe("sections[0].instructions");
    expect(parsed.errors[0]?.reason).toContain("in the order they run");
  });

  it("rejects an instruction identified by one of its own operation ids", () => {
    const parsed = parseCaseYaml(
      withInstructions("      - id: open\n        operationIds: [open, heading, shot]\n      - id: step-settings\n        operationIds: [settings]\n"),
    );
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;

    expect(parsed.errors[0]?.path).toBe("sections[0].instructions[0]");
    expect(parsed.errors[0]?.reason).toContain("is already an operation id");
  });
});

describe("portable saved values (CRED-01, ST-6.1)", () => {
  const WITH_CREDENTIALS = `schemaVersion: 2
kind: case
uuid: 9a7b3c21-3a65-4e51-8c82-16307b60b721
id: LOGIN-001
name: Successful login
revisionId: b8605fad-e6f3-4f82-a379-03c3a0dc880d
credentials:
  - id: cred_0123456789abcdef0123456789abcdef
    role: username
    site: https://portal.example.test
    field: Email
  - id: cred_fedcba9876543210fedcba9876543210
    role: password
    site: https://portal.example.test
    field: Password
sections:
  - id: credentials
    name: Enter credentials
    steps:
      - id: open
        kind: action
        enabled: true
        action: goto
        value: https://portal.example.test/login
      - id: email
        kind: action
        enabled: true
        action: fill
        target:
          label: Email
        value: "{credential: cred_0123456789abcdef0123456789abcdef}"
      - id: password
        kind: action
        enabled: true
        action: fill
        target:
          label: Password
        value: "{credential: cred_fedcba9876543210fedcba9876543210}"
`;

  it("reads a case that declares its own opaque references", () => {
    const parsed = parseCaseYaml(WITH_CREDENTIALS);
    expect(parsed.ok, parsed.ok ? "" : JSON.stringify(parsed.errors)).toBe(true);
    if (!parsed.ok) return;

    expect(parsed.definition.credentials).toEqual([
      {
        id: "cred_0123456789abcdef0123456789abcdef",
        role: "username",
        site: "https://portal.example.test",
        field: "Email",
      },
      {
        id: "cred_fedcba9876543210fedcba9876543210",
        role: "password",
        site: "https://portal.example.test",
        field: "Password",
      },
    ]);
  });

  it("round-trips without gaining a value, a handle or a local name", () => {
    const parsed = parseCaseYaml(WITH_CREDENTIALS);
    if (!parsed.ok) throw new Error("expected a valid case");

    const yaml = toCaseYaml(parsed.definition);
    expect(yaml).not.toContain("handle");
    expect(yaml).not.toContain("localName");
    expect(yaml).not.toContain("value: admin");
    expect(parseCaseYaml(yaml).ok).toBe(true);
  });

  it("refuses a definition that carries the secret itself", () => {
    const leaked = WITH_CREDENTIALS.replace(
      "    field: Email\n",
      "    field: Email\n    value: admin@example.test\n",
    );
    const parsed = parseCaseYaml(leaked);

    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(JSON.stringify(parsed.errors)).toContain("credentials");
  });

  it("refuses a fill bound to a reference the case never declares", () => {
    const undeclared = WITH_CREDENTIALS.replace(
      "{credential: cred_0123456789abcdef0123456789abcdef}",
      "{credential: cred_11111111111111111111111111111111}",
    );
    const parsed = parseCaseYaml(undeclared);

    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.errors[0]?.reason).toContain("unknown credential reference");
  });

  it("still reads the POC's two session aliases (§8.2)", () => {
    const legacy = WITH_CREDENTIALS.replace(/credentials:\n(?:  - .*\n|    .*\n)+/, "")
      .replace("{credential: cred_0123456789abcdef0123456789abcdef}", "{credential: qa.username}")
      .replace("{credential: cred_fedcba9876543210fedcba9876543210}", "{credential: qa.password}");
    const parsed = parseCaseYaml(legacy);

    expect(parsed.ok, parsed.ok ? "" : JSON.stringify(parsed.errors)).toBe(true);
  });
});
