import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  remapPins,
  requireUserDecision,
  type Actor,
  type BlockDefinition,
  type CaseDefinition,
  type DatasetDefinition,
  type EntityDefinition,
  type EntityKind,
  type SuiteDefinition,
} from "@atomy/core";
import type { GraphPackage } from "./graph-package.js";
import type { WorkspaceStore } from "./workspace-store.js";
import type { AssetVault } from "./asset-vault.js";

export type EntityOutcome = "new" | "identical" | "changed" | "conflict";

export interface EntityReview {
  readonly kind: EntityKind;
  readonly uuid: string;
  readonly id: string;
  readonly revisionId: string;
  readonly outcome: EntityOutcome;
  /** IMP-02: what differs, for a case, field by field. */
  readonly changes: readonly { field: string; before: string | null; after: string | null }[];
  /** IMP-05: set when landing this would need a copy under a new identity. */
  readonly remapTo?: { uuid: string; id: string };
  readonly reason?: string;
}

export interface GraphReview {
  /** IMP-03: what the workspace looked like when this review was taken. */
  readonly basis: string;
  readonly entities: readonly EntityReview[];
  /** IMP-06: everything that would change, so one decision shows all its effects. */
  readonly affected: readonly string[];
  /** IMP-04: a choice that would leave something pointing at nothing. */
  readonly dangling: readonly string[];
}

function idOf(definition: EntityDefinition): string {
  return definition.id;
}

function readLocal(store: WorkspaceStore, kind: EntityKind, revisionId: string): EntityDefinition | null {
  if (kind === "case") {
    const found = store.readRevision(revisionId);
    return found !== null && found.kind === "case" ? found : null;
  }
  if (kind === "block") return store.readBlockRevision(revisionId);
  if (kind === "dataset") return store.readDatasetRevision(revisionId);
  return store.readSuiteRevision(revisionId);
}

/**
 * IMP-02 / IMP-06: compare a whole incoming graph against the workspace before any
 * decision is taken. Each entity is new, already here unchanged, a change to what is
 * here, or a conflict that can only land as a copy.
 */
export function reviewGraph(store: WorkspaceStore, workspaceId: string, graph: GraphPackage): GraphReview {
  const entities: EntityReview[] = [];
  const affected = new Set<string>();
  const dangling: string[] = [];

  for (const { kind, definition } of graph.entities) {
    const sameRevision = readLocal(store, kind, definition.revisionId);
    if (sameRevision !== null) {
      if (isDeepStrictEqual(sameRevision, definition)) {
        entities.push({
          kind,
          uuid: definition.uuid,
          id: idOf(definition),
          revisionId: definition.revisionId,
          outcome: "identical",
          changes: [],
        });
        continue;
      }
      // DATA-02: one revision UUID can only ever mean one thing.
      entities.push({
        kind,
        uuid: definition.uuid,
        id: idOf(definition),
        revisionId: definition.revisionId,
        outcome: "conflict",
        changes: [],
        reason: "that revision identifier already means something else here",
        remapTo: { uuid: "", id: idOf(definition) },
      });
      affected.add(idOf(definition));
      continue;
    }

    const owner = store.getCase(definition.uuid);
    if (owner === null) {
      entities.push({
        kind,
        uuid: definition.uuid,
        id: idOf(definition),
        revisionId: definition.revisionId,
        outcome: "new",
        changes: [],
      });
      continue;
    }
    if (owner.kind !== kind) {
      entities.push({
        kind,
        uuid: definition.uuid,
        id: idOf(definition),
        revisionId: definition.revisionId,
        outcome: "conflict",
        changes: [],
        reason: `that identifier is a ${owner.kind} here`,
        remapTo: { uuid: "", id: idOf(definition) },
      });
      affected.add(idOf(definition));
      continue;
    }

    const active = owner.activeRevisionId === null ? null : readLocal(store, kind, owner.activeRevisionId);
    entities.push({
      kind,
      uuid: definition.uuid,
      id: idOf(definition),
      revisionId: definition.revisionId,
      outcome: "changed",
      changes:
        kind === "case" && active !== null
          ? compareCaseFields(active as CaseDefinition, definition as CaseDefinition)
          : [],
    });
    affected.add(idOf(definition));
  }

  // IMP-04: a root that cannot land leaves everything above it pointing at nothing.
  for (const root of graph.roots) {
    const review = entities.find((entry) => entry.revisionId === root.revisionId);
    if (review?.outcome === "conflict") {
      dangling.push(`${review.id} cannot land as itself: ${review.reason ?? "conflict"}`);
    }
  }

  return { basis: basisOf(store, workspaceId), entities, affected: [...affected], dangling };
}

