import { describe, expect, it } from "vitest";
import {
  applyTextOptions,
  isCredentialTarget,
  isPageProperty,
  operatorsFor,
  validateAssertion,
} from "./assertions.js";
import type { Step } from "./case-draft.js";

function check(overrides: Partial<Step>): Step {
  return {
    id: "check",
    kind: "assert",
    enabled: true,
    target: { role: "heading", name: "Dashboard" },
    property: "visibility",
    operator: "visible",
    ...overrides,
  } as Step;
}

describe("assertion compatibility (ST-8.2)", () => {
  it.each([
    ["visibility", ["visible", "hidden", "attached", "detached"]],
    ["text", ["equals", "contains", "matches"]],
    ["state", ["enabled", "disabled", "checked", "unchecked"]],
    ["count", ["equals", "greaterThan", "lessThan"]],
    ["url", ["equals", "contains", "matches"]],
    ["geometry", ["inViewport", "above", "below"]],
  ])("offers only the operators %s supports", (property, operators) => {
    expect(operatorsFor(check({ property: property as never }))).toEqual(operators);
  });

  it("restricts a credential field to empty and nonempty (ASSERT-01)", () => {
    const credential = check({ property: "value", target: { label: "Password" }, operator: "empty" });
    expect(isCredentialTarget(credential)).toBe(true);
    expect(operatorsFor(credential)).toEqual(["empty", "nonempty"]);

    const ordinary = check({ property: "value", target: { label: "Full name" }, operator: "equals" });
    expect(isCredentialTarget(ordinary)).toBe(false);
    expect(operatorsFor(ordinary)).toContain("equals");
  });

  it("rejects reading a credential's exact value", () => {
    const problems = validateAssertion(
      check({ property: "value", target: { label: "Password" }, operator: "equals", expected: "secret" }),
    );
    expect(problems[0]?.field).toBe("operator");
    expect(problems[0]?.message).toContain("empty or nonempty");
  });

  it("rejects an operator the property does not support", () => {
    const problems = validateAssertion(check({ property: "visibility", operator: "equals", expected: "x" }));
    expect(problems[0]?.message).toContain("cannot be used with visibility");
  });

  it("rejects an unknown property outright", () => {
    expect(validateAssertion(check({ property: "colour" as never }))[0]?.field).toBe("property");
  });

  it("requires an expected value only where the operator needs one", () => {
    expect(validateAssertion(check({ property: "text", operator: "contains" }))).toHaveLength(1);
    expect(validateAssertion(check({ property: "visibility", operator: "visible" }))).toEqual([]);
    expect(validateAssertion(check({ property: "value", operator: "empty", target: { label: "Notes" } }))).toEqual([]);
  });

  it("requires a whole number for a count", () => {
    expect(
      validateAssertion(check({ property: "count", operator: "equals", expected: "three" }))[0]?.message,
    ).toContain("whole number");
    expect(validateAssertion(check({ property: "count", operator: "equals", expected: "3" }))).toEqual([]);
  });

  it("rejects an unusable pattern", () => {
    expect(
      validateAssertion(check({ property: "text", operator: "matches", expected: "([" }))[0]?.message,
    ).toContain("not a valid pattern");
  });

  it("needs no element target for a page property", () => {
    expect(isPageProperty("url")).toBe(true);
    expect(
      validateAssertion({
        id: "u",
        kind: "assert",
        enabled: true,
        property: "url",
        operator: "contains",
        expected: "/dashboard",
      } as Step),
    ).toEqual([]);
  });

  it("needs an element target for every element property", () => {
    const problems = validateAssertion({
      id: "v",
      kind: "assert",
      enabled: true,
      property: "visibility",
      operator: "visible",
    } as Step);
    expect(problems[0]?.field).toBe("target");
  });
});

describe("text options (ASSERT-01)", () => {
  it("normalizes whitespace and respects case by default", () => {
    const options = { caseSensitive: true, normalizeWhitespace: true };
    expect(applyTextOptions("  Dashboard   view \n", options)).toBe("Dashboard view");
    expect(applyTextOptions("Dashboard", options)).not.toBe("dashboard");
  });

  it("can ignore case and can preserve whitespace", () => {
    expect(applyTextOptions(" Dashboard ", { caseSensitive: false, normalizeWhitespace: true })).toBe(
      "dashboard",
    );
    expect(applyTextOptions(" Dashboard ", { caseSensitive: true, normalizeWhitespace: false })).toBe(
      " Dashboard ",
    );
  });
});
