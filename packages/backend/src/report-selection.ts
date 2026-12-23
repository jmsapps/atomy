import type { BlockDefinition, BlockResolver, CaseDefinition, DatasetDefinition, HistoryRecord } from "@atomy/core";
import { dependenciesFor, UNGROUPED } from "./definition-workbook.js";
import type { StoredRun, WorkspaceStore } from "./workspace-store.js";

/** RUN-03: one case as it was when it ran, with every row it ran as. */
export interface ReportCase {
  readonly definition: CaseDefinition;
  readonly groupName: string;
  readonly revisionNumber: number | null;
  readonly runs: readonly StoredRun[];
  readonly resolveBlock: BlockResolver;
  readonly dataset: DatasetDefinition | null;
  readonly history: readonly HistoryRecord[];
}

function blocksRun(store: WorkspaceStore, runs: readonly StoredRun[]): BlockResolver {
  const ran = new Map<string, BlockDefinition>();
  for (const revisionId of runs.flatMap((run) => run.steps.flatMap((step) => step.blockRevisionIds ?? []))) {
    const block = store.readBlockRevision(revisionId);
    if (block !== null) ran.set(block.uuid, block);
  }
  return (binding) => ran.get(binding.uuid) ?? store.readBlockRevision(binding.revisionId);
}

function reportCase(
  store: WorkspaceStore,
  workspaceId: string,
  caseUuid: string,
  runs: readonly StoredRun[],
): ReportCase {
  const member = store.collectionCases(workspaceId).find((entry) => entry.uuid === caseUuid);
  const revisionId = runs[0]?.revisionId ?? member?.activeRevisionId ?? null;
  const definition = revisionId === null ? null : store.readRevision(revisionId);
  if (member === undefined || definition === null) {
    throw new Error("A selected case or its saved revision is no longer in this project.");
  }
  const resolveBlock = runs.length === 0 ? store.blockResolver() : blocksRun(store, runs);
  const dataset = store.datasetFor(definition);
  const { dependencies } = dependenciesFor(definition, resolveBlock, dataset);
  return {
    definition,
    groupName: runs[0] === undefined ? member.groupName : (runs[0].groupName ?? UNGROUPED),
    revisionNumber: store.history(caseUuid).find((entry) => entry.revisionId === definition.revisionId)?.number ?? null,
    runs,
    resolveBlock,
    dataset,
    history: store.exportHistory([definition.revisionId, ...dependencies.map((entry) => entry.revisionId)]),
  };
}

/** A saved batch exactly as it was dispatched, including rows that never ran. */
export function selectBatch(store: WorkspaceStore, workspaceId: string, batchId: string): readonly ReportCase[] {
  const batch = store.listBatches(workspaceId, Number.MAX_SAFE_INTEGER).find((entry) => entry.batchId === batchId);
  if (batch === undefined) throw new Error("That batch is not in this project.");
  if (batch.status === "running") throw new Error("Wait for the batch to finish before exporting it.");
  const runs = new Map<string, StoredRun[]>();
  for (const row of batch.rows) {
    const run = row.run ?? { ...row.planned, stale: false };
    runs.set(run.caseUuid, [...(runs.get(run.caseUuid) ?? []), { ...run, groupName: row.groupName }]);
  }
  return [...runs].map(([caseUuid, rows]) => reportCase(store, workspaceId, caseUuid, rows));
}

export function selectRun(store: WorkspaceStore, workspaceId: string, runId: string): readonly ReportCase[] {
  const run = store.readRun(runId);
  if (run === null) throw new Error("That run is no longer here.");
  return [reportCase(store, workspaceId, run.caseUuid, [run])];
}

/** Chosen cases in project order, each with its latest run and that run's sibling rows. */
export function selectLatest(
  store: WorkspaceStore,
  workspaceId: string,
  caseUuids: readonly string[],
): readonly ReportCase[] {
  const wanted = new Set(caseUuids);
  const batches = store.listBatches(workspaceId, Number.MAX_SAFE_INTEGER);
  return store
    .collectionCases(workspaceId)
    .filter((member) => wanted.has(member.uuid))
    .map((member) => {
      const latest = store.latestRun(member.uuid);
      if (latest === null) return reportCase(store, workspaceId, member.uuid, []);
      const siblings = batches
        .find((batch) => batch.rows.some((row) => row.run?.runId === latest.runId))
        ?.rows.flatMap((row) => (row.run?.caseUuid === member.uuid ? [row.run.runId] : [])) ?? [latest.runId];
      return reportCase(store, workspaceId, member.uuid, siblings.map((runId) => store.readRun(runId)!));
    });
}
