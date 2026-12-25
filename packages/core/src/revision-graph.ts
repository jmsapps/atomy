import { followsLatest } from "./blocks.js";
import type { BlockBinding, BlockDefinition } from "./blocks.js";
import type { Step } from "./case-draft.js";
import type { DatasetDefinition } from "./datasets.js";
import type { CaseDefinition } from "./definition.js";

export type VersionedDefinition = CaseDefinition | BlockDefinition | DatasetDefinition;

export interface HistoryRecord {
  readonly entityId: string;
  readonly revisionId: string;
  readonly parentRevisionIds: readonly string[] | null;
}

export type HistoryLookup = (revisionId: string) => HistoryRecord | null;

export type ContentLookup = (revisionId: string) => VersionedDefinition | null;

export interface RevisionBundle {
  readonly snapshots: readonly VersionedDefinition[];
  readonly history?: readonly unknown[];
}

export interface LocalRevisions {
  readonly lineage: HistoryLookup;
  readonly content: ContentLookup;
}

export interface GraphValidation {
  readonly problems: readonly string[];
  readonly records: readonly HistoryRecord[];
}

export function stepsIn(definition: VersionedDefinition): readonly Step[] {
  if (definition.kind === "case") return definition.sections.flatMap((section) => section.steps);
  return definition.kind === "block" ? definition.steps : [];
}

export function blockReferences(definition: VersionedDefinition): readonly BlockBinding[] {
  return stepsIn(definition).flatMap((step) =>
    step.kind === "block" && step.blockRef !== undefined ? [step.blockRef] : [],
  );
}

function isRecord(value: unknown): value is HistoryRecord {
  if (typeof value !== "object" || value === null) return false;
  const { entityId, revisionId, parentRevisionIds } = value as Record<string, unknown>;
  const identity = (entry: unknown): boolean => typeof entry === "string" && entry !== "";
  return (
    identity(entityId) &&
    identity(revisionId) &&
    (parentRevisionIds === null || (Array.isArray(parentRevisionIds) && parentRevisionIds.every(identity)))
  );
}

function sameParents(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((parent, index) => parent === right[index]);
}

function declaredRecords(history: readonly unknown[], problems: string[]): Map<string, HistoryRecord> {
  const declared = new Map<string, HistoryRecord>();
  for (const entry of history) {
    if (!isRecord(entry)) {
      problems.push("a history record is malformed");
      continue;
    }
    const earlier = declared.get(entry.revisionId);
    const contradicts =
      earlier !== undefined &&
      (earlier.entityId !== entry.entityId ||
        JSON.stringify(earlier.parentRevisionIds) !== JSON.stringify(entry.parentRevisionIds));
    if (contradicts) problems.push(`revision ${entry.revisionId} has contradictory history records`);
    else declared.set(entry.revisionId, entry);
  }
  return declared;
}

function checkRecord(
  record: HistoryRecord,
  declared: ReadonlyMap<string, HistoryRecord>,
  local: LocalRevisions,
  problems: string[],
): void {
  const { revisionId, entityId, parentRevisionIds } = record;
  const known = local.lineage(revisionId);
  if (known !== null && known.entityId !== entityId) {
    problems.push(`revision ${revisionId} already belongs to another item here`);
  }
  if (parentRevisionIds === null) return;
  if (known?.parentRevisionIds != null && !sameParents(known.parentRevisionIds, parentRevisionIds)) {
    problems.push(`revision ${revisionId} declares different parents from those known here`);
  }
  if (new Set(parentRevisionIds).size !== parentRevisionIds.length) {
    problems.push(`revision ${revisionId} names the same parent twice`);
  }
  for (const parent of parentRevisionIds) {
    const owner = declared.get(parent) ?? local.lineage(parent);
    if (parent === revisionId) problems.push(`revision ${revisionId} names itself as a parent`);
    else if (!declared.has(parent)) problems.push(`revision ${revisionId} names undeclared parent ${parent}`);
    else if (owner !== null && owner.entityId !== entityId) {
      problems.push(`revision ${revisionId} names a parent that belongs to another item`);
    }
  }
}

function reachableRecords(
  roots: readonly string[],
  declared: ReadonlyMap<string, HistoryRecord>,
): readonly HistoryRecord[] {
  const reached = new Map<string, HistoryRecord>();
  const pending = [...roots];
  while (pending.length > 0) {
    const revisionId = pending.pop()!;
    const record = declared.get(revisionId);
    if (record === undefined || reached.has(revisionId)) continue;
    reached.set(revisionId, record);
    pending.push(...(record.parentRevisionIds ?? []));
  }
  return [...reached.values()];
}

