import type { BlockResolver } from "./blocks.js";
import { selectedRows, type DatasetDefinition } from "./datasets.js";
import type { CaseDefinition, ValidationError } from "./definition.js";
import { SCHEMA_VERSION, SUPPORTED_SCHEMA_VERSIONS } from "./definition.js";
import { freezePlan, type RunPlan, type RunRange } from "./run-plan.js";

/** RUN-01: one entry pins the exact case revision the suite runs. */
export interface SuiteEntry {
  readonly caseUuid: string;
  readonly revisionId: string;
  /** True follows the active case revision; absent preserves a legacy pin. */
  readonly follow?: boolean;
  readonly id?: string;
  /** EDIT-04: an entry may run a section or stop at a step, diagnostically. */
  readonly range?: RunRange;
  /**
   * RUN-03: the author's declaration that this case changes nothing another case
   * depends on. Without it the entry always runs serially.
   */
  readonly independent?: boolean;
}

export interface SuiteDefinition {
  readonly schemaVersion: number;
  readonly kind: "suite";
  readonly uuid: string;
  readonly id: string;
  readonly name: string;
  readonly revisionId: string;
  readonly description?: string;
  /** RUN-03: parallel execution is opt-in, and only for independent entries. */
  readonly parallel?: { readonly workers: number };
  readonly entries: readonly SuiteEntry[];
}

export function validateSuite(suite: SuiteDefinition): readonly ValidationError[] {
  const errors: ValidationError[] = [];
  const entity = `suite ${suite.id}`;

  if (!SUPPORTED_SCHEMA_VERSIONS.includes(suite.schemaVersion)) {
    errors.push({
      entity,
      path: "schemaVersion",
      field: "schemaVersion",
      reason: `unsupported schema version ${String(suite.schemaVersion)}`,
    });
  }
  if (suite.entries.length === 0) {
    errors.push({ entity, path: "entries", field: "entries", reason: "a suite needs at least one case" });
  }

  const seen = new Set<string>();
  const following = new Set<string>();
  const cases = new Set<string>();
  for (const [index, entry] of suite.entries.entries()) {
    const path = `entries[${index}]`;
    if (entry.revisionId.trim() === "") {
      errors.push({ entity, path, field: "revisionId", reason: "a suite entry must pin a revision" });
    }
    if (entry.follow === true && suite.schemaVersion < 2) {
      errors.push({ entity, path, field: "follow", reason: "following a case requires schema version 2" });
    }
    // The same case may appear twice only under different revisions or ranges.
    const key = `${entry.revisionId}|${entry.range?.sectionId ?? ""}|${entry.range?.throughStepId ?? ""}`;
    if (seen.has(key)) {
      errors.push({ entity, path, field: "caseUuid", reason: `duplicate entry ${entry.id ?? entry.caseUuid}` });
    }
    seen.add(key);
    if ((entry.follow === true && cases.has(entry.caseUuid)) || following.has(entry.caseUuid)) {
      errors.push({ entity, path, field: "caseUuid", reason: `duplicate following entry ${entry.id ?? entry.caseUuid}` });
    }
    cases.add(entry.caseUuid);
    if (entry.follow === true) following.add(entry.caseUuid);
  }

  return errors;
}

export interface SuiteMember {
  readonly entryIndex: number;
  readonly caseUuid: string;
  readonly tcid: string;
  readonly plan: RunPlan;
}

export interface SuiteProblem {
  readonly entryIndex: number;
  readonly reason: string;
}

export interface SuitePlan {
  readonly suiteUuid: string;
  readonly suiteId: string;
  readonly members: readonly SuiteMember[];
  readonly problems: readonly SuiteProblem[];
}

export interface Concurrency {
  /** Members that may run at the same time as one another. */
  readonly parallel: readonly SuiteMember[];
  /** Members that must run one after another, in suite order. */
  readonly serial: readonly SuiteMember[];
  readonly workers: number;
  /** Why a member the suite wanted to parallelise was held back. */
  readonly refusals: readonly SuiteProblem[];
}

/**
 * RUN-03: serial is the default. A member joins the parallel lane only when the
 * suite opts in, its entry declares itself independent, and no other member shares
 * the dataset row it runs on — two runs over one row would invalidate each other.
 */
