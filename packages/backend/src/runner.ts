import {
  INCOMPLETE_REASONS,
  newUuid,
  preflight,
  slugify,
  type PlannedStep,
  type Concurrency,
  type SuiteMember,
  type SuitePlan,
  type RunBlocker,
  type RunPlan,
  type Verdict,
} from "@atomy/core";
import { join } from "node:path";
import type { Browser } from "playwright";
import { BrowserService } from "./browser-service.js";
import { captureViewport } from "./capture.js";
import { captureCheck } from "./check-screenshot.js";
import {
  executeAction,
  executeAssertion,
  settle,
  StepFailure,
  type AssertionOutcome,
  type CredentialPair,
  credentialValues,
  type CredentialValues,
  type ExecutionContext,
} from "./step-execution.js";

const EARLIER_STEP_FAILED = "An earlier step failed, so this one did not run.";

/** RUN-05 outcomes. "incomplete" ran cleanly but cannot earn a pass. */
export type RunOutcome = Verdict;
export type StepStatus = "passed" | "failed" | "skipped" | "unexecuted" | "manual-gap";
export type ErrorCategory = "assertion" | "capture" | "environment" | "validation" | "cancelled";

export interface RunStepRecord {
  readonly occurrence: string;
  readonly stepId: string;
  readonly instruction: string;
  readonly status: StepStatus;
  readonly expected?: string;
  readonly observed?: string;
  readonly reason?: string;
  readonly errorCategory?: ErrorCategory;
  readonly screenshotRequested?: boolean;
  /** REPORT-01: where the captured image was written, for the report to copy. */
  readonly evidencePath?: string;
  readonly durationMs: number;
  readonly blockRevisionIds?: readonly string[];
}

/** REPORT-01: the identity and events a run record carries. */
export interface RunRecord {
  readonly runId: string;
  readonly caseUuid: string;
  readonly tcid: string;
  readonly caseName: string;
  readonly revisionId: string;
  readonly environmentId: string;
  readonly environmentLabel: string;
  readonly baseUrl: string;
  readonly startedAt: string;
  readonly durationMs: number;
  readonly outcome: RunOutcome;
  readonly reason: string | null;
  /** REPORT-01: the row, profile and block pins this run was frozen against. */
  readonly datasetRowId: string | null;
  readonly profile: string | null;
  readonly browser: string | null;
  readonly blockPins: readonly string[];
  /** RUN-03: the group the case sat in when the run was dispatched. */
  readonly groupName?: string | null;
  readonly steps: readonly RunStepRecord[];
}

export interface RunOptions {
  readonly credentials?: CredentialPair;
  /** CRED-01: values resolved from this project's bindings, by portable reference. */
  readonly credentialValues?: CredentialValues;
  readonly headless?: boolean;
  readonly browsers?: BrowserService;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
  readonly valueRemoved?: AbortSignal;
  readonly startedAt?: string;
  /** Where run evidence is written. */
  readonly artifactsRoot?: string;
  onProgress?(step: RunStepRecord, index: number, total: number): void;
  /**
   * MVP-32: called before an operation marked Pause before, and only while a
   * diagnostic range is being replayed interactively. The run waits for it.
   */
  onPause?(step: PlannedStep, index: number): Promise<void>;
}

/**
 * OPS-01: neither session value may appear in an observation, an error or anything
 * else a run record carries. They are replaced with their alias at the point the
 * record is built, not filtered later.
 */
function redactor(values: CredentialValues): (value: string) => string {
  const pairs = [...values]
    .map(([id, secret]) => ({ secret, alias: `{credential: ${id}}` }))
    .filter((entry) => entry.secret !== "")
    // Longest first, so a value that contains another is replaced whole.
    .sort((left, right) => right.secret.length - left.secret.length);
  if (pairs.length === 0) return (value) => value;

  return (value) => pairs.reduce((text, pair) => text.split(pair.secret).join(pair.alias), value);
}