/**
 * IMP-03: a fingerprint of everything this workspace currently points at. A commit
 * checks it again, so a decision taken against one state cannot land on another.
 */
export function basisOf(store: WorkspaceStore, workspaceId: string): string {
  const rows = (["case", "block", "dataset", "suite"] as const).flatMap((kind) =>
    store.listCases(workspaceId, { kind, includeArchived: true }).map((row) => `${row.uuid}:${row.activeRevisionId ?? ""}`),
  );
  return createHash("sha256").update(rows.sort().join("\n")).digest("hex");
}

export interface GraphImportDecision {
  /** Accept only these revisions; anything they need is taken anyway. */
  readonly accept: readonly string[];
  /** Land a conflicting revision as a copy under a new identity. */
  readonly copy?: readonly string[];
  /** IMP-03: the basis the decision was taken against, rechecked before writing. */
  readonly basis?: string;
  /** OPS-04: who took it. A conflict can only be resolved by a person. */
  readonly actor?: Actor;
}

export interface GraphImportReceipt {
  readonly landed: readonly { kind: EntityKind; id: string; revisionId: string; outcome: string }[];
  readonly remapped: readonly { from: string; to: string }[];
  readonly skipped: readonly string[];
}

/**
 * IMP-03 / STORE-03: land the accepted part of a graph in one transaction. Pins come
 * before the things that need them, a copy remaps every reference that pointed at the
 * original, and nothing is written at all if any part of it fails.
 */
