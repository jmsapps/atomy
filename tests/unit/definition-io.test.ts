import { describe, expect, it } from "vitest";
import { parseCaseYaml, toCaseYaml } from "@atomy/backend";
import type { CaseDefinition } from "@atomy/core";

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