function redactStep(step: RunStepRecord, redact: (value: string) => string): RunStepRecord {
  return {
    ...step,
    instruction: redact(step.instruction),
    ...(step.expected === undefined ? {} : { expected: redact(step.expected) }),
    ...(step.observed === undefined ? {} : { observed: redact(step.observed) }),
    ...(step.reason === undefined ? {} : { reason: redact(step.reason) }),
  };
}

function boundReferences(values: CredentialValues): readonly string[] {
  return [...values.keys()];
}

function provenance(plan: RunPlan): {
  datasetRowId: string | null;
  profile: string | null;
  browser: string | null;
  blockPins: readonly string[];
} {
  return {
    datasetRowId: plan.datasetRowId,
    profile: plan.environmentLabel,
    browser: null,
    blockPins: [
      ...new Set(
        plan.steps
          .map((planned) => planned.occurrence.split("/").slice(2, -1).join("/"))
          .filter((chain) => chain !== ""),
      ),
    ],
  };
}

function withBlockRevisions(
  plan: RunPlan,
  steps: readonly RunStepRecord[],
): readonly RunStepRecord[] {
  const revisions = new Map(
    plan.steps.map((planned) => [planned.occurrence, planned.blockRevisionIds]),
  );
  return steps.map((step) => {
    const blockRevisionIds = revisions.get(step.occurrence);
    return blockRevisionIds === undefined ? step : { ...step, blockRevisionIds };
  });
}

function blockedRecord(
  plan: RunPlan,
  blockers: readonly RunBlocker[],
  startedAt: string,
): RunRecord {
  return {
    ...provenance(plan),
    runId: newUuid(),
    caseUuid: plan.caseUuid,
    tcid: plan.tcid,
    caseName: plan.caseName,
    revisionId: plan.revisionId,
    environmentId: plan.environmentId,
    environmentLabel: plan.environmentLabel,
    baseUrl: plan.baseUrl,
    startedAt,
    durationMs: 0,
    outcome: "blocked",
    reason: blockers.map((blocker) => blocker.detail).join("; "),
    // Nothing ran, so every step is unexecuted with the blocking reason.
    steps: withBlockRevisions(
      plan,
      plan.steps.map((planned) => unexecuted(planned, "the run was blocked before launch")),
    ),
  };
}

function manualRecord(plan: RunPlan, startedAt: string): RunRecord {
  const steps = withBlockRevisions(
    plan,
    plan.steps.map((planned) => ({
      ...unexecuted(planned, "this step is performed by hand"),
      status: "manual-gap" as const,
    })),
  );
  return {
    ...blockedRecord(plan, [], startedAt),
    ...classifyRun(plan, steps),
    steps,
  };
}

function identityOf(planned: PlannedStep): Pick<RunStepRecord, "occurrence" | "stepId" | "instruction" | "screenshotRequested"> {
  return {
    occurrence: planned.occurrence,
    stepId: planned.stepId,
    instruction: planned.instruction,
    ...(planned.step.screenshot === undefined ? {} : { screenshotRequested: true }),
  };
}

function unexecuted(planned: PlannedStep, reason: string): RunStepRecord {
  return {
    ...identityOf(planned),
    status: "unexecuted",
    reason,
    durationMs: 0,
  };
}

/**
 * RUN-05: a full pass needs every required step to succeed and at least one
 * behavioural check to pass. Evidence or actions alone are "incomplete", never a pass.
 */
