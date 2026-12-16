import type { NewStep, StepTarget } from "@atomy/core";
import { chromium, type Locator, type Page } from "playwright";
import type { CredentialPair } from "./step-execution.js";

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
  readonly headless?: boolean;
  readonly timeoutMs?: number;
}

const CREDENTIAL_PATTERN = /^\{credential:\s*(qa\.username|qa\.password)\}$/;

/** RUN-01: no downloaded scripts, no arbitrary JavaScript, no shell expressions. */
const ALLOWED = new Set(["goto", "fill", "click", "select", "check", "uncheck", "press"]);

/**
 * A target can navigate after the last step: PYSX signs in over its live channel and
 * only then replaces the document. Give the page a bounded chance to settle before
 * reporting where replay ended, without assuming any particular framework.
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

function resolveValue(value: string | undefined, credentials: CredentialPair | undefined): string {
  if (value === undefined) return "";
  const match = CREDENTIAL_PATTERN.exec(value);
  if (match === null) return value;
  if (credentials === undefined) throw new Error(`${value} is required but no credentials are set`);
  return match[1] === "qa.username" ? credentials.username : credentials.password;
}

/**
 * REC-04 / GUI-05: replay the recorded operations in a fresh context that carries no
 * authoring instrumentation at all, so a pass cannot depend on the recorder.
 */
export async function replay(
  steps: readonly NewStep[],
  options: ReplayOptions,
): Promise<ReplayResult> {
  const browser = await chromium.launch({ headless: options.headless ?? true });
  const timeout = options.timeoutMs ?? 10_000;
  const results: ReplayStepResult[] = [];
  let finalUrl: string | null = null;

  try {
    // A fresh context: no addInitScript, no binding, nothing of Atomy's inside it.
    const context = await browser.newContext();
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
            const value = resolveValue(step.value, options.credentials);
            await page.goto(new URL(value, options.startUrl).toString(), {
              timeout,
              waitUntil: "domcontentloaded",
            });
            break;
          }
          case "fill":
            await locatorFor(page, step.target).fill(resolveValue(step.value, options.credentials), {
              timeout,
            });
            break;
          case "click":
            await locatorFor(page, step.target).click({ timeout });
            break;
          case "select":
            await locatorFor(page, step.target).selectOption(resolveValue(step.value, options.credentials), {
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
