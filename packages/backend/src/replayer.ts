import { credentialReferenceId } from "@atomy/core";
import type { NewStep, StepTarget } from "@atomy/core";
import { type Locator, type Page } from "playwright";
import { BrowserService } from "./browser-service.js";
import { credentialValues, type CredentialPair, type CredentialValues } from "./step-execution.js";

export interface ReplayStepResult {
  readonly index: number;
  readonly action: string;
  readonly outcome: "passed" | "failed";
  readonly detail?: string;
}

export interface ReplayResult {
  readonly outcome: "passed" | "failed";
  readonly steps: readonly ReplayStepResult[];
  readonly finalUrl: string | null;
}

export interface ReplayOptions {
  readonly startUrl: string;
  readonly credentials?: CredentialPair;
  readonly credentialValues?: CredentialValues;
  readonly headless?: boolean;
  readonly browsers?: BrowserService;
  readonly timeoutMs?: number;
}


/** RUN-01: no downloaded scripts, no arbitrary JavaScript, no shell expressions. */
const ALLOWED = new Set(["goto", "fill", "click", "select", "check", "uncheck", "press"]);

/**
 * Wait briefly for navigation caused by the final recorded action to settle.
 */
async function settle(page: Page, budgetMs: number): Promise<void> {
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

function locatorFor(page: Page, target: StepTarget | undefined): Locator {
  if (target === undefined) throw new Error("the step has no target");
  if (target.role !== undefined && target.name !== undefined) {
    return page.getByRole(target.role as never, { name: target.name, exact: true });
  }
  if (target.label !== undefined) return page.getByLabel(target.label, { exact: true });
  if (target.name !== undefined) return page.getByText(target.name, { exact: true });
  throw new Error("the step's target cannot be resolved");
}

function resolveValue(value: string | undefined, values: CredentialValues | undefined): string {
  if (value === undefined) return "";
  const id = credentialReferenceId(value);
  if (id === null) return value;
  const resolved = values?.get(id);
  if (resolved === undefined) throw new Error(`${value} is required but is not bound in this project`);
  return resolved;
}

/**
 * REC-04 / GUI-05: replay the recorded operations in a fresh context that carries no
 * authoring instrumentation at all, so a pass cannot depend on the recorder.
 */
export async function replay(
  steps: readonly NewStep[],
  options: ReplayOptions,
): Promise<ReplayResult> {
  const browsers =
    options.browsers ??
    new BrowserService({ settings: { authoring: options.headless === false ? "headed" : "headless" } });
  const { browser, plan } = await browsers.launch("setup");
  const values = options.credentialValues ?? credentialValues(options.credentials);
  const timeout = options.timeoutMs ?? 10_000;
  const results: ReplayStepResult[] = [];
  let finalUrl: string | null = null;

  try {
    // A fresh context: no addInitScript, no binding, nothing of Atomy's inside it.
    const context = await browser.newContext({ viewport: plan.viewport });
    const page = await context.newPage();
    await page.goto(options.startUrl, { timeout, waitUntil: "domcontentloaded" });

    for (const [index, step] of steps.entries()) {
      const action = step.action ?? step.kind;
      if (!ALLOWED.has(action)) {
        results.push({ index, action, outcome: "failed", detail: `${action} is not replayable` });
        break;
      }

      try {
        switch (action) {
          case "goto": {
            const value = resolveValue(step.value, values);
            await page.goto(new URL(value, options.startUrl).toString(), {
              timeout,
              waitUntil: "domcontentloaded",
            });
            break;
          }
          case "fill":
            await locatorFor(page, step.target).fill(resolveValue(step.value, values), {
              timeout,
            });
            break;
          case "click":
            await locatorFor(page, step.target).click({ timeout });
            break;
          case "select":
            await locatorFor(page, step.target).selectOption(resolveValue(step.value, values), {
              timeout,
            });
            break;
          case "check":
            await locatorFor(page, step.target).check({ timeout });
            break;
          case "uncheck":
            await locatorFor(page, step.target).uncheck({ timeout });
            break;
          case "press":
            await page.keyboard.press(step.value ?? "Enter");
            break;
          default:
            throw new Error(`${action} has no handler`);
        }
        results.push({ index, action, outcome: "passed" });
      } catch (cause) {
        const detail = cause instanceof Error ? (cause.message.split("\n")[0] ?? "") : String(cause);
        results.push({ index, action, outcome: "failed", detail });
        break;
      }
    }

    await settle(page, Math.min(timeout, 3000));
    finalUrl = page.url();
    await context.close();
  } finally {
    await browser.close();
  }

  return {
    outcome: results.every((entry) => entry.outcome === "passed") ? "passed" : "failed",
    steps: results,
    finalUrl,
  };
}
