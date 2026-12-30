import type { BlockBinding } from "./blocks.js";
import type { Step } from "./case-draft.js";
import type { CredentialReference } from "./credentials.js";
import {
  ancestorsOf,
  canonicalJson,
  latestSharedRevisions,
  stepsIn,
  validateRevisionBundle,
  type HistoryLookup,
  type LocalRevisions,
  type RevisionBundle,
  type VersionedDefinition,
} from "./revision-graph.js";

export type IncomingOutcome =
  | "new"
  | "unchanged"
  | "older"
  | "update"
  | "both-edited"
  | "history-unavailable"
  | "identity-conflict"
  | "archived-match";

export type IncomingChoice = "add" | "skip" | "keep-mine" | "use-incoming" | "combine" | "copy" | "unarchive";

export interface LocalEntity {
  readonly uuid: string;
  readonly id: string;
  readonly kind: string;
  readonly archived: boolean;
  readonly activeRevisionId: string | null;
  readonly foreign?: boolean;
}

export interface ClassificationSources extends LocalRevisions {
  readonly entity: (uuid: string) => LocalEntity | null;
  readonly entityByBusinessId: (id: string) => LocalEntity | null;
}

export interface IncomingBundle extends RevisionBundle {
  readonly supplied?: readonly VersionedDefinition[];
}

export interface DependencyChange {
  readonly slot: string;
  readonly uuid: string;
  readonly change: "definition" | "resolution";
  readonly follow: "latest" | "pinned";
  readonly localRevisionId: string | null;
  readonly incomingRevisionId: string | null;
}

export interface IncomingItem {
  readonly kind: VersionedDefinition["kind"];
  readonly uuid: string;
  readonly id: string;
  readonly revisionId: string;
  readonly outcome: IncomingOutcome;
  readonly choices: readonly IncomingChoice[];
  readonly localUuid: string | null;
  readonly localRevisionId: string | null;
  readonly sharedRevisions: readonly { readonly revisionId: string; readonly available: boolean }[];
  readonly dependencyChanges: readonly DependencyChange[];
  readonly reason?: string;
}

export type IncomingComparison =
  | { readonly ok: true; readonly items: readonly IncomingItem[] }
  | { readonly ok: false; readonly problems: readonly string[] };

const CHOICES: Record<IncomingOutcome, readonly IncomingChoice[]> = {
  new: ["add"],
  unchanged: ["skip"],
  older: ["keep-mine"],
  update: ["use-incoming", "keep-mine"],
  "both-edited": ["keep-mine", "use-incoming", "combine", "copy"],
  "history-unavailable": ["keep-mine", "use-incoming", "copy"],
  "identity-conflict": ["keep-mine", "copy"],
  "archived-match": ["unarchive", "keep-mine"],
};

export function contentStep(step: Step): unknown {
  if (step.blockRef === undefined) return step;
  const { uuid, revisionId, follow = "pinned" } = step.blockRef;
  return { ...step, blockRef: follow === "latest" ? { uuid, follow } : { uuid, follow, revisionId } };
}

function sortedById(references: readonly CredentialReference[] = []): readonly CredentialReference[] {
  return [...references].sort((left, right) => left.id.localeCompare(right.id));
}

export function contentOf(definition: VersionedDefinition): string {
  const { revisionId: _revision, schemaVersion: _schema, ...rest } = definition;
  const content =
    rest.kind === "case"
      ? {
          ...rest,
          sections: rest.sections.map(({ enabled, steps, ...section }) => ({
            ...section,
            ...(enabled === false ? { enabled } : {}),
            steps: steps.map(contentStep),
          })),
          credentials: sortedById(rest.credentials),
          ...(rest.dataset === undefined
            ? {}
            : { dataset: { uuid: rest.dataset.uuid, revisionId: rest.dataset.revisionId, rows: rest.dataset.rows } }),
        }
      : rest.kind === "block"
        ? { ...rest, credentials: sortedById(rest.credentials), steps: rest.steps.map(contentStep) }
        : rest;
  return canonicalJson(
    Object.fromEntries(Object.entries(content).filter(([, value]) => !(Array.isArray(value) && value.length === 0))),
  );
}

interface Dependency {
  readonly uuid: string;
  readonly revisionId: string;
  readonly follow: "latest" | "pinned";
}

function dependenciesOf(definition: VersionedDefinition | null): ReadonlyMap<string, Dependency> {
  const found = new Map<string, Dependency>();
  if (definition === null) return found;
  for (const step of stepsIn(definition)) {
    const reference: BlockBinding | undefined = step.kind === "block" ? step.blockRef : undefined;
    if (reference === undefined) continue;
    const { uuid, revisionId, follow = "pinned" } = reference;
    found.set(step.occurrenceId ?? step.id, { uuid, revisionId, follow });
  }
  if (definition.kind === "case" && definition.dataset !== undefined) {
    const { uuid, revisionId } = definition.dataset;
    found.set("dataset", { uuid, revisionId, follow: "pinned" });
  }
  return found;
}