export function classifyRun(
  plan: RunPlan,
  steps: readonly RunStepRecord[],
): { outcome: RunOutcome; reason: string | null } {
  const failure = steps.find((step) => step.status === "failed");
  if (failure !== undefined) {
    return {
      outcome: "failed",
      reason: failure.reason ?? `${failure.stepId} failed`,
    };
  }

  if (steps.some((step) => step.errorCategory === "cancelled")) {
    return { outcome: "cancelled", reason: "the run was cancelled" };
  }

  // A step that never ran — skipped or unexecuted — cannot be part of a pass.
  const notRun = steps.find((step) => step.status === "unexecuted" || step.status === "skipped");
  if (notRun !== undefined) {
    return {
      outcome: "incomplete",
      reason: `${notRun.stepId} ${notRun.status === "skipped" ? "was skipped" : "did not run"}`,
    };
  }

  const gaps = steps.filter((step) => step.status === "manual-gap");
  if (gaps.length > 0) {
    return {
      outcome: "incomplete",
      reason: `${gaps.length} manual ${gaps.length === 1 ? "step" : "steps"} must be performed by hand`,
    };
  }

  if (plan.diagnostic) {
    // EDIT-04 / RUN-05: a partial range is diagnostic, whatever its steps did.
    return { outcome: "incomplete", reason: INCOMPLETE_REASONS.partialRun };
  }

  if ((plan.disabledChecks ?? 0) > 0) {
    return { outcome: "incomplete", reason: INCOMPLETE_REASONS.disabledCheck };
  }

  const behavioural = plan.steps.filter((planned) => planned.step.kind === "assert");
  const passedChecks = behavioural.filter((planned) =>
    steps.some((step) => step.stepId === planned.stepId && step.status === "passed"),
  );
  if (passedChecks.length === 0) {
    return { outcome: "incomplete", reason: INCOMPLETE_REASONS.noChecks };
  }

  return { outcome: "passed", reason: null };
}

/**
 * RUN-03: a fresh browser context per run, serial execution, no automatic retries of
 * state-changing actions, and a stop at the first required failure.
 */
export interface SuiteRunResult {
  readonly member: SuiteMember;
  readonly record: RunRecord;
}

/**
 * RUN-03: a suite runs serially by default, and every member gets a fresh browser
 * context and its own artifact root, so no run can see another's state or evidence.
 * A member blocked or failed does not stop the suite; cancellation does.
 */
export async function runSuite(
  plan: SuitePlan,
  options: RunOptions & { artifactsRoot?: string; concurrency?: Concurrency } = {},
): Promise<readonly SuiteRunResult[]> {
  const root = options.artifactsRoot ?? join(process.cwd(), "artifacts", "runs");
  const concurrency = options.concurrency;

  const one = async (member: SuiteMember): Promise<SuiteRunResult> => ({
    member,
    record: await runCase(member.plan, {
      ...options,
      // Separate paths per case, then per row inside runCase.
      artifactsRoot: join(root, slugify(plan.suiteId), slugify(member.tcid)),
    }),
  });

  const results: SuiteRunResult[] = [];

  // RUN-03: whatever the suite declared independent runs together, bounded by its
  // own worker count. Everything else keeps its place in the serial order.
  const parallel = concurrency?.parallel ?? [];
  if (parallel.length > 0) {
    const queue = [...parallel];
    const workers = Math.max(1, Math.min(concurrency?.workers ?? 1, queue.length));
    const lanes = Array.from({ length: workers }, async () => {
      for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
        if (options.signal?.aborted === true) return;
        results.push(await one(next));
      }
    });
    await Promise.all(lanes);
  }

  for (const member of concurrency?.serial ?? plan.members) {
    if (options.signal?.aborted === true) break;
    results.push(await one(member));
  }

  return results;
}

