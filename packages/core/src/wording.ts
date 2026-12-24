import { optionLabels } from "./assertions.js";
import type { NewStep, StepTarget } from "./case-draft.js";

const ROLE_NOUNS: Readonly<Record<string, string>> = {
  textbox: "field",
  searchbox: "field",
  combobox: "field",
  checkbox: "checkbox",
  radio: "option",
};

const ROLE_TITLES: Readonly<Record<string, string>> = {
  textbox: "Field",
  searchbox: "Search field",
  combobox: "Dropdown",
  checkbox: "Checkbox",
  radio: "Option",
};

function titleCase(value: string): string {
  return value === "" ? value : value[0]!.toUpperCase() + value.slice(1);
}

function targetName(target: StepTarget | undefined): string {
  return (target?.label ?? target?.name ?? "").trim();
}

function roleNoun(target: StepTarget | undefined, unknown = "element"): string {
  const role = target?.role;
  return role === undefined ? unknown : (ROLE_NOUNS[role] ?? role);
}

function isFoundByText(target: StepTarget | undefined): boolean {
  return target !== undefined && target.role === undefined && target.label === undefined && targetName(target) !== "";
}

export function targetTitle(target: StepTarget | undefined, tag = "element"): string {
  const role = target?.role;
  if (isFoundByText(target)) return "Text";
  if (role === undefined) return titleCase(tag);
  return ROLE_TITLES[role] ?? titleCase(role);
}

function namedTarget(target: StepTarget | undefined, unknown = "element"): string {
  const name = targetName(target);
  if (isFoundByText(target)) return `“${name}”`;
  const noun = roleNoun(target, unknown);
  return name === "" ? `the ${noun}` : `the ${name} ${noun}`;
}

