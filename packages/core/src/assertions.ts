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
  "options",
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
  // CHECK-01: the dropdown's whole option list, compared by label and count.
  options: ["containsExactly"],
};

export const PROPERTY_LABELS: Readonly<Record<AssertProperty, string>> = {
  visibility: "Visibility",
  text: "Text",
  value: "Value",
  state: "State",
  count: "Number on page",
  url: "Page address",
  geometry: "Position",
  options: "Available options",
};

export const OPERATOR_LABELS: Readonly<Record<string, string>> = {
  visible: "Visible",
  hidden: "Hidden",
  attached: "On the page",
  detached: "Not on the page",
  equals: "Equals",
  contains: "Contains",
  matches: "Matches pattern",
  empty: "Is empty",
  nonempty: "Has a value",
  enabled: "Enabled",
  disabled: "Disabled",
  checked: "Ticked",
  unchecked: "Not ticked",
  greaterThan: "More than",
  lessThan: "Fewer than",
  inViewport: "In view",
  above: "Above",
  below: "Below",
  containsExactly: "Contains exactly",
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
  "containsExactly",
]);

/** CHECK-01: one label per line, as the analyst confirmed them. */
export function optionLabels(expected: string | undefined): readonly string[] {
  return (expected ?? "")
    .split("\n")
    .map((label) => label.trim())
    .filter((label) => label !== "");
}

export interface OptionDifference {
  readonly missing: readonly string[];
  readonly unexpected: readonly string[];
  readonly misordered: boolean;
}

/**
 * CHECK-01: compare every expected label and its count with the options the page
 * offers. Order is ignored unless the analyst required it.
 */
export function compareOptions(
  expected: readonly string[],
  observed: readonly string[],
  requireOrder: boolean,
): OptionDifference {
  const counts = (labels: readonly string[]): Map<string, number> => {
    const tally = new Map<string, number>();
    for (const label of labels) tally.set(label, (tally.get(label) ?? 0) + 1);
    return tally;
  };

  const wanted = counts(expected);
  const found = counts(observed);
  const missing: string[] = [];
  const unexpected: string[] = [];

  for (const [label, count] of wanted) {
    const shortfall = count - (found.get(label) ?? 0);
    for (let index = 0; index < shortfall; index += 1) missing.push(label);
  }
  for (const [label, count] of found) {
    const surplus = count - (wanted.get(label) ?? 0);
    for (let index = 0; index < surplus; index += 1) unexpected.push(label);
  }

  const sameSet = missing.length === 0 && unexpected.length === 0;
  const misordered =
    requireOrder && sameSet && expected.some((label, index) => observed[index] !== label);

  return { missing, unexpected, misordered };
}

export function describeOptionDifference(difference: OptionDifference): string {
  const parts: string[] = [];
  if (difference.missing.length > 0) parts.push(`missing ${difference.missing.join(", ")}`);
  if (difference.unexpected.length > 0) parts.push(`unexpected ${difference.unexpected.join(", ")}`);
  if (difference.misordered) parts.push("in a different order");
  return parts.length === 0 ? "the expected options" : parts.join("; ");
}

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

  if (
    property !== "options" &&
    step.operator !== undefined &&
    needsExpected(step.operator) &&
    (step.expected ?? "") === ""
  ) {
    problems.push({ field: "expected", message: "Enter the expected value." });
  }

  if (property === "options" && step.operator === "containsExactly") {
    if (optionLabels(step.expected).length === 0) {
      problems.push({ field: "expected", message: "List the options you expect, one per line." });
    }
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
