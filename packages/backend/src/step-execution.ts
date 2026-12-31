import {
  applyTextOptions,
  compareOptions,
  describeOptionDifference,
  optionLabels,
  isCredentialTarget,
  isPageProperty,
  textOptions,
  validateAssertion,
  type AssertProperty,
} from "@atomy/core";
import { credentialReferenceId, resolveAddress, siteOf } from "@atomy/core";
import type { Step, StepTarget } from "@atomy/core";
import type { Locator, Page } from "playwright";

export interface CredentialPair {
  readonly username: string;
  readonly password: string;
}

/**
 * CRED-01: the values this run may fill, by portable reference. They are resolved
 * once from the project's bindings before anything opens, so no step reaches the
 * vault and no run prompts.
 */
export type CredentialValues = ReadonlyMap<string, string>;

export function credentialValues(pair: CredentialPair | undefined): CredentialValues {
  // §8.2: the POC's two session aliases are references like any other.
  return pair === undefined
    ? new Map()
    : new Map([
        ["qa.username", pair.username],
        ["qa.password", pair.password],
      ]);
}

export class StepFailure extends Error {
  readonly expected: string | undefined;
  readonly observed: string | undefined;

  constructor(message: string, expected?: string, observed?: string) {
    super(message);
    this.name = "StepFailure";
    this.expected = expected;
    this.observed = observed;
  }
}

/** REC-02: resolve by role and accessible name, label or scoped text — never by position. */
export function locatorFor(page: Page, target: StepTarget | undefined, scope?: StepTarget): Locator {
  if (target === undefined) throw new StepFailure("the step has no target");

  // A scope narrows an otherwise ambiguous target to one containing region.
  const root: Page | Locator =
    scope?.name === undefined || scope.name === ""
      ? page
      : page.getByRole((scope.role ?? "group") as never, { name: scope.name, exact: true });

  if (target.role !== undefined && target.name !== undefined) {
    return root.getByRole(target.role as never, { name: target.name, exact: true });
  }
  if (target.label !== undefined) return root.getByLabel(target.label, { exact: true });
  if (target.name !== undefined) return root.getByText(target.name, { exact: true });
  throw new StepFailure("the step's target cannot be resolved");
}

/** FORM-05 / CRED-02: credential values exist only in memory, resolved at execution. */
export function resolveValue(value: string | undefined, credentials: CredentialValues | undefined): string {
  if (value === undefined) return "";
  const id = credentialReferenceId(value);
  if (id === null) return value;
  const resolved = credentials?.get(id);
  if (resolved === undefined) {
    throw new StepFailure(`${value} is required but is not bound in this project`);
  }
  return resolved;
}

export function isCredentialReference(value: string | undefined): boolean {
  return credentialReferenceId(value) !== null;
}

export const ALLOWED_ACTIONS = new Set([
  "goto",
  "fill",
  "click",
  "select",
  "check",
  "uncheck",
  "press",
  "scrollUntil",
]);

export interface ExecutionContext {
  readonly page: Page;
  readonly baseUrl: string;
  readonly credentials?: CredentialValues;
  readonly credentialSites?: Readonly<Record<string, string>>;
  readonly timeoutMs: number;
  readonly beforeFill?: () => Promise<void>;
}

async function fillCredential(context: ExecutionContext, step: Step): Promise<void> {
  const { page } = context;
  const planned = context.credentialSites?.[credentialReferenceId(step.value) ?? ""] ?? siteOf(context.baseUrl);
  const deadline = Date.now() + context.timeoutMs;
  for (;;) {
    const timeout = Math.max(1, deadline - Date.now());
    const control = await locatorFor(page, step.target, step.scope).elementHandle({ timeout });
    const current = siteOf((await control?.ownerFrame())?.url() ?? page.url());
    if (control === null || current !== planned) {
      throw new StepFailure(`refusing to fill a credential on ${current}; it was saved for ${planned}`);
    }
    await context.beforeFill?.();
    try {
      await control.fill(resolveValue(step.value, context.credentials), { timeout });
      return;
    } catch (cause) {
      const replaced = cause instanceof Error && /not attached to the DOM/.test(cause.message);
      if (!replaced || Date.now() >= deadline) throw cause;
    }
  }
}