function cyclicRevision(starts: readonly string[], parentsOf: (revisionId: string) => readonly string[]): string | null {
  const finished = new Set<string>();
  const visiting = new Set<string>();
  const pending = starts.map((revisionId) => ({ revisionId, leaving: false }));
  while (pending.length > 0) {
    const { revisionId, leaving } = pending.pop()!;
    if (leaving) {
      visiting.delete(revisionId);
      finished.add(revisionId);
      continue;
    }
    if (finished.has(revisionId)) continue;
    if (visiting.has(revisionId)) return revisionId;
    visiting.add(revisionId);
    pending.push({ revisionId, leaving: true });
    for (const parent of parentsOf(revisionId)) pending.push({ revisionId: parent, leaving: false });
  }
  return null;
}

function checkSnapshots(
  snapshots: readonly VersionedDefinition[],
  local: LocalRevisions,
  problems: string[],
): ReadonlyMap<string, VersionedDefinition> {
  const carried = new Map<string, VersionedDefinition>();
  for (const snapshot of snapshots) {
    const { revisionId, uuid, id } = snapshot;
    const earlier = carried.get(revisionId) ?? local.content(revisionId);
    if (earlier !== null && canonicalJson(earlier) !== canonicalJson(snapshot)) {
      problems.push(`revision ${revisionId} of ${id} already identifies different content`);
    }
    const owner = local.lineage(revisionId);
    if (owner !== null && owner.entityId !== uuid) {
      problems.push(`revision ${revisionId} of ${id} already belongs to another item here`);
    }
    carried.set(revisionId, snapshot);
  }
  return carried;
}

function checkDependencies(
  carried: ReadonlyMap<string, VersionedDefinition>,
  local: LocalRevisions,
  problems: string[],
): void {
  const present = (kind: "block" | "dataset", uuid: string, revisionId: string): boolean => {
    const found = carried.get(revisionId) ?? local.content(revisionId);
    return found?.kind === kind && found.uuid === uuid;
  };
  for (const definition of carried.values()) {
    for (const reference of blockReferences(definition)) {
      const { uuid, revisionId, id } = reference;
      const resolved = followsLatest(reference) &&
        [...carried.values()].some((entry) => entry.kind === "block" && entry.uuid === uuid);
      if (!resolved && !present("block", uuid, revisionId)) {
        problems.push(`${definition.id} needs block ${id ?? uuid} revision ${revisionId}, which is missing`);
      }
    }
    const dataset = definition.kind === "case" ? definition.dataset : undefined;
    if (dataset !== undefined && !present("dataset", dataset.uuid, dataset.revisionId)) {
      problems.push(`${definition.id} needs table revision ${dataset.revisionId}, which is missing`);
    }
  }
}

export function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, entry: unknown) =>
    typeof entry === "object" && entry !== null && !Array.isArray(entry)
      ? Object.fromEntries(Object.entries(entry).sort(([left], [right]) => left.localeCompare(right)))
      : entry,
  );
}

export function validateRevisionBundle(bundle: RevisionBundle, local: LocalRevisions): GraphValidation {
  const problems: string[] = [];
  const carried = checkSnapshots(bundle.snapshots, local, problems);
  checkDependencies(carried, local, problems);

  const declared =
    bundle.history === undefined
      ? new Map(
          [...carried.values()].map((snapshot) => [
            snapshot.revisionId,
            { entityId: snapshot.uuid, revisionId: snapshot.revisionId, parentRevisionIds: null },
          ]),
        )
      : declaredRecords(bundle.history, problems);

  for (const snapshot of carried.values()) {
    const record = declared.get(snapshot.revisionId);
    if (record === undefined) problems.push(`${snapshot.id} revision ${snapshot.revisionId} has no history record`);
    else if (record.entityId !== snapshot.uuid) {
      problems.push(`${snapshot.id} history names a different item from its definition`);
    }
  }

  const records = reachableRecords([...carried.keys()], declared);
  for (const record of records) checkRecord(record, declared, local, problems);

  const cyclic = cyclicRevision(
    records.map((record) => record.revisionId),
    (revisionId) => [
      ...(declared.get(revisionId)?.parentRevisionIds ?? []),
      ...(local.lineage(revisionId)?.parentRevisionIds ?? []),
    ],
  );
  if (cyclic !== null) problems.push(`revision ${cyclic} is its own ancestor`);

  return { problems: [...new Set(problems)], records: problems.length === 0 ? records : [] };
}

export function ancestorsOf(revisionId: string, lineage: HistoryLookup): ReadonlySet<string> {
  const found = new Set<string>();
  const pending = [...(lineage(revisionId)?.parentRevisionIds ?? [])];
  while (pending.length > 0) {
    const next = pending.pop()!;
    if (found.has(next)) continue;
    found.add(next);
    pending.push(...(lineage(next)?.parentRevisionIds ?? []));
  }
  return found;
}

export function latestSharedRevisions(left: string, right: string, lineage: HistoryLookup): readonly string[] {
  const leftLine = new Set([left, ...ancestorsOf(left, lineage)]);
  const shared = [right, ...ancestorsOf(right, lineage)].filter((revisionId) => leftLine.has(revisionId));
  const superseded = new Set(shared.flatMap((revisionId) => [...ancestorsOf(revisionId, lineage)]));
  return shared.filter((revisionId) => !superseded.has(revisionId)).sort();
}