export async function runCase(plan: RunPlan, options: RunOptions = {}): Promise<RunRecord> {
  const startedAt = options.startedAt ?? new Date().toISOString();
  // CRED-01: everything this run may fill, resolved once before anything opens.
  const values =
    options.credentialValues ?? credentialValues(options.credentials);
  if (plan.steps.length > 0 && plan.steps.every((planned) => planned.step.kind === "manual")) {
    return manualRecord(plan, startedAt);
  }
  const redact = redactor(values);
  const removal = (): string | null =>
    options.valueRemoved?.aborted === true ? (options.valueRemoved.reason as Error).message : null;
  const removedEarly = removal();
  if (removedEarly !== null) {
    return blockedRecord(plan, [{ kind: "missing-credential", detail: removedEarly }], startedAt);
  }
  const blockers = preflight(plan, { credentials: boundReferences(values) });
  if (blockers.length > 0) return blockedRecord(plan, blockers, startedAt);

  const timeoutMs = options.timeoutMs ?? 10_000;
  const runId = newUuid();
  const root = options.artifactsRoot ?? join(process.cwd(), "artifacts", "runs");
  const row = plan.datasetRowId === null ? [] : [slugify(plan.datasetRowId)];
  const echoes = [...values.values()].filter((value) => value !== "");
  const pictureFor = (index: number, planned: PlannedStep): string =>
    join(root, runId, ...row, `${String(index + 1).padStart(2, "0")}-${slugify(planned.stepId)}.png`);
  const began = Date.now();
  const steps: RunStepRecord[] = [];
  let blocked: string | null = null;

  const browsers =
    options.browsers ??
    new BrowserService({ settings: { replay: options.headless === false ? "headed" : "headless" } });
  let renderingProfile: string | null = null;
  let browser: Browser | null = null;
  let abort: (() => void) | null = null;
  const cancelled = (): boolean => options.signal?.aborted === true;
  const interrupted = (planned: PlannedStep): RunStepRecord => ({
    ...unexecuted(planned, "the run was cancelled"),
    errorCategory: "cancelled",
  });
  try {
    const launched = await browsers.launch("run");
    browser = launched.browser;
    renderingProfile = browsers.profileFor(launched.plan);
    const context = await browser.newContext({ viewport: launched.plan.viewport });
    abort = () => void context.close().catch(() => undefined);
    options.signal?.addEventListener("abort", abort, { once: true });
    options.valueRemoved?.addEventListener("abort", abort, { once: true });
    const page = await context.newPage();
    const execution: ExecutionContext = {
      page,
      baseUrl: plan.baseUrl,
      ...(values.size === 0 ? {} : { credentials: values }),
      credentialSites: plan.credentialSites,
      timeoutMs,
    };

    let stopped: string | null = null;

    // NAV-01: a run that lands outside the origins it was frozen against stops at
    // once and names where it went. Credentials and capture never follow it there.
    const unexpectedOrigin = (): string | null => {
      if (plan.approvedOrigins.length === 0) return null;
      let origin: string;
      try {
        origin = new URL(page.url()).origin;
      } catch {
        return null;
      }
      return plan.approvedOrigins.includes(origin) ? null : origin;
    };

    for (const [index, planned] of plan.steps.entries()) {
      if (stopped !== null) {
        steps.push(unexecuted(planned, stopped));
        options.onProgress?.(steps.at(-1)!, index, plan.steps.length);
        continue;
      }

      // MVP-32: a breakpoint belongs to diagnostic replay alone. A full run and a
      // suite pass straight through it.
      if (
        planned.step.pauseBefore === true &&
        plan.diagnostic &&
        options.onPause !== undefined &&
        removal() === null &&
        !cancelled()
      ) {
        await options.onPause(planned, index);
      }

      const removedReason = removal();
      if (removedReason !== null) {
        blocked = stopped = removedReason;
        steps.push(unexecuted(planned, removedReason));
        options.onProgress?.(steps.at(-1)!, index, plan.steps.length);
        continue;
      }

      if (cancelled()) {
        steps.push(interrupted(planned));
        stopped = "the run was cancelled";
        options.onProgress?.(steps.at(-1)!, index, plan.steps.length);
        continue;
      }

      const stepBegan = Date.now();

      if (planned.step.kind === "manual") {
        steps.push({
          ...identityOf(planned),
          status: "manual-gap",
          reason: "this step is performed by hand",
          durationMs: 0,
        });
        options.onProgress?.(steps.at(-1)!, index, plan.steps.length);
        continue;
      }

      const picture = planned.step.screenshot === undefined ? null : { path: pictureFor(index, planned), echoes };
      let checked: AssertionOutcome | null = null;
      let captured = false;

      try {
        if (planned.step.kind === "assert") {
          checked = await executeAssertion(execution, planned.step);
          if (picture !== null && unexpectedOrigin() === null) {
            await captureCheck(page, planned.step, picture);
            captured = true;
          }
        } else {
          await executeAction(execution, planned.step);
        }
        steps.push({
          ...identityOf(planned),
          status: "passed",
          ...(checked === null ? {} : { expected: checked.expected, observed: checked.observed }),
          ...(captured && picture !== null ? { evidencePath: picture.path } : {}),
          durationMs: Date.now() - stepBegan,
        });
      } catch (cause) {
        const removedDuring = removal();
        if (removedDuring !== null) {
          blocked = stopped = removedDuring;
          steps.push(unexecuted(planned, removedDuring));
          continue;
        }
        if (cancelled()) {
          steps.push(interrupted(planned));
          stopped = "the run was cancelled";
          continue;
        }
        const failure = cause instanceof StepFailure ? cause : null;
        const message =
          cause instanceof Error ? (cause.message.split("\n")[0] ?? "") : String(cause);
        if (checked === null && picture !== null && unexpectedOrigin() === null) {
          captured = await captureViewport(page, picture).then(() => true, () => false);
        }
        steps.push({
          ...identityOf(planned),
          status: "failed",
          ...(checked !== null
            ? {
                expected: checked.expected,
                observed: checked.observed,
                reason: `The check passed, but the screenshot could not be taken: ${message}`,
                errorCategory: "capture" as const,
              }
            : {
                ...(failure?.expected === undefined ? {} : { expected: failure.expected }),
                ...(failure?.observed === undefined ? {} : { observed: failure.observed }),
                reason: message,
                errorCategory: planned.step.kind === "assert" ? ("assertion" as const) : ("environment" as const),
              }),
          ...(captured && picture !== null ? { evidencePath: picture.path } : {}),
          durationMs: Date.now() - stepBegan,
        });
        stopped = EARLIER_STEP_FAILED;
      }

      options.onProgress?.(steps.at(-1)!, index, plan.steps.length);

      if (stopped === null) {
        const strayed = unexpectedOrigin();
        if (strayed !== null) {
          blocked = `the run reached ${strayed}, which is not an approved origin for this case`;
          stopped = blocked;
        }
      }
    }

    if (!cancelled()) await settle(page, Math.min(timeoutMs, 2000));
    await context.close();
  } catch {
    if (!cancelled()) blocked = removal() ?? "the browser could not be started or stopped responding";
    const reason = blocked ?? "the run was cancelled";
    for (const planned of plan.steps.slice(steps.length)) {
      steps.push(cancelled() ? interrupted(planned) : unexecuted(planned, reason));
    }
  } finally {
    if (abort !== null) {
      options.signal?.removeEventListener("abort", abort);
      options.valueRemoved?.removeEventListener("abort", abort);
    }
    await browser?.close().catch(() => undefined);
  }

  const sanitized = steps.map((step) => redactStep(step, redact));
  const classified = classifyRun(plan, sanitized);
  const { outcome, reason } =
    blocked === null || classified.outcome === "failed" || classified.outcome === "cancelled"
      ? classified
      : { outcome: "blocked" as const, reason: blocked };
  return {
    ...provenance(plan),
    runId,
    caseUuid: plan.caseUuid,
    tcid: plan.tcid,
    caseName: plan.caseName,
    revisionId: plan.revisionId,
    environmentId: plan.environmentId,
    environmentLabel: plan.environmentLabel,
    baseUrl: plan.baseUrl,
    startedAt,
    durationMs: Date.now() - began,
    outcome,
    browser: renderingProfile,
    reason: reason === null ? null : redact(reason),
    steps: withBlockRevisions(plan, sanitized),
  };
}