function pageName(value: string | undefined): string {
  let path = value ?? "/";
  try {
    path = new URL(path).pathname;
  } catch {
    path = path.split(/[?#]/)[0] ?? "/";
  }
  const last = path.split("/").filter((part) => part !== "").at(-1);
  if (last === undefined) return "home";
  let decoded = last;
  try {
    decoded = decodeURIComponent(last);
  } catch {
    return "next";
  }
  const words = decoded.replace(/\.[a-z0-9]+$/i, "").replace(/[-_]+/g, " ").trim().toLowerCase();
  return /^[a-z][a-z ]{0,40}$/.test(words) ? words : "next";
}

function assertionClause(step: NewStep): string {
  const target = namedTarget(step.target);
  const reader = targetName(step.target) === (step.expected ?? "").trim() ? `the ${roleNoun(step.target, "text")}` : target;
  const expected = step.expected ?? "";
  if (step.property === "count") {
    const comparison =
      step.operator === "greaterThan" ? "more than " : step.operator === "lessThan" ? "fewer than " : "";
    return `the page has ${comparison}${expected} ${targetName(step.target) || "matching"} ${roleNoun(step.target)}${expected === "1" && comparison === "" ? "" : "s"}`;
  }
  const subject = step.property === "url" ? "the page address" : reader;
  switch (step.operator ?? "visible") {
    case "visible":
      return `${target} is visible`;
    case "hidden":
      return `${target} is hidden`;
    case "attached":
      return `${target} is on the page`;
    case "detached":
      return `${target} is not on the page`;
    case "equals":
      return `${subject} ${step.property === "url" ? "is" : "reads"} “${expected}”`;
    case "contains":
      return `${subject} contains “${expected}”`;
    case "matches":
      return `${subject} matches ${expected}`;
    case "empty":
      return `${target} is empty`;
    case "nonempty":
      return `${target} has a value`;
    case "enabled":
      return `${target} is enabled`;
    case "disabled":
      return `${target} is disabled`;
    case "checked":
      return `${target} is ticked`;
    case "unchecked":
      return `${target} is not ticked`;
    case "inViewport":
      return `${target} is in view`;
    case "above":
      return `${target} is above ${expected}`;
    case "below":
      return `${target} is below ${expected}`;
    default:
      return `${target} matches`;
  }
}

export function suggestedInstruction(step: NewStep): string {
  if (step.kind === "assert") {
    return step.property === "options"
      ? `Check the available options in ${namedTarget(step.target)}.`
      : `Check that ${assertionClause(step)}.`;
  }
  if (step.kind === "screenshot") return "Take a screenshot.";
  if (step.kind === "block") return `Run ${step.blockRef?.name ?? step.blockRef?.id ?? "the block"}.`;
  if (step.kind === "manual") return step.description ?? "Perform this step by hand.";
  const name = targetName(step.target) || `the ${roleNoun(step.target)}`;
  switch (step.action) {
    case "goto":
      return `Open the ${pageName(step.value)} page.`;
    case "fill":
      return `Fill ${namedTarget(step.target, "field")}.`;
    case "select":
      return `Choose an option in ${namedTarget(step.target, "field")}.`;
    case "check":
      return `Tick ${name}.`;
    case "uncheck":
      return `Clear ${name}.`;
    case "press":
      return `Press ${step.value ?? "Enter"}.`;
    case "scrollUntil":
      return `Scroll until ${name} is visible.`;
    default:
      return `Select ${name}.`;
  }
}

export function suggestedExpectation(step: NewStep): string {
  if (step.kind !== "assert") return "";
  if (step.property === "options") {
    const labels = optionLabels(step.expected);
    const listed =
      labels.length < 2 ? labels.join("") : `${labels.slice(0, -1).join(", ")} and ${labels.at(-1)}`;
    return `Only ${listed} ${labels.length === 1 ? "is" : "are"} available.`;
  }
  return `${titleCase(assertionClause(step))}.`;
}

export function suggestedStepInstruction(steps: readonly NewStep[]): string {
  const actions = steps.filter((step) => step.kind === "action" || step.kind === "block" || step.kind === "manual");
  const signsIn =
    steps.some((step) => step.kind === "action" && step.action === "fill") &&
    steps.some((step) => step.action === "click" && /^(sign|log) ?in$/i.test(targetName(step.target)));
  if (signsIn) return "Sign in.";
  const chosen = [...actions].reverse().find((step) => step.action === "click") ?? actions.at(-1) ?? steps[0];
  return chosen === undefined ? "" : suggestedInstruction(chosen);
}

export function operationCounts(steps: readonly NewStep[]): string {
  const counted = (count: number, noun: string): string[] =>
    count === 0 ? [] : [`${count} ${noun}${count === 1 ? "" : "s"}`];
  const of = (kind: NewStep["kind"]): number => steps.filter((step) => step.kind === kind).length;
  return [
    ...counted(of("action"), "action"),
    ...counted(of("block"), "block"),
    ...counted(of("manual"), "manual step"),
    ...counted(of("assert"), "check"),
    ...counted(of("screenshot"), "screenshot"),
  ].join(" · ");
}

const TITLE_FILLER = new Set(["check", "verify", "test", "validate", "the", "a", "an", "that", "and", "of", "to"]);

export function suggestCaseId(title: string, group: string, taken: readonly string[]): string {
  const words = `${group.trim() === "" ? title : group}`.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  const word = words.find((entry) => !TITLE_FILLER.has(entry)) ?? "case";
  return nextCaseId(`${word.slice(0, 3).toUpperCase()}-001`, taken);
}

export function nextCaseId(wanted: string, taken: readonly string[]): string {
  const used = new Set(taken);
  const match = /^(.*?)(\d+)$/.exec(wanted);
  const stem = match?.[1] ?? `${wanted}-`;
  const digits = match?.[2] ?? "001";
  for (let number = Number(digits); ; number += 1) {
    const candidate = `${stem}${String(number).padStart(digits.length, "0")}`;
    if (!used.has(candidate)) return candidate;
  }
}

export function nextName(wanted: string, taken: readonly string[]): string {
  const used = new Set(taken.map((name) => name.toLowerCase()));
  for (let suffix = 2; ; suffix += 1) {
    const candidate = `${wanted} ${suffix}`;
    if (!used.has(candidate.toLowerCase())) return candidate;
  }
}
