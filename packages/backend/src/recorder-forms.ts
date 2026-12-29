import {
  OPERATORS_BY_PROPERTY,
  OPERATOR_LABELS,
  PROPERTY_LABELS,
  credentialReferenceId,
  isPageProperty,
  needsExpected,
  operationCounts,
  operatorsFor,
  screenshotCaption,
  screenshotNote,
  screenshotSubject,
  suggestedExpectation,
  suggestedInstruction,
  suggestedStepInstruction,
  targetTitle,
  validateAssertion,
  validateStep,
  type AssertOperator,
  type AssertProperty,
  type CheckScreen,
  type Choice,
  type NewStep,
  type OperationView,
  type RecorderEvent,
  type StepScreen,
  type StepTarget,
  type ValueSource,
} from "@atomy/core";
import type { RecordedOperation } from "./recorder-session.js";

export interface CheckForm {
  readonly event: RecorderEvent;
  readonly pageUrl: string;
  matchCount: number;
  property: AssertProperty;
  operator: AssertOperator;
  expected: string;
  options: { label: string; checked: boolean }[] | null;
  requireOrder: boolean;
  instruction: string | null;
  screenshot: boolean;
  fullPage: boolean;
  readonly tallerThanScreen: boolean;
  timeoutSeconds: string;
  within: string;
}

export interface StepForm {
  readonly index: number | null;
  readonly finishing: boolean;
  text: string;
  expected: string;
  readonly actions: Map<number, string>;
  readonly captions: Map<number, string>;
  blockOn: boolean;
  blockName: string;
}

export type SavedNames = (referenceId: string) => string | null;

export function refinementChoices(within: readonly StepTarget[]): readonly Choice[] {
  return within.map((scope, index) => ({
    value: String(index),
    label: `${scope.name ?? ""} · ${targetTitle(scope)}`,
  }));
}

function propertiesFor(event: RecorderEvent): readonly AssertProperty[] {
  const role = event.target?.role;
  const observed = event.observed;
  if (event.target?.tag === "select") return ["options", "visibility", "state", "count", "url"];
  if (observed?.sensitive === true) return ["value", "visibility", "state"];
  if (role === "checkbox" || role === "radio") return ["state", "visibility", "count", "url"];
  if (observed?.fillable === true) return ["visibility", "value", "state", "count", "url"];
  if (observed?.state !== undefined) return ["visibility", "text", "state", "count", "url"];
  return ["visibility", "text", "count", "url"];
}

function defaultOperator(form: Pick<CheckForm, "event">, property: AssertProperty): AssertOperator {
  if (property === "state") return form.event.observed?.state ?? "enabled";
  if (property === "value" && form.event.observed?.sensitive === true) return "nonempty";
  return OPERATORS_BY_PROPERTY[property][0] as AssertOperator;
}

function defaultExpectation(form: Pick<CheckForm, "event" | "pageUrl" | "matchCount">, property: AssertProperty): string {
  if (property === "text") return form.event.observed?.text ?? "";
  if (property === "url") return form.pageUrl;
  if (property === "count") return String(form.matchCount);
  return "";
}

export function openCheck(event: RecorderEvent, pageUrl: string, matchCount: number, tallerThanScreen: boolean): CheckForm {
  const property = propertiesFor(event)[0]!;
  const seed = { event, pageUrl, matchCount };
  return {
    ...seed,
    property,
    operator: defaultOperator(seed, property),
    expected: defaultExpectation(seed, property),
    options: event.observed?.options?.map((label) => ({ label, checked: true })) ?? null,
    requireOrder: false,
    instruction: null,
    screenshot: false,
    fullPage: tallerThanScreen,
    tallerThanScreen,
    timeoutSeconds: "5",
    within: "",
  };
}

export function chooseProperty(form: CheckForm, property: string): void {
  const chosen = propertiesFor(form.event).find((entry) => entry === property);
  if (chosen === undefined) return;
  form.property = chosen;
  form.operator = defaultOperator(form, chosen);
  form.expected = defaultExpectation(form, chosen);
}

