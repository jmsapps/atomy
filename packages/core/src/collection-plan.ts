import type { BlockResolver } from "./blocks.js";
import { selectedRows, type DatasetDefinition } from "./datasets.js";
import type { CaseDefinition } from "./definition.js";
import { freezePlan, type RunPlan, type RunRange } from "./run-plan.js";

/** A complete, ordered project collection, independent of the current UI filter. */
export interface CollectionCase {
  readonly uuid: string;
  readonly groupId: string | null;
  readonly groupName: string;
  readonly archived: boolean;
  readonly hasDraft: boolean;
  readonly activeRevisionId: string | null;
}

export type CollectionSelection =
  | { readonly kind: "case"; readonly caseUuid: string }
  | { readonly kind: "checked"; readonly caseUuids: readonly string[] }
  | { readonly kind: "group"; readonly groupId: string | null }
  | { readonly kind: "all" }
  | { readonly kind: "suite"; readonly suiteUuid?: string; readonly suiteRevisionId?: string; readonly entries: readonly { readonly caseUuid: string; readonly revisionId?: string; readonly range?: RunRange }[] };

export interface CollectionSources {
  readonly cases: readonly CollectionCase[];
  readonly readRevision: (revisionId: string) => CaseDefinition | null;
  readonly readDataset: (definition: CaseDefinition) => DatasetDefinition | null;
  readonly resolveBlock: BlockResolver;
  /** Destination and environment settings are captured for each case. */
  readonly destination: (definition: CaseDefinition) => {
    readonly baseUrl: string;
    readonly environmentLabel: string;
    readonly approvedOrigins: readonly string[];
  };
  /** Non-secret browser settings and other launch state not represented by RunPlan. */
  readonly launchSettings: unknown;
}

export interface CollectionMember {
  readonly caseUuid: string;
  readonly groupName: string;
  readonly groupId: string | null;
  readonly hasDraft: boolean;
  readonly datasetRevisionId: string | null;
  readonly plans: readonly RunPlan[];
  readonly planningProblem?: string;
}

export interface CollectionPreview {
  readonly members: readonly CollectionMember[];
  readonly problems: readonly string[];
  readonly caseCount: number;
  readonly rowCount: number;
  /** Opaque comparison data: launch must compare a freshly resolved preview. */
  readonly snapshot: string;
}

/** Resolve membership and every row against one read of the project state. */
export function previewCollection(selection: CollectionSelection, sources: CollectionSources): CollectionPreview {
  const problems: string[] = [];
  const byId = new Map(sources.cases.map((entry) => [entry.uuid, entry]));
  let requested: { caseUuid: string; revisionId?: string; range?: RunRange }[];
  if (selection.kind === "suite") {
    requested = [...selection.entries];
  } else {
    const checked = selection.kind === "checked" ? new Set(selection.caseUuids) : null;
    const identities = selection.kind === "checked" ? selection.caseUuids :
      selection.kind === "case" ? [selection.caseUuid] : [];
    for (const id of new Set(identities)) {
      if (!byId.has(id)) problems.push(`${id} is no longer in this project`);
    }
    requested = sources.cases.filter((entry) => {
      switch (selection.kind) {
        case "case": return entry.uuid === selection.caseUuid;
        case "checked": return checked!.has(entry.uuid);
        case "group": return entry.groupId === selection.groupId;
        case "all": return true;
      }
    }).map((entry) => ({ caseUuid: entry.uuid }));
  }

  const members: CollectionMember[] = [];
  const seen = new Set<string>();
  let caseCount = 0;
  for (const request of requested) {
    const key = selection.kind === "suite" && request.revisionId !== undefined
      ? `${request.caseUuid}|${request.revisionId}|${JSON.stringify(request.range ?? null)}` : request.caseUuid;
    if (seen.has(key)) continue;
    seen.add(key);
    const entry = byId.get(request.caseUuid);
    if (entry === undefined || entry.archived) {
      if (selection.kind === "suite") problems.push(`${request.caseUuid} is missing or archived`);
      continue;
    }
    caseCount += 1;
    const revisionId = request.revisionId ?? entry.activeRevisionId;
    if (revisionId === null) {
      problems.push(`${entry.uuid} has no saved revision`);
      continue;
    }
    const definition = sources.readRevision(revisionId);
    if (definition === null || definition.uuid !== entry.uuid || definition.revisionId !== revisionId) {
      problems.push(`${entry.uuid} revision ${revisionId} is unavailable`);
      continue;
    }
    const dataset = sources.readDataset(definition);
    const rows = selectedRows(definition.dataset, dataset);
    const destination = sources.destination(definition);
    const missingRows = definition.dataset !== undefined &&
      (dataset === null || dataset.uuid !== definition.dataset.uuid ||
       dataset.revisionId !== definition.dataset.revisionId || rows.length === 0 ||
       definition.dataset.rows.some((id) => !rows.some((row) => row.id === id)));
    const makePlan = (row?: typeof rows[number]): RunPlan => freezePlan(definition, {
      ...destination, resolveBlock: sources.resolveBlock,
      ...(request.range === undefined ? {} : { range: request.range }),
      ...(row === undefined ? {} : { row }),
    });
    const member = { caseUuid: entry.uuid, groupName: entry.groupName, groupId: entry.groupId, hasDraft: entry.hasDraft,
      datasetRevisionId: definition.dataset?.revisionId ?? null };
    try {
      if (missingRows) throw new Error("Selected dataset rows are unavailable.");
      members.push({ ...member, plans: rows.length === 0 ? [makePlan()] : rows.map(makePlan) });
    } catch (cause) {
      const planningProblem = cause instanceof Error ? cause.message : "Unable to resolve dependencies.";
      const rowIds = definition.dataset?.rows ?? [null];
      const empty = freezePlan({ ...definition, sections: [] }, destination);
      members.push({ ...member, planningProblem,
        plans: (rowIds.length === 0 ? [null] : rowIds).map((id) => ({ ...empty, datasetRowId: id })) });
    }
  }
  if (requested.length === 0 || (members.length === 0 && problems.length === 0)) {
    problems.push("The selection is empty");
  }
  // Copy before returning: a later edit to an input definition or row must not
  // mutate the preview or a plan already dispatched to a runner.
  const frozen = structuredClone(members);
  return {
    members: frozen,
    problems,
    caseCount,
    rowCount: frozen.reduce((total, member) => total + member.plans.length, 0),
    snapshot: JSON.stringify({ selection, members: frozen, problems, launchSettings: sources.launchSettings }),
  };
}

/** Refuse an empty, unresolved or stale preview; callers must explicitly choose saved drafts. */
export function freezeCollection(
  preview: CollectionPreview,
  current: CollectionPreview,
  options: { readonly runSavedDrafts: boolean },
): readonly CollectionMember[] {
  if (preview.snapshot !== current.snapshot) throw new Error("The selection changed; review it again.");
  if (current.problems.length > 0 || current.caseCount === 0) throw new Error("Resolve the selection problems before running.");
  if (!options.runSavedDrafts && current.members.some((member) => member.hasDraft)) {
    throw new Error("Choose whether to run saved revisions for cases with drafts.");
  }
  return structuredClone(current.members);
}