/** RUN-01: an allowlisted handler per operation. No definition ever supplies code. */
export async function executeAction(context: ExecutionContext, step: Step): Promise<void> {
  const page = context.page;
  const timeout = context.timeoutMs;
  const action = step.action ?? "";
  if (!ALLOWED_ACTIONS.has(action)) throw new StepFailure(`${action} is not a runnable action`);

  switch (action) {
    case "goto": {
      const address = resolveAddress(step.value ?? "", context.baseUrl);
      if (!address.ok) throw new StepFailure(address.message);
      await page.goto(address.url, {
        timeout,
        waitUntil: "domcontentloaded",
      });
      return;
    }
    case "fill": {
      // FORM-05 / AT-21: a credential is applied only on the site it was saved for.
      if (isCredentialReference(step.value)) {
        await fillCredential(context, step);
        return;
      }
      await locatorFor(page, step.target, step.scope).fill(resolveValue(step.value, context.credentials), { timeout });
      return;
    }
    case "click":
      await locatorFor(page, step.target, step.scope).click({ timeout });
      return;
    case "select":
      await locatorFor(page, step.target, step.scope).selectOption(resolveValue(step.value, context.credentials), {
        timeout,
      });
      return;
    case "check":
      await locatorFor(page, step.target, step.scope).check({ timeout });
      return;
    case "uncheck":
      await locatorFor(page, step.target, step.scope).uncheck({ timeout });
      return;
    case "press":
      await page.keyboard.press(step.value ?? "Enter");
      return;

    case "scrollUntil": {
      // REC-01: a deliberate scroll has a target and a stop condition, and is bounded.
      const locator = locatorFor(page, step.target, step.scope);
      const deadline = Date.now() + timeout;
      for (let attempt = 0; ; attempt += 1) {
        if ((await locator.count()) > 0 && (await locator.first().isVisible())) {
          await locator.first().scrollIntoViewIfNeeded({ timeout });
          return;
        }
        if (Date.now() >= deadline) {
          throw new StepFailure(
            `scrolled ${attempt} times without reaching ${step.target?.name ?? step.target?.label ?? "the target"}`,
          );
        }
        await page.mouse.wheel(0, 400);
        await page.waitForTimeout(100);
      }
    }
    default:
      throw new StepFailure(`${action} has no handler`);
  }
}

export interface AssertionOutcome {
  readonly expected: string;
  readonly observed: string;
  readonly elapsedMs: number;
}

interface Reading {
  readonly observed: string;
  readonly satisfied: boolean;
}

async function readVisibility(locator: Locator, operator: string): Promise<Reading> {
  const count = await locator.count();
  if (count === 0) {
    // ASSERT-02: a missing element satisfies hidden or detached when chosen.
    return { observed: "detached", satisfied: operator === "hidden" || operator === "detached" };
  }
  const visible = await locator.first().isVisible();
  const observed = visible ? "visible" : "hidden";
  return {
    observed,
    satisfied:
      operator === "visible"
        ? visible
        : operator === "hidden"
          ? !visible
          : operator === "attached"
            ? true
            : false,
  };
}

async function readText(locator: Locator, step: Step): Promise<Reading> {
  if ((await locator.count()) === 0) return { observed: "no matching element", satisfied: false };
  const raw = (await locator.first().textContent()) ?? "";
  const options = textOptions(step);
  const observed = applyTextOptions(raw, options);
  const expected = applyTextOptions(step.expected ?? "", options);

  switch (step.operator) {
    case "equals":
      return { observed: raw.trim(), satisfied: observed === expected };
    case "contains":
      return { observed: raw.trim(), satisfied: observed.includes(expected) };
    case "matches":
      return {
        observed: raw.trim(),
        satisfied: new RegExp(step.expected ?? "", options.caseSensitive ? "" : "i").test(raw),
      };
    default:
      return { observed: raw.trim(), satisfied: false };
  }
}