export function importGraph(
  store: WorkspaceStore,
  workspaceId: string,
  graph: GraphPackage,
  decision: GraphImportDecision,
  vault?: AssetVault,
): GraphImportReceipt {
  const accept = new Set(decision.accept);
  const copy = new Set(decision.copy ?? []);
  const landed: { kind: EntityKind; id: string; revisionId: string; outcome: string }[] = [];
  const remapped: { from: string; to: string }[] = [];
  const skipped: string[] = [];

  if (decision.basis !== undefined && decision.basis !== basisOf(store, workspaceId)) {
    throw new Error("The library changed since this package was reviewed. Review it again.");
  }

  // OPS-04: landing something as a copy is a conflict resolution, whoever prepared
  // the package. An agent may propose the decision; it may not take it.
  if (copy.size > 0) {
    requireUserDecision("resolve an import conflict", decision.actor ?? { origin: "agent", name: "an unnamed caller" });
  }

  // IMP-01: every image is verified and staged before the transaction opens, so a
  // file that does not match what it claims never reaches the workspace.
  if (vault !== undefined) {
    vault.discardStaged();
    try {
      for (const asset of graph.assets) {
        const declared = declaredDigest(graph, asset.assetId);
        if (declared === null) throw new Error(`image ${asset.assetId} is not declared by this package`);
        vault.stage(asset.assetId, asset.bytes, declared);
      }
    } catch (cause) {
      vault.discardStaged();
      throw cause;
    }
  }

  try {
    const receipt = store.transaction(() => {
    const substitutions = new Map<string, { uuid: string; revisionId: string; id: string }>();

    for (const { kind, definition } of graph.entities) {
      if (!accept.has(definition.revisionId) && !copy.has(definition.revisionId)) {
        skipped.push(definition.id);
        continue;
      }

      if (kind === "block") {
        const outcome = store.importBlockRevision(workspaceId, applyRemap(definition, substitutions) as BlockDefinition);
        if (outcome.uuid !== definition.uuid || outcome.revisionId !== definition.revisionId) {
          substitutions.set(definition.revisionId, {
            uuid: outcome.uuid,
            revisionId: outcome.revisionId,
            id: definition.id,
          });
          remapped.push({ from: definition.revisionId, to: outcome.revisionId });
        }
        landed.push({ kind, id: definition.id, revisionId: outcome.revisionId, outcome: outcome.outcome });
        continue;
      }

      const landedEntity = store.importEntityRevision(
        workspaceId,
        kind,
        applyRemap(definition, substitutions) as CaseDefinition | DatasetDefinition | SuiteDefinition,
        copy.has(definition.revisionId),
      );
      if (landedEntity.uuid !== definition.uuid || landedEntity.revisionId !== definition.revisionId) {
        substitutions.set(definition.revisionId, {
          uuid: landedEntity.uuid,
          revisionId: landedEntity.revisionId,
          id: landedEntity.id,
        });
        remapped.push({ from: definition.revisionId, to: landedEntity.revisionId });
      }
      landed.push({
        kind,
        id: landedEntity.id,
        revisionId: landedEntity.revisionId,
        outcome: landedEntity.outcome,
      });
    }

      // IMP-04: revalidate what the decision actually produced. A landed entity
      // that points at something this workspace does not have is a dangling
      // revision, and the whole transaction is rolled back rather than committed.
      const dangling = danglingAfter(store, landed);
      if (dangling.length > 0) {
        throw new Error(`That choice would leave a dangling revision: ${dangling.join("; ")}`);
      }

      return { landed, remapped, skipped };
    });
    // Only a committed transaction makes the staged images visible.
    vault?.commitStaged();
    return receipt;
  } catch (cause) {
    vault?.discardStaged();
    throw cause;
  }
}

/** Every pin a landed entity names, checked against what this workspace now holds. */
function danglingAfter(
  store: WorkspaceStore,
  landed: readonly { kind: EntityKind; id: string; revisionId: string }[],
): readonly string[] {
  const problems: string[] = [];

  for (const entry of landed) {
    const definition = readLocal(store, entry.kind, entry.revisionId);
    if (definition === null) continue;

    if (definition.kind === "suite") {
      for (const member of definition.entries) {
        const found = store.readRevision(member.revisionId);
        if (found === null || found.kind !== "case") {
          problems.push(`${definition.id} needs case revision ${member.revisionId}`);
        }
      }
      continue;
    }

    const steps =
      definition.kind === "case"
        ? definition.sections.flatMap((section) => section.steps)
        : definition.kind === "block"
          ? definition.steps
          : [];
    for (const step of steps) {
      if (step.kind !== "block" || step.blockRef === undefined) continue;
      if (store.blockResolver()(step.blockRef) === null) {
        problems.push(`${definition.id} needs block revision ${step.blockRef.revisionId}`);
      }
    }
    if (definition.kind === "case" && definition.dataset !== undefined) {
      if (store.datasetFor(definition) === null) {
        problems.push(`${definition.id} needs table revision ${definition.dataset.revisionId}`);
      }
    }
  }

  return problems;
}

function declaredDigest(graph: GraphPackage, assetId: string): string | null {
  for (const entity of graph.entities) {
    const steps =
      entity.definition.kind === "case"
        ? entity.definition.sections.flatMap((section) => section.steps)
        : entity.definition.kind === "block"
          ? entity.definition.steps
          : [];
    for (const step of steps) {
      const baseline = step.screenshot?.baseline;
      if (baseline?.assetId === assetId) return baseline.sha256;
    }
  }
  return null;
}

