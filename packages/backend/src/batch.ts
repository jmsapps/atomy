import { newUuid, rollUpVerdicts, type RunPlan, type Verdict } from "@atomy/core";
import { join } from "node:path";
import type { RunRecord, RunStepRecord } from "./runner.js";
import type { WorkspaceStore } from "./workspace-store.js";

const liveBatches = new Set<string>();

export interface BatchMember {
  readonly plan: RunPlan;
  readonly groupName: string;
  readonly blockedReason?: string;
}

export interface BatchProgress {
  readonly batchId: string;
  readonly startedAt: string;
  readonly completed: number;
  readonly total: number;
  readonly completedCases: number;
  readonly totalCases: number;
  readonly outcomes: readonly string[];
  readonly active: {
    readonly plan: RunPlan;
    readonly stepIndex: number;
    readonly instruction: string | null;
  } | null;
}

export interface BatchOptions {
  readonly store: WorkspaceStore;
  readonly workspaceId: string;
  readonly environmentId: string;
  readonly members: readonly BatchMember[];
  readonly frozen: string;
  readonly signal?: AbortSignal;
  readonly artifactsRoot?: string;
  run(
    plan: RunPlan,
    artifactsRoot: string,
    onStep: (step: RunStepRecord, index: number) => void,
  ): Promise<RunRecord>;
  onProgress?(progress: BatchProgress): void;
}

export interface BatchResult {
  readonly batchId: string;
  readonly outcome: Verdict;
  readonly records: readonly RunRecord[];
}

export function isBatchAlive(batchId: string, ownerPid: number): boolean {
  if (ownerPid === process.pid) return liveBatches.has(batchId);
  try {
    process.kill(ownerPid, 0);
    return true;
  } catch (cause) {
    return (cause as NodeJS.ErrnoException).code === "EPERM";
  }
}

export function unstartedRecord(plan: RunPlan, reason: string, outcome: Verdict): RunRecord {
  return {
    runId: newUuid(),
    caseUuid: plan.caseUuid,
    tcid: plan.tcid,
    caseName: plan.caseName,
    revisionId: plan.revisionId,
    environmentId: plan.environmentId,
    environmentLabel: plan.environmentLabel,
    baseUrl: plan.baseUrl,
    startedAt: new Date().toISOString(),
    durationMs: 0,
    outcome,
    reason,
    datasetRowId: plan.datasetRowId,
    profile: plan.environmentLabel,
    browser: null,
    blockPins: [],
    steps: plan.steps.map((planned) => ({
      occurrence: planned.occurrence,
      stepId: planned.stepId,
      instruction: planned.instruction,
      status: "unexecuted" as const,
      reason,
      durationMs: 0,
      ...(planned.blockRevisionIds === undefined ? {} : { blockRevisionIds: planned.blockRevisionIds }),
    })),
  };
}

export async function runBatch(options: BatchOptions): Promise<BatchResult> {
  const { store, members, signal } = options;
  const batchId = newUuid();
  const startedAt = new Date().toISOString();
  const planned = members.map((member) =>
    unstartedRecord(member.plan, "This row has not started.", "not-executed"),
  );
  const records: RunRecord[] = [];
  let cancelled = false;

  const progress = (active: BatchProgress["active"]): void => {
    const unfinished = new Set(members.slice(records.length).map((member) => member.plan.caseUuid));
    const totalCases = new Set(members.map((member) => member.plan.caseUuid)).size;
    options.onProgress?.({
      batchId,
      startedAt,
      completed: records.length,
      total: members.length,
      completedCases: totalCases - unfinished.size,
      totalCases,
      outcomes: records.map((record) => record.outcome),
      active,
    });
  };

  liveBatches.add(batchId);
  try {
    store.createBatch({
      batchId,
      workspaceId: options.workspaceId,
      environmentId: options.environmentId,
      startedAt,
      ownerPid: process.pid,
      frozen: options.frozen,
      rows: members.map((member, position) => ({
        groupName: member.groupName,
        planned: planned[position]!,
      })),
    });

    for (const [position, { plan, blockedReason }] of members.entries()) {
      let record: RunRecord;
      if (signal?.aborted === true) {
        cancelled = true;
        record = unstartedRecord(plan, "The batch was cancelled before this row started.", "not-executed");
      } else if (blockedReason !== undefined) {
        record = unstartedRecord(plan, blockedReason, "blocked");
      } else {
        store.activateBatchRow(batchId, position);
        progress({ plan, stepIndex: 0, instruction: plan.steps[0]?.instruction ?? null });
        record = await options
          .run(
            plan,
            join(options.artifactsRoot ?? join(process.cwd(), "artifacts", "runs"), batchId, String(position + 1)),
            (_step, finished) => {
              const stepIndex = Math.min(finished + 1, plan.steps.length - 1);
              progress({ plan, stepIndex, instruction: plan.steps[stepIndex]?.instruction ?? null });
            },
          )
          .catch(() =>
            signal?.aborted === true
              ? unstartedRecord(plan, "The run was cancelled.", "cancelled")
              : unstartedRecord(plan, "The browser could not complete this row.", "blocked"),
          );
      }
      record = { ...record, runId: planned[position]!.runId, groupName: members[position]!.groupName };
      store.completeBatchRow(batchId, position, record);
      records.push(record);
      if (record.outcome === "cancelled") cancelled = true;
      progress(null);
    }

    store.finishBatch(batchId, cancelled ? "cancelled" : "finished", new Date().toISOString());
  } finally {
    liveBatches.delete(batchId);
  }

  return {
    batchId,
    records,
    outcome: rollUpVerdicts(records.map((record) => record.outcome), { cancelledDispatch: cancelled }),
  };
}