export function checkScope(form: CheckForm): StepTarget | undefined {
  return form.within === "" ? undefined : form.event.target?.within?.[Number(form.within)];
}

export function checkStep(form: CheckForm): NewStep {
  const target = form.event.target;
  const scope = checkScope(form);
  const labels = (form.options ?? []).filter((option) => option.checked).map((option) => option.label);
  return {
    kind: "assert",
    property: form.property,
    operator: form.operator,
    ...(target === undefined || isPageProperty(form.property)
      ? {}
      : {
          target: {
            ...(target.role === undefined ? {} : { role: target.role }),
            ...(target.name === undefined ? {} : { name: target.name }),
            ...(target.label === undefined ? {} : { label: target.label }),
          },
        }),
    ...(needsExpected(form.operator)
      ? { expected: form.property === "options" ? labels.join("\n") : form.expected }
      : {}),
    ...(form.property === "options" && form.requireOrder ? { requireOrder: true } : {}),
    ...(scope === undefined ? {} : { scope }),
    ...(form.screenshot ? { screenshot: { area: form.fullPage ? "fullPage" : "viewport" } } : {}),
  };
}

function screenshotAdvice(form: CheckForm, step: NewStep): string {
  const subject = screenshotSubject(step);
  return form.tallerThanScreen && !form.fullPage && subject !== null
    ? `${subject.name ?? subject.label ?? "This element"} is taller than the screen. Tick Full page to show all of it.`
    : screenshotNote(step);
}

export function checkTimeout(form: CheckForm): number | null {
  const seconds = Number(form.timeoutSeconds);
  return Number.isFinite(seconds) && seconds > 0 && seconds <= 120 ? Math.round(seconds * 1000) : null;
}

export function checkProblem(form: CheckForm): string | null {
  const counted = form.property === "count" || isPageProperty(form.property);
  const { name, label } = form.event.target ?? {};
  if (!isPageProperty(form.property) && (name ?? label ?? "") === "") {
    return "This area has no name Atomy can find it by. Cancel, then pick a heading, button or text inside it.";
  }
  if (!counted && form.matchCount === 0) return "This element is no longer on the page. Pick it again.";
  if (!counted && form.matchCount > 1) return `${form.matchCount} matches · Refine target`;
  if (checkTimeout(form) === null) return "Enter a timeout between 1 and 120 seconds.";
  return validateAssertion({ id: "check", enabled: true, ...checkStep(form) })[0]?.message ?? null;
}

function expectedLabel(form: CheckForm): string | null {
  if (!needsExpected(form.operator) || form.property === "options") return null;
  if (form.property === "count") return "Expected number";
  if (form.property === "url") return "Expected address";
  return form.property === "value" ? "Expected value" : "Expected text";
}

export function checkScreen(form: CheckForm): CheckScreen {
  const step = checkStep(form);
  const problem = checkProblem(form);
  const target = form.event.target;
  const choices = (property: AssertProperty): readonly Choice[] => {
    const allowed =
      form.event.observed?.sensitive === true && property === "value"
        ? ["empty", "nonempty"]
        : property === "state" && target?.role !== "checkbox" && target?.role !== "radio"
          ? ["enabled", "disabled"]
          : operatorsFor({ id: "check", enabled: true, ...step });
    return allowed.map((value) => ({ value, label: OPERATOR_LABELS[value] ?? value }));
  };
  return {
    id: "check",
    targetName: target?.label ?? target?.name ?? target?.tag ?? "Element",
    targetTitle: targetTitle(target, target?.tag),
    matchCount: form.matchCount,
    properties: propertiesFor(form.event).map((value) => ({ value, label: PROPERTY_LABELS[value] })),
    property: form.property,
    operators: choices(form.property),
    operator: form.operator,
    expectedLabel: expectedLabel(form),
    expected: form.expected,
    options: form.property === "options" ? form.options : null,
    requireOrder: form.requireOrder,
    instruction: form.instruction ?? suggestedInstruction(step),
    screenshot: { on: form.screenshot, fullPage: form.fullPage, note: screenshotAdvice(form, step) },
    timeoutSeconds: form.timeoutSeconds,
    refinements: refinementChoices(target?.within ?? []),
    within: form.within,
    problem,
    canAdd: problem === null,
    savedValues: form.event.observed?.fillable === true && form.event.observed.selector !== undefined,
  };
}