function dependencyChanges(
  incoming: VersionedDefinition,
  local: VersionedDefinition | null,
  sources: ClassificationSources,
): readonly DependencyChange[] {
  const mine = dependenciesOf(local);
  const theirs = dependenciesOf(incoming);
  const resolve = (dependency: Dependency | undefined): string | null => {
    if (dependency === undefined) return null;
    if (dependency.follow === "pinned") return dependency.revisionId;
    return sources.entity(dependency.uuid)?.activeRevisionId ?? null;
  };
  return [...new Set([...mine.keys(), ...theirs.keys()])].flatMap((slot): DependencyChange[] => {
    const before = mine.get(slot);
    const after = theirs.get(slot);
    const reference = (after ?? before)!;
    const redefined =
      local !== null &&
      (before?.uuid !== after?.uuid ||
        before?.follow !== after?.follow ||
        (after?.follow === "pinned" && before?.revisionId !== after.revisionId));
    const localRevisionId =
      before === undefined && after?.follow === "pinned" ? null : resolve(before ?? after);
    const incomingRevisionId = after?.revisionId ?? null;
    const resolvesElsewhere =
      after?.follow === "latest" && localRevisionId !== null && localRevisionId !== incomingRevisionId;
    if (!redefined && !resolvesElsewhere) return [];
    return [
      {
        slot,
        uuid: reference.uuid,
        change: redefined ? "definition" : "resolution",
        follow: reference.follow,
        localRevisionId,
        incomingRevisionId,
      },
    ];
  });
}

interface Identity {
  readonly match: LocalEntity | null;
  readonly conflict: string | null;
}

function identityOf(
  snapshot: VersionedDefinition,
  batch: readonly VersionedDefinition[],
  sources: ClassificationSources,
): Identity {
  const sameUuid = sources.entity(snapshot.uuid);
  const sameId = sources.entityByBusinessId(snapshot.id);
  const clashesInBatch = batch.some((other) => (other.uuid === snapshot.uuid) !== (other.id === snapshot.id));
  if (sameUuid?.foreign === true) {
    return { match: sameId, conflict: "its identity is already used in another project" };
  }
  if (sameUuid !== null && sameUuid.kind !== snapshot.kind) {
    return { match: sameUuid, conflict: `its identity belongs to a ${sameUuid.kind} here` };
  }
  if (sameUuid !== null && sameUuid.id !== snapshot.id) {
    return { match: sameUuid, conflict: `the same item is ${sameUuid.id} here` };
  }
  if (sameUuid === null && sameId !== null) {
    return { match: sameId, conflict: `${snapshot.id} is a different item here` };
  }
  if (clashesInBatch) return { match: sameUuid, conflict: `the import uses ${snapshot.id} or its identity twice` };
  return { match: sameUuid, conflict: null };
}

function relationship(
  snapshot: VersionedDefinition,
  activeRevisionId: string,
  lineage: HistoryLookup,
  content: (revisionId: string) => VersionedDefinition | null,
): { outcome: IncomingOutcome; shared: readonly string[] } {
  const { revisionId } = snapshot;
  if (revisionId === activeRevisionId) return { outcome: "unchanged", shared: [] };
  if (ancestorsOf(activeRevisionId, lineage).has(revisionId)) return { outcome: "older", shared: [] };
  if (ancestorsOf(revisionId, lineage).has(activeRevisionId)) return { outcome: "update", shared: [] };
  const active = content(activeRevisionId);
  if (active !== null && contentOf(active) === contentOf(snapshot)) return { outcome: "unchanged", shared: [] };
  const shared = latestSharedRevisions(activeRevisionId, revisionId, lineage);
  return { outcome: shared.length > 0 ? "both-edited" : "history-unavailable", shared };
}

export function classifyIncoming(bundle: IncomingBundle, sources: ClassificationSources): IncomingComparison {
  const supplied = bundle.supplied ?? [];
  const validation = validateRevisionBundle(bundle, sources);
  if (validation.problems.length > 0) return { ok: false, problems: validation.problems };

  const declared = new Map(validation.records.map((record) => [record.revisionId, record]));
  const lineage: HistoryLookup = (revisionId) => {
    const local = sources.lineage(revisionId);
    return local?.parentRevisionIds != null ? local : (declared.get(revisionId) ?? local);
  };
  const carried = new Map([...supplied, ...bundle.snapshots].map((entry) => [entry.revisionId, entry]));
  const content = (revisionId: string): VersionedDefinition | null =>
    sources.content(revisionId) ?? carried.get(revisionId) ?? null;
  const batch = [...new Map(bundle.snapshots.map((entry) => [entry.revisionId, entry])).values()];

  const items = batch.map((snapshot): IncomingItem => {
    const { match, conflict } = identityOf(snapshot, batch, sources);
    const activeRevisionId = match?.activeRevisionId ?? null;
    const related =
      conflict !== null
        ? { outcome: "identity-conflict" as const, shared: [] }
        : match?.archived === true
          ? { outcome: "archived-match" as const, shared: [] }
          : activeRevisionId === null
            ? { outcome: "new" as const, shared: [] }
            : relationship(snapshot, activeRevisionId, lineage, content);
    const sharedRevisions = related.shared.map((revisionId) => ({
      revisionId,
      available: content(revisionId)?.uuid === snapshot.uuid,
    }));
    const combinable = sharedRevisions.length === 1 && sharedRevisions[0]!.available;
    const choices =
      match?.archived === true && conflict !== null
        ? [...CHOICES[related.outcome], "unarchive" as const]
        : CHOICES[related.outcome].filter((choice) => choice !== "combine" || combinable);
    const reason =
      conflict ??
      (sharedRevisions.length > 1
        ? "there is more than one latest shared version, so the edits cannot be combined"
        : sharedRevisions.some((entry) => !entry.available)
          ? `the shared version ${sharedRevisions[0]!.revisionId} is not available`
          : null);
    return {
      kind: snapshot.kind,
      uuid: snapshot.uuid,
      id: snapshot.id,
      revisionId: snapshot.revisionId,
      outcome: related.outcome,
      choices,
      localUuid: match?.uuid ?? null,
      localRevisionId: activeRevisionId,
      sharedRevisions,
      dependencyChanges: dependencyChanges(
        snapshot,
        conflict === null && activeRevisionId !== null ? content(activeRevisionId) : null,
        sources,
      ),
      ...(reason === null ? {} : { reason }),
    };
  });

  return { ok: true, items };
}