export function concurrencyOf(plan: SuitePlan, suite: SuiteDefinition): Concurrency {
  const workers = suite.parallel?.workers ?? 1;
  if (workers <= 1) {
    return { parallel: [], serial: plan.members, workers: 1, refusals: [] };
  }

  const uses = new Map<string, number>();
  for (const member of plan.members) {
    const row = rowKey(member);
    if (row === null) continue;
    uses.set(row, (uses.get(row) ?? 0) + 1);
  }

  const parallel: SuiteMember[] = [];
  const serial: SuiteMember[] = [];
  const refusals: SuiteProblem[] = [];

  for (const member of plan.members) {
    const entry = suite.entries[member.entryIndex];
    if (entry?.independent !== true) {
      serial.push(member);
      continue;
    }
    const row = rowKey(member);
    if (row !== null && (uses.get(row) ?? 0) > 1) {
      serial.push(member);
      refusals.push({
        entryIndex: member.entryIndex,
        reason: `${member.tcid} shares dataset row ${member.plan.datasetRowId} with another case, so it runs on its own`,
      });
      continue;
    }
    parallel.push(member);
  }

  return { parallel, serial, workers, refusals };
}

function rowKey(member: SuiteMember): string | null {
  const row = member.plan.datasetRowId;
  return row === null ? null : row;
}

export interface SuiteSources {
  readonly readRevision: (revisionId: string) => CaseDefinition | null;
  readonly readActive?: (caseUuid: string) => CaseDefinition | null;
  readonly resolveBlock: BlockResolver;
  readonly readDataset: (definition: CaseDefinition) => DatasetDefinition | null;
}

/**
 * RUN-02: discovery. One registered run per selected case and dataset row, taken
 * from one deterministic snapshot of the pinned revisions, so every worker sees the
 * same thing and a later edit cannot reach an active run.
 */
export function planSuite(
  suite: SuiteDefinition,
  sources: SuiteSources,
  options: { baseUrl: string; environmentLabel?: string },
): SuitePlan {
  const members: SuiteMember[] = [];
  const problems: SuiteProblem[] = [];

  for (const [entryIndex, entry] of suite.entries.entries()) {
    const definition = entry.follow === true
      ? (sources.readActive?.(entry.caseUuid) ?? null)
      : sources.readRevision(entry.revisionId);
    if (definition === null || definition.uuid !== entry.caseUuid) {
      problems.push({
        entryIndex,
        reason: entry.follow === true
          ? `${entry.id ?? entry.caseUuid} has no available active revision`
          : `${entry.id ?? entry.caseUuid} revision ${entry.revisionId} is not available`,
      });
      continue;
    }

    const dataset = sources.readDataset(definition);
    const rows = selectedRows(definition.dataset, dataset);
    if (definition.dataset !== undefined && (dataset === null ||
        dataset.uuid !== definition.dataset.uuid || dataset.revisionId !== definition.dataset.revisionId ||
        rows.length === 0 || definition.dataset.rows.some((id) => !rows.some((row) => row.id === id)))) {
      problems.push({
        entryIndex,
        reason: `${definition.id} selected rows that are not in the table revision it pinned`,
      });
      continue;
    }

    const common = {
      baseUrl: options.baseUrl,
      ...(options.environmentLabel === undefined ? {} : { environmentLabel: options.environmentLabel }),
      ...(entry.range === undefined ? {} : { range: entry.range }),
      resolveBlock: sources.resolveBlock,
    };

    try {
      if (rows.length === 0) {
        members.push({
          entryIndex,
          caseUuid: definition.uuid,
          tcid: definition.id,
          plan: freezePlan(definition, common),
        });
        continue;
      }
      for (const row of rows) {
        members.push({
          entryIndex,
          caseUuid: definition.uuid,
          tcid: definition.id,
          plan: freezePlan(definition, { ...common, row }),
        });
      }
    } catch (cause) {
      problems.push({
        entryIndex,
        reason: cause instanceof Error ? cause.message : String(cause),
      });
    }
  }

  return { suiteUuid: suite.uuid, suiteId: suite.id, members, problems };
}