const OPERATION_KINDS: Readonly<Record<NewStep["kind"], OperationView["kind"]>> = {
  action: "action",
  assert: "check",
  block: "block",
  manual: "manual",
};

const PAGE_OPENING_KEY = 0;

export function wordingOf(operation: RecordedOperation): string {
  return operation.step.description ?? suggestedInstruction(operation.step);
}

function sourceOf({ step, typed }: RecordedOperation, savedName: SavedNames): ValueSource | null {
  if (step.action !== "fill") return null;
  const referenceId = credentialReferenceId(step.value);
  if (referenceId === null) return { kind: "test-data", value: step.value ?? "" };
  const name = savedName(referenceId);
  if (name !== null) return { kind: "vault", name };
  return typed ? { kind: "unsaved" } : null;
}

export function operationView(operation: RecordedOperation, savedName: SavedNames = () => null): OperationView {
  const { step } = operation;
  const issue = validateStep({ id: "operation", enabled: true, ...step }).find((entry) => entry.field !== "value");
  return {
    key: operation.key,
    kind: OPERATION_KINDS[step.kind],
    text: wordingOf(operation),
    screenshot: step.screenshot !== undefined,
    issue: issue?.message ?? null,
    refinements: issue?.field === "scope" ? refinementChoices(operation.within) : [],
    source: sourceOf(operation, savedName),
  };
}

export function openStep(
  operations: readonly RecordedOperation[],
  position: {
    index: number | null;
    finishing: boolean;
    text?: string;
    expected?: string;
  },
): StepForm {
  const steps = operations.map((operation) => operation.step);
  const performed = operations.filter((operation) => operation.key !== PAGE_OPENING_KEY);
  const inserted = performed.length === 1 ? performed[0]?.wording : undefined;
  return {
    index: position.index,
    finishing: position.finishing,
    text: position.text ?? inserted ?? suggestedStepInstruction(steps),
    expected: position.expected ?? steps.map(suggestedExpectation).filter((text) => text !== "").join(" "),
    actions: new Map(operations.map((operation) => [operation.key, wordingOf(operation)])),
    captions: new Map(
      operations
        .filter((operation) => operation.step.screenshot !== undefined)
        .map((operation) => [operation.key, screenshotCaption(operation.step)]),
    ),
    blockOn: false,
    blockName: "",
  };
}

export function stepScreen(
  form: StepForm,
  operations: readonly RecordedOperation[],
  options: { number: number; offersBlock: boolean; blockRemedy: string | null; savedName: SavedNames },
): StepScreen {
  const views = operations.map((operation) => ({
    ...operationView(operation, options.savedName),
    ...(form.actions.has(operation.key) ? { text: form.actions.get(operation.key)! } : {}),
  }));
  return {
    id: "step",
    number: options.number,
    editing: form.index !== null,
    counts: operationCounts(operations.map((operation) => operation.step)),
    details: operations
      .filter((operation) => operation.step.kind === "assert")
      .flatMap(({ step }) => [
        suggestedExpectation(step),
        ...(step.screenshot === undefined
          ? []
          : [`Screenshot · ${step.screenshot.area === "fullPage" ? "Full page" : "Current screen"}`]),
      ]),
    text: form.text,
    expected: form.expected,
    actions: views.filter((view) => view.kind !== "check"),
    checks: views.filter((view) => view.kind === "check"),
    captions: [...form.captions].map(([key, text]) => ({ key, text })),
    block: options.offersBlock
      ? {
          on: form.blockOn,
          name: form.blockName,
          remedy: options.blockRemedy,
        }
      : null,
  };
}
