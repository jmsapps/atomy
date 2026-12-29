import {
  explainOutcome,
  followsLatest,
  operationNumbers,
  type BlockDefinition,
  type BlockResolver,
  type CaseDefinition,
  type DatasetDefinition,
  type Step,
} from "@atomy/core";
import { UNGROUPED } from "./definition-workbook.js";
import { stepNumber } from "./report-text.js";
import type { StoredBatch, StoredRun, WorkspaceStore } from "./workspace-store.js";

export interface RunSource {
  readonly definition: CaseDefinition;
  readonly groupName: string;
  readonly revisionNumber: number | null;
  readonly runs: readonly StoredRun[];
  readonly resolveBlock: BlockResolver;
  readonly dataset: DatasetDefinition | null;
  readonly removedResults?: number;
}

export interface BatchSource {
  readonly projectName: string;
  readonly startedAt: string;
  readonly groups: readonly { readonly name: string; readonly cases: readonly RunSource[] }[];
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

export function explainRun(store: WorkspaceStore, run: StoredRun): string | null {
  const definition = run.outcome === "failed" ? store.readRevision(run.revisionId) : null;
  if (definition === null) return explainOutcome(run);
  const numbers = operationNumbers(definition, frozenBlocks(store, definition, [run]));
  return explainOutcome({
    ...run,
    steps: run.steps.map((step) => {
      const number = step.status === "failed" ? stepNumber(step.occurrence, numbers) : undefined;
      return number === undefined ? step : { ...step, number };
    }),
  });
}

export function selectRun(store: WorkspaceStore, workspaceId: string, runId: string): RunSource {
  const runs = store.runRows(runId);
  const [first] = runs;
  if (first === undefined || !store.collectionCases(workspaceId).some((member) => member.uuid === first.caseUuid)) {
    throw new Error("That run is no longer in this project.");
  }
  const definition = store.readRevision(first.revisionId);
  if (definition === null) throw new Error("The version of the case this run used is no longer here.");
  return {
    definition,
    groupName: first.groupName ?? UNGROUPED,
    revisionNumber: store.revisionRow(first.caseUuid, first.revisionId)?.number ?? null,
    runs,
    resolveBlock: frozenBlocks(store, definition, runs),
    dataset: store.datasetFor(definition),
  };
}

interface BatchCase {
  readonly caseUuid: string;
  readonly revisionId: string;
  readonly tcid: string;
  readonly groupName: string;
  readonly rowIds: Set<string | null>;
  readonly runs: StoredRun[];
}

function casesInOrder(batch: StoredBatch): readonly BatchCase[] {
  const cases: BatchCase[] = [];
  for (const { planned, groupName, run } of batch.rows) {
    const rowId = planned.datasetRowId ?? null;
    let entry = cases.find(
      (candidate) =>
        candidate.caseUuid === planned.caseUuid &&
        candidate.revisionId === planned.revisionId &&
        !candidate.rowIds.has(rowId),
    );
    if (entry === undefined) {
      const { caseUuid, revisionId, tcid } = planned;
      entry = { caseUuid, revisionId, tcid, groupName, rowIds: new Set(), runs: [] };
      cases.push(entry);
    }
    entry.rowIds.add(rowId);
    if (run !== null) entry.runs.push(run);
  }
  return cases;
}

export function selectBatch(store: WorkspaceStore, workspaceId: string, batchId: string): BatchSource {
  const batch = store.readBatch(workspaceId, batchId);
  const project = store.listWorkspaces().find((entry) => entry.id === workspaceId);
  if (batch === null || project === undefined) throw new Error("That run is no longer in this project.");
  if (batch.status === "running") throw new Error("This run is still going. Export it once it has finished.");

  const cases = casesInOrder(batch);
  if (new Set(cases.map((entry) => entry.caseUuid)).size < 2) {
    throw new Error("This run has one case. Open its result and choose Export this run.");
  }
  const sources = cases.map((entry): RunSource => {
    const definition = store.readRevision(entry.revisionId);
    if (definition === null) throw new Error(`The version of ${entry.tcid} this run used is no longer here.`);
    return {
      definition,
      groupName: entry.groupName,
      revisionNumber: store.revisionRow(entry.caseUuid, entry.revisionId)?.number ?? null,
      runs: entry.runs,
      resolveBlock: frozenBlocks(store, definition, entry.runs),
      dataset: store.datasetFor(definition),
      removedResults: entry.rowIds.size - entry.runs.length,
    };
  });

  const present = [...new Set(sources.map((source) => source.groupName))];
  const rank = (name: string): number => {
    if (name === UNGROUPED) return Number.POSITIVE_INFINITY;
    const position = batch.groupOrder.indexOf(name);
    return position === -1 ? batch.groupOrder.length : position;
  };
  const ordered = present.sort((left, right) => (rank(left) === rank(right) ? 0 : rank(left) - rank(right)));
  return {
    projectName: project.name,
    startedAt: batch.startedAt,
    groups: ordered.map((name) => ({ name, cases: sources.filter((source) => source.groupName === name) })),
  };
}
