import { createHash } from "node:crypto";
import type { EntityDefinition, HistoryRecord } from "@atomy/core";
import type { GraphPackage } from "./graph-package.js";
import type { PortableId, WorkspaceStore } from "./workspace-store.js";

export interface Translation {
  readonly ids: ReadonlyMap<string, string>;
  readonly businessIds: ReadonlyMap<string, string>;
}

export interface LocalizedPackage {
  readonly graph: GraphPackage;
  readonly remembered: readonly PortableId[];
  readonly portableOf: ReadonlyMap<string, string>;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

export function derivedId(...parts: readonly string[]): string {
  const hex = createHash("sha256").update(parts.join("\n")).digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

export function translated<Value>(value: Value, { ids, businessIds }: Translation): Value {
  const walk = (entry: unknown): unknown => {
    if (typeof entry === "string") return ids.get(entry) ?? entry;
    if (Array.isArray(entry)) return entry.map(walk);
    if (!isObject(entry)) return entry;
    const next = Object.fromEntries(Object.entries(entry).map(([key, held]) => [key, walk(held)]));
    const businessId = typeof entry["uuid"] === "string" ? businessIds.get(entry["uuid"]) : undefined;
    return businessId === undefined || next["id"] === undefined ? next : { ...next, id: businessId };
  };
  return walk(value) as Value;
}

function isHistoryRecord(value: unknown): value is HistoryRecord {
  return isObject(value) && typeof value["entityId"] === "string" && typeof value["revisionId"] === "string";
}

function revisionsOf(graph: GraphPackage): ReadonlyMap<string, { entity: string; definition: EntityDefinition | null }> {
  const found = new Map<string, { entity: string; definition: EntityDefinition | null }>();
  for (const record of graph.history ?? []) {
    if (isHistoryRecord(record)) found.set(record.revisionId, { entity: record.entityId, definition: null });
  }
  for (const { definition } of graph.entities) found.set(definition.revisionId, { entity: definition.uuid, definition });
  return found;
}

export function localize(
  store: WorkspaceStore,
  workspaceId: string,
  graph: GraphPackage,
  copies: ReadonlyMap<string, string> = new Map(),
): LocalizedPackage {
  const known = new Map(
    store.portableIds(workspaceId).filter((entry) => entry.kind !== "kept").map((entry) => [entry.portableId, entry]),
  );
  const mapped = new Map<string, PortableId>();
  const businessIds = new Map<string, string>();
  const revisions = revisionsOf(graph);

  const localEntity = (portableId: string): PortableId => {
    const earlier = known.get(portableId) ?? mapped.get(portableId);
    if (earlier !== undefined) return earlier;
    if (copies.has(portableId)) {
      return { portableId, localId: derivedId(workspaceId, "copy", portableId), kind: "copy" };
    }
    const owner = store.workspaceOf(portableId);
    return owner === null || owner === workspaceId
      ? { portableId, localId: portableId, kind: "same" }
      : { portableId, localId: derivedId(workspaceId, "same", portableId), kind: "same" };
  };

  const localRevision = (portableId: string, entity: PortableId): PortableId => {
    const earlier = known.get(portableId);
    if (earlier !== undefined) return earlier;
    const derived = { portableId, localId: derivedId(workspaceId, entity.kind, portableId), kind: entity.kind };
    if (entity.kind === "copy") return derived;
    const owner = store.lineage(portableId)?.entityId;
    const project = owner === undefined ? null : store.workspaceOf(owner);
    return owner === entity.localId || project === null || project === workspaceId
      ? { portableId, localId: portableId, kind: "same" }
      : derived;
  };

  for (const [revisionId, { entity: entityId, definition }] of revisions) {
    const entity = localEntity(entityId);
    mapped.set(entityId, entity);
    mapped.set(revisionId, localRevision(revisionId, entity));
    if (entity.kind === "copy" && definition !== null) {
      businessIds.set(entityId, store.getCase(entity.localId)?.tcid ?? copies.get(entityId) ?? definition.id);
    }
  }

  const remembered = [...mapped.values()].filter((entry) => entry.localId !== entry.portableId);
  const translation = { ids: new Map(remembered.map((entry) => [entry.portableId, entry.localId])), businessIds };
  const local = (id: string): string => translation.ids.get(id) ?? id;

  return {
    graph: {
      roots: translated(graph.roots, translation),
      entities: graph.entities.map(({ kind, definition }) => ({ kind, definition: translated(definition, translation) })),
      assets: graph.assets,
      environments: graph.environments,
      ...(graph.history === undefined ? {} : { history: translated(graph.history, translation) }),
      ...(graph.groups === undefined
        ? {}
        : { groups: new Map([...graph.groups].map(([revisionId, group]) => [local(revisionId), group])) }),
    },
    remembered,
    portableOf: new Map([...mapped.values()].map((entry) => [entry.localId, entry.portableId])),
  };
}

export function portableTranslation(store: WorkspaceStore, workspaceId: string): Translation {
  return {
    ids: new Map(
      store.portableIds(workspaceId).filter((entry) => entry.kind === "same").map((entry) => [entry.localId, entry.portableId]),
    ),
    businessIds: new Map(),
  };
}