/** STORE-03: every image a retained snapshot still points at, so cleanup keeps it. */
export function referencedAssets(store: WorkspaceStore, workspaceId: string): ReadonlySet<string> {
  const referenced = new Set<string>();
  for (const kind of ["case", "block"] as const) {
    for (const row of store.listCases(workspaceId, { kind, includeArchived: true })) {
      for (const revision of store.history(row.uuid)) {
        const definition = readLocal(store, kind, revision.revisionId);
        if (definition === null) continue;
        const steps =
          definition.kind === "case"
            ? definition.sections.flatMap((section) => section.steps)
            : definition.kind === "block"
              ? definition.steps
              : [];
        for (const step of steps) {
          const baseline = step.screenshot?.baseline;
          if (baseline !== undefined) referenced.add(baseline.assetId);
        }
      }
    }
  }
  return referenced;
}

/** IMP-05: point a definition at whatever its dependencies actually became. */
export function applyRemap(
  definition: EntityDefinition,
  substitutions: ReadonlyMap<string, { uuid: string; revisionId: string; id: string }>,
): EntityDefinition {
  if (substitutions.size === 0) return definition;

  if (definition.kind === "case") {
    let moved = definition as CaseDefinition;
    for (const [from, to] of substitutions) {
      moved = remapPins(moved, { uuid: findUuid(moved, from), revisionId: from }, {
        uuid: to.uuid,
        revisionId: to.revisionId,
        id: to.id,
      });
      if (moved.dataset?.revisionId === from) {
        moved = { ...moved, dataset: { ...moved.dataset, uuid: to.uuid, revisionId: to.revisionId } };
      }
    }
    return moved;
  }

  if (definition.kind === "block") {
    const block = definition as BlockDefinition;
    return {
      ...block,
      steps: block.steps.map((step) => {
        const moved = step.blockRef === undefined ? undefined : substitutions.get(step.blockRef.revisionId);
        return moved === undefined
          ? step
          : { ...step, blockRef: { ...step.blockRef!, uuid: moved.uuid, revisionId: moved.revisionId } };
      }),
    };
  }

  if (definition.kind === "suite") {
    const suite = definition as SuiteDefinition;
    return {
      ...suite,
      entries: suite.entries.map((entry) => {
        const moved = substitutions.get(entry.revisionId);
        return moved === undefined ? entry : { ...entry, caseUuid: moved.uuid, revisionId: moved.revisionId };
      }),
    };
  }

  return definition as DatasetDefinition;
}

function findUuid(definition: CaseDefinition, revisionId: string): string {
  for (const section of definition.sections) {
    for (const step of section.steps) {
      if (step.blockRef?.revisionId === revisionId) return step.blockRef.uuid;
    }
  }
  return definition.dataset?.revisionId === revisionId ? definition.dataset.uuid : "";
}

export function compareCaseFields(local: CaseDefinition, incoming: CaseDefinition) {
  function fields(definition: CaseDefinition): Map<string, unknown> {
    const { sections, revisionId: _revision, ...metadata } = definition;
    const values = new Map<string, unknown>();
    function add(path: string, value: unknown): void {
      if (value !== null && typeof value === "object" && !Array.isArray(value)) {
        for (const [key, nested] of Object.entries(value)) add(path + "." + key, nested);
      } else {
        values.set(path, value);
      }
    }
    for (const [name, value] of Object.entries(metadata)) add("Case." + name, value);
    for (const section of sections) {
      const prefix = "Section[" + section.id + "]";
      add(prefix + ".name", section.name);
      add(prefix + ".enabled", section.enabled ?? true);
      for (const { id, ...step } of section.steps) add(prefix + ".Step[" + id + "]", step);
      add(prefix + ".step order", section.steps.map(({ id }) => id));
    }
    return values;
  }
  const before = fields(local);
  const after = fields(incoming);
  return [...new Set([...before.keys(), ...after.keys()])].flatMap((field) => {
    const previous = before.get(field);
    const next = after.get(field);
    return isDeepStrictEqual(previous, next) ? [] : [{
      field,
      before: JSON.stringify(previous) ?? null,
      after: JSON.stringify(next) ?? null,
    }];
  });
}
