import type { Step } from "./case-draft.js";

/** ASSERT-01: the properties a check can read. */
export const ASSERT_PROPERTIES = [
  "visibility",
  "text",
  "value",
  "state",
  "count",
  "url",
  "geometry",
] as const;

export type AssertProperty = (typeof ASSERT_PROPERTIES)[number];

export const OPERATORS_BY_PROPERTY: Record<AssertProperty, readonly string[]> = {
  visibility: ["visible", "hidden", "attached", "detached"],
  text: ["equals", "contains", "matches"],
  value: ["equals", "empty", "nonempty"],
  state: ["enabled", "disabled", "checked", "unchecked"],
  count: ["equals", "greaterThan", "lessThan"],
  url: ["equals", "contains", "matches"],
  geometry: ["inViewport", "above", "below"],
};

/** Operators that need an expected value supplied. */
const NEEDS_EXPECTED = new Set([
  "equals",
  "contains",
  "matches",
  "greaterThan",
  "lessThan",
  "above",
  "below",
]);

/** A check on a page-level property needs no element target. */
const PAGE_PROPERTIES = new Set<AssertProperty>(["url"]);

const SENSITIVE_TARGET = /pass|secret|otp|token|cvv/i;

export function isPageProperty(property: AssertProperty): boolean {
  return PAGE_PROPERTIES.has(property);
}

export function needsExpected(operator: string): boolean {
  return NEEDS_EXPECTED.has(operator);
}

/** ASSERT-01: a credential control reports only whether it is empty. */
export function isCredentialTarget(step: Step): boolean {
  const described = `${step.target?.label ?? ""} ${step.target?.name ?? ""}`;
  return SENSITIVE_TARGET.test(described);
}

export function operatorsFor(step: Step): readonly string[] {
  const property = (step.property ?? "visibility") as AssertProperty;
  if (property === "value" && isCredentialTarget(step)) return ["empty", "nonempty"];
  return OPERATORS_BY_PROPERTY[property] ?? [];
}

export interface AssertProblem {
  readonly field: string;
  readonly message: string;
}

/** Validate a check before it can be saved or run. */
export function validateAssertion(step: Step): readonly AssertProblem[] {
  const problems: AssertProblem[] = [];
  const property = (step.property ?? "visibility") as AssertProperty;

  if (!ASSERT_PROPERTIES.includes(property)) {
    problems.push({ field: "property", message: `“${String(step.property)}” is not a property Atomy can check.` });
    return problems;
  }

  if (step.operator === undefined) {
    problems.push({ field: "operator", message: "Choose what to check." });
  } else if (!operatorsFor(step).includes(step.operator)) {
    problems.push({
      field: "operator",
      message: isCredentialTarget(step) && property === "value"
        ? "A credential field can only be checked for empty or nonempty."
        : `“${step.operator}” cannot be used with ${property}.`,
    });
  }

  if (!isPageProperty(property) && (step.target?.name ?? step.target?.label ?? "") === "") {
    problems.push({ field: "target", message: "Choose the element this step acts on." });
  }

  if (step.operator !== undefined && needsExpected(step.operator) && (step.expected ?? "") === "") {
    problems.push({ field: "expected", message: "Enter the expected value." });
  }

  if (property === "count" && step.operator !== undefined && needsExpected(step.operator)) {
    if (!/^\d+$/.test(step.expected ?? "")) {
      problems.push({ field: "expected", message: "A count must be a whole number." });
    }
  }

  if ((property === "text" || property === "url") && step.operator === "matches") {
    try {
      new RegExp(step.expected ?? "");
    } catch {
      problems.push({ field: "expected", message: "That is not a valid pattern." });
    }
  }

  return problems;
}

export interface TextOptions {
  readonly caseSensitive: boolean;
  readonly normalizeWhitespace: boolean;
}

export function textOptions(step: Step): TextOptions {
  return {
    // ASSERT-01 defaults: normalized whitespace, case sensitive.
    caseSensitive: step.caseSensitive ?? true,
    normalizeWhitespace: step.normalizeWhitespace ?? true,
  };
}

export function applyTextOptions(value: string, options: TextOptions): string {
  const normalized = options.normalizeWhitespace ? value.trim().replace(/\s+/g, " ") : value;
  return options.caseSensitive ? normalized : normalized.toLowerCase();
}