async function readValue(locator: Locator, step: Step): Promise<Reading> {
  if ((await locator.count()) === 0) return { observed: "no matching element", satisfied: false };
  const raw = await locator.first().inputValue();
  const credential = isCredentialTarget(step);
  // ASSERT-01: a credential control reports only whether it holds anything.
  const observed = credential ? (raw === "" ? "empty" : "nonempty") : raw;

  switch (step.operator) {
    case "empty":
      return { observed: credential ? observed : raw, satisfied: raw === "" };
    case "nonempty":
      return { observed: credential ? observed : raw, satisfied: raw !== "" };
    case "equals":
      return { observed: raw, satisfied: raw === (step.expected ?? "") };
    default:
      return { observed, satisfied: false };
  }
}

async function readState(locator: Locator, operator: string): Promise<Reading> {
  if ((await locator.count()) === 0) return { observed: "no matching element", satisfied: false };
  const first = locator.first();
  if (operator === "enabled" || operator === "disabled") {
    const enabled = await first.isEnabled();
    return { observed: enabled ? "enabled" : "disabled", satisfied: enabled === (operator === "enabled") };
  }
  const checked = await first.isChecked();
  return { observed: checked ? "ticked" : "not ticked", satisfied: checked === (operator === "checked") };
}

async function readCount(locator: Locator, step: Step): Promise<Reading> {
  const count = await locator.count();
  const expected = Number(step.expected ?? "0");
  const satisfied =
    step.operator === "equals"
      ? count === expected
      : step.operator === "greaterThan"
        ? count > expected
        : step.operator === "lessThan"
          ? count < expected
          : false;
  return { observed: String(count), satisfied };
}

function resolvedExpectation(expected: string, baseUrl: string): string {
  const address = resolveAddress(expected, baseUrl);
  return address.ok ? address.url : expected;
}

function readUrl({ page, baseUrl }: ExecutionContext, step: Step): Reading {
  const url = page.url();
  switch (step.operator) {
    case "equals":
      return { observed: url, satisfied: url === resolvedExpectation(step.expected ?? "", baseUrl) };
    case "contains":
      return { observed: url, satisfied: url.includes(step.expected ?? "") };
    case "matches":
      return { observed: url, satisfied: new RegExp(step.expected ?? "").test(url) };
    default:
      return { observed: url, satisfied: false };
  }
}

async function readGeometry(locator: Locator, page: Page, step: Step): Promise<Reading> {
  if ((await locator.count()) === 0) return { observed: "no matching element", satisfied: false };
  const box = await locator.first().boundingBox();
  if (box === null) return { observed: "not rendered", satisfied: false };

  if (step.operator === "inViewport") {
    const viewport = page.viewportSize();
    const inside =
      viewport !== null &&
      box.y >= 0 &&
      box.x >= 0 &&
      box.y + box.height <= viewport.height &&
      box.x + box.width <= viewport.width;
    return { observed: inside ? "in the viewport" : "outside the viewport", satisfied: inside };
  }

  // above/below compare against a second target named in the expected value.
  const other = page.getByRole("heading", { name: step.expected ?? "", exact: true });
  const otherBox = (await other.count()) === 0 ? null : await other.first().boundingBox();
  if (otherBox === null) {
    return { observed: `no element named “${step.expected ?? ""}”`, satisfied: false };
  }
  const relation = box.y + box.height <= otherBox.y ? "above" : box.y >= otherBox.y + otherBox.height ? "below" : "overlapping";
  return { observed: relation, satisfied: relation === step.operator };
}

/**
 * CHECK-01: compare the dropdown's whole option list, by label and count, without
 * touching what is selected.
 */
