import { credentialIdsIn, type NewStep, type PlannedStep, type Step } from "@atomy/core";
import type { Page } from "playwright";
import { bringIntoView } from "./check-screenshot.js";
import { bridgeFor } from "./page-bridge.js";
import {
  executeAction,
  executeAssertion,
  locatorFor,
  settle,
  StepFailure,
  type CredentialValues,
  type ExecutionContext,
} from "./step-execution.js";

export async function replayStep(execution: ExecutionContext, step: Step): Promise<void> {
  if (step.kind === "manual") {
    throw new StepFailure("This step is done by hand. Do it in the browser and get to the page you want, then resume.");
  }
  if (step.kind !== "assert") return executeAction(execution, step);
  await executeAssertion(execution, step);
  await bringIntoView(execution.page, step).catch(() => null);
}

export async function replayProblem(page: Page, step: NewStep, cause: unknown): Promise<string> {
  const message = cause instanceof Error ? (cause.message.split("\n")[0] ?? "") : String(cause);
  const path = new URL(page.url()).pathname;
  const name = step.target?.name ?? step.target?.label ?? "the element";
  const timedOut = /Timeout \d+ms exceeded/.test(message);
  if (cause instanceof StepFailure && cause.expected !== undefined) {
    return cause.observed === "no matching element" || cause.observed === "detached"
      ? `Couldn’t find ${name} on ${path}.`
      : `The check on ${name} did not pass: ${message}.`;
  }
  if (step.target === undefined) return timedOut ? "The page took too long to respond." : message;
  if (!timedOut) return message;
  const found = await locatorFor(page, step.target, step.scope).count().catch(() => 0);
  if (found === 0) return `Couldn’t find ${name} on ${path}.`;
  if (found > 1) return `Found ${found} elements named ${name} on ${path}.`;
  return `${name} on ${path} could not be used.`;
}

export interface SetupValues {
  readonly values: CredentialValues;
  readonly removed: AbortSignal;
}

export interface SetupReplay {
  readonly page: Page;
  readonly baseUrl: string;
  readonly credentialSites: Readonly<Record<string, string>>;
  readonly steps: readonly PlannedStep[];
  readonly signal: AbortSignal;
  approves(url: string): boolean;
  resolve(referenceIds: readonly string[]): Promise<SetupValues | null>;
  ask(planned: PlannedStep): Promise<boolean>;
}

export type SetupOutcome =
  | { readonly kind: "ready" }
  | { readonly kind: "cancelled" }
  | { readonly kind: "stopped"; readonly index: number; readonly reason: string };

const STEP_TIMEOUT_MS = 10_000;

class SetupCancelled extends Error {}

async function documentOf(page: Page): Promise<string> {
  const id = await bridgeFor(page)?.call<string>("__atomyDocumentId");
  return `${id ?? ""} ${page.url()}`;
}

async function runCredentialStep(setup: SetupReplay, planned: PlannedStep, referenceIds: readonly string[]): Promise<void> {
  const { page, baseUrl, signal } = setup;
  const { step } = planned;
  let waitedOn: string | null = null;
  let held = await setup.resolve(referenceIds);
  while (held === null) {
    if (step.target !== undefined) {
      await locatorFor(page, step.target, step.scope).elementHandle({ timeout: STEP_TIMEOUT_MS });
    }
    waitedOn ??= await documentOf(page);
    if (!(await setup.ask(planned))) throw new SetupCancelled();
    held = await setup.resolve(referenceIds);
  }
  const { values, removed } = held;
  await replayStep(
    {
      page,
      baseUrl,
      credentials: values,
      credentialSites: setup.credentialSites,
      timeoutMs: STEP_TIMEOUT_MS,
      beforeFill: async () => {
        if (waitedOn !== null && (await documentOf(page)) !== waitedOn) {
          throw new StepFailure("The page changed while Atomy waited for the value, so nothing was filled.");
        }
        if (!setup.approves(page.url())) {
          throw new StepFailure(`${new URL(page.url()).origin} is not an approved site, so nothing was filled.`);
        }
        if (signal.aborted) throw new SetupCancelled();
        if (removed.aborted) throw new StepFailure("The saved value was removed, so nothing was filled.");
      },
    },
    step,
  );
}

export async function replaySetup(setup: SetupReplay): Promise<SetupOutcome> {
  const { page, baseUrl, signal } = setup;
  for (const [index, planned] of setup.steps.entries()) {
    if (signal.aborted) return { kind: "cancelled" };
    const referenceIds = credentialIdsIn(planned.step.value);
    try {
      if (referenceIds.length > 0) await runCredentialStep(setup, planned, referenceIds);
      else await replayStep({ page, baseUrl, timeoutMs: STEP_TIMEOUT_MS }, planned.step);
    } catch (cause) {
      if (signal.aborted || cause instanceof SetupCancelled) return { kind: "cancelled" };
      return { kind: "stopped", index, reason: await replayProblem(page, planned.step, cause) };
    }
  }
  await settle(page, 2000).catch(() => undefined);
  return signal.aborted ? { kind: "cancelled" } : { kind: "ready" };
}
