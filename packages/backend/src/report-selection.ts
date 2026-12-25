import {
  followsLatest,
  type BlockDefinition,
  type BlockResolver,
  type CaseDefinition,
  type DatasetDefinition,
  type HistoryRecord,
  type Step,
} from "@atomy/core";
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

function frozenBlocks(store: WorkspaceStore, definition: CaseDefinition, runs: readonly StoredRun[]): BlockResolver {
  const recorded = runs.flatMap((run) => run.steps);
  const followed = new Map<string, BlockDefinition>();

  const collect = (steps: readonly Step[], parent: string, depth: number): void => {
    for (const step of steps) {
      if (step.kind !== "block" || step.blockRef === undefined) continue;
      const occurrence = `${parent}/${step.occurrenceId ?? step.id}`;
      const revisionId = recorded.find((entry) => entry.occurrence.startsWith(`${occurrence}/`))?.blockRevisionIds?.[depth];
      const block = revisionId === undefined ? null : store.readBlockRevision(revisionId);
      if (block === null) continue;
      if (followsLatest(step.blockRef)) followed.set(block.uuid, block);
      collect(block.steps, occurrence, depth + 1);
    }
  };
  for (const section of definition.sections) collect(section.steps, `${definition.uuid}/${section.id}`, 0);

  return (binding) =>
    (followsLatest(binding) ? followed.get(binding.uuid) : undefined) ?? store.readBlockRevision(binding.revisionId);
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
  const resolveBlock = runs.length === 0 ? store.blockResolver() : frozenBlocks(store, definition, runs);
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
  const runsByRevision = new Map<string, StoredRun[]>();
  for (const row of batch.rows) {
    const run = row.run ?? { ...row.planned, stale: false };
    runsByRevision.set(run.revisionId, [...(runsByRevision.get(run.revisionId) ?? []), { ...run, groupName: row.groupName }]);
  }
  return [...runsByRevision.values()].map((runs) => reportCase(store, workspaceId, runs[0]!.caseUuid, runs));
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
        ?.rows.flatMap((row) => (row.run?.revisionId === latest.revisionId ? [row.run.runId] : [])) ?? [latest.runId];
      return reportCase(store, workspaceId, member.uuid, siblings.map((runId) => store.readRun(runId)!));
    });
}