async function readOptions(locator: Locator, step: Step): Promise<Reading> {
  if ((await locator.count()) === 0) return { observed: "no matching element", satisfied: false };

  const observed = await locator.first().evaluate((node) => {
    const element = node as HTMLSelectElement;
    if (element.tagName !== "SELECT") return null;
    return [...element.options].map((option) => (option.label || option.textContent || "").trim());
  });
  if (observed === null) return { observed: "not a dropdown", satisfied: false };

  const expected = optionLabels(step.expected);
  const difference = compareOptions(expected, observed, step.requireOrder === true);
  const satisfied =
    difference.missing.length === 0 && difference.unexpected.length === 0 && !difference.misordered;

  return {
    observed: satisfied ? observed.join(", ") : describeOptionDifference(difference),
    satisfied,
  };
}

async function read(context: ExecutionContext, step: Step): Promise<Reading> {
  const property = (step.property ?? "visibility") as AssertProperty;
  if (isPageProperty(property)) return readUrl(context, step);

  const locator = locatorFor(context.page, step.target, step.scope);
  switch (property) {
    case "visibility":
      return await readVisibility(locator, step.operator ?? "");
    case "text":
      return await readText(locator, step);
    case "value":
      return await readValue(locator, step);
    case "state":
      return await readState(locator, step.operator ?? "");
    case "count":
      return await readCount(locator, step);
    case "geometry":
      return await readGeometry(locator, context.page, step);
    case "options":
      return await readOptions(locator, step);
    default:
      return { observed: "", satisfied: false };
  }
}

function expectationOf(step: Step): string {
  const property = (step.property ?? "visibility") as AssertProperty;
  switch (step.operator) {
    case "equals":
      return property === "count" ? `${step.expected ?? ""} matches` : (step.expected ?? "");
    case "contains":
      return `text containing “${step.expected ?? ""}”`;
    case "matches":
      return `text matching /${step.expected ?? ""}/`;
    case "greaterThan":
      return `more than ${step.expected ?? ""} matches`;
    case "lessThan":
      return `fewer than ${step.expected ?? ""} matches`;
    case "containsExactly":
      return `exactly ${optionLabels(step.expected).join(", ")}${step.requireOrder === true ? ", in that order" : ""}`;
    case "checked":
      return "ticked";
    case "unchecked":
      return "not ticked";
    case "above":
    case "below":
      return `${step.operator} “${step.expected ?? ""}”`;
    default:
      return step.operator ?? "";
  }
}

/**
 * ASSERT-02: retry until satisfied or timed out, then report expected, last observed
 * and elapsed time. An invalid selector is always an error, never a pass.
 */
export async function executeAssertion(
  context: ExecutionContext,
  step: Step,
): Promise<AssertionOutcome> {
  // An incompatible operator or an unusable pattern is an error, never a pass.
  const problems = validateAssertion(step);
  if (problems.length > 0) throw new StepFailure(problems[0]!.message);

  const expected = expectationOf(step);
  const budget = step.timeoutMs ?? context.timeoutMs;
  const began = Date.now();
  const deadline = began + budget;
  let observed = "not observed";

  for (;;) {
    const reading = await read(context, step);
    observed = reading.observed;
    if (reading.satisfied) return { expected, observed, elapsedMs: Date.now() - began };
    if (Date.now() >= deadline) {
      throw new StepFailure(`expected ${expected}, observed ${observed}`, expected, observed);
    }
    await context.page.waitForTimeout(100);
  }
}

/**
 * A target can navigate after the last step. Give the page a bounded chance to settle
 * without assuming any particular framework.
 */
export async function settle(page: Page, budgetMs: number): Promise<void> {
  const deadline = Date.now() + budgetMs;
  let url = page.url();
  let stableSince = Date.now();
  while (Date.now() < deadline) {
    await page.waitForTimeout(100);
    const current = page.url();
    if (current !== url) {
      url = current;
      stableSince = Date.now();
      continue;
    }
    if (Date.now() - stableSince >= 600) return;
  }
}
