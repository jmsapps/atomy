import { createHash, randomUUID } from "node:crypto";
import {
  blockReferences,
  combineRevisions,
  contentOf,
  followsLatest,
  newUuid,
  stepsIn,
  type BlockDefinition,
  type CaseDefinition,
  type Combination,
  type CombineChange,
  type CombineDecisions,
  type DatasetDefinition,
  type EntityDefinition,
  type IncomingChoice,
  type IncomingItem,
  type IncomingOutcome,
  type SuiteDefinition,
  type VersionedDefinition,
} from "@atomy/core";
import { toCaseYaml } from "./definition-io.js";
import type { AssetVault } from "./asset-vault.js";
import { UNGROUPED, type Placement } from "./definition-workbook.js";
import { applyRemap } from "./graph-import.js";
import type { GraphPackage } from "./graph-package.js";
import { compareIncoming } from "./revision-comparison.js";
import type { BlockReviewCase, WorkspaceStore } from "./workspace-store.js";

export interface PackageDecision {
  readonly choice?: IncomingChoice;
  readonly copyId?: string;
  readonly acceptLocal?: boolean;
  readonly unarchive?: boolean;
  readonly combine?: CombineDecisions;
  readonly move?: boolean;
}

export type PackageDecisions = Readonly<Record<string, PackageDecision>>;

export interface ImportSession {
  readonly id: string;
  readonly graph: GraphPackage;
  readonly supplied: readonly VersionedDefinition[];
  readonly placement?: ReadonlyMap<string, Placement>;
}

export interface ImportPlacement {
  readonly sheet: string;
  readonly row: number | null;
  readonly group: string;
  readonly from: string | null;
  readonly move: boolean;
}

export interface ImportItemView {
  readonly revisionId: string;
  readonly kind: string;
  readonly id: string;
  readonly name: string;
  readonly root: boolean;
  readonly outcome: IncomingOutcome;
  readonly choices: readonly IncomingChoice[];
  readonly choice: IncomingChoice | null;
  readonly copyId: string;
  readonly reason: string | null;
  readonly needs: readonly string[];
  readonly archived: boolean;
  readonly followsLocal: readonly string[];
  readonly acceptLocal: boolean;
  readonly changes: readonly CombineChange[];
  readonly combination: Pick<Combination, "changes" | "preview" | "problems" | "notices"> | null;
  readonly impact: { readonly following: readonly BlockReviewCase[]; readonly pinned: readonly BlockReviewCase[] } | null;
  readonly incoming: string;
  readonly local: string | null;
  readonly placement: ImportPlacement | null;
}

export interface ImportSuiteView {
  readonly revisionId: string;
  readonly id: string;
  readonly isNew: boolean;
  readonly changed: boolean;
  readonly choice: IncomingChoice | null;
  readonly members: readonly { readonly id: string; readonly status: string }[];
}

export interface ImportView {
  readonly id: string;
  readonly basis: string;
  readonly items: readonly ImportItemView[];
  readonly suites: readonly ImportSuiteView[];
  readonly missingImages: readonly string[];
  readonly problems: readonly string[];
  readonly ready: boolean;
}

export interface PackageImportReceipt {
  readonly landed: readonly { kind: string; id: string; revisionId: string; outcome: string }[];
  readonly skipped: readonly string[];
  readonly moved: readonly string[];
}

interface Planned {
  readonly view: ImportItemView;
  readonly item: IncomingItem;
  readonly incoming: VersionedDefinition;
  readonly local: VersionedDefinition | null;
  readonly combined: VersionedDefinition | null;
}

const DECIDED: Partial<Record<IncomingOutcome, IncomingChoice>> = {
  new: "add",
  unchanged: "skip",
  older: "keep-mine",
  update: "use-incoming",
};

const WRITES: readonly (IncomingChoice | null)[] = ["add", "use-incoming", "combine", "copy"];

type Carried = ReadonlyMap<string, VersionedDefinition>;

function carriedBlock(carried: Carried, uuid: string): VersionedDefinition | null {
  return [...carried.values()].findLast((entry) => entry.kind === "block" && entry.uuid === uuid) ?? null;
}

function dependenciesOf(store: WorkspaceStore, definition: VersionedDefinition, carried: Carried): readonly string[] {
  const blocks = blockReferences(definition).flatMap((reference) => {
    if (!followsLatest(reference)) return [reference.revisionId];
    if (store.getCase(reference.uuid)?.activeRevisionId != null) return [];
    return [carriedBlock(carried, reference.uuid)?.revisionId ?? reference.revisionId];
  });
  return [
    ...blocks,
    ...(definition.kind === "case" && definition.dataset !== undefined ? [definition.dataset.revisionId] : []),
  ];
}

export function openImport(
  store: WorkspaceStore,
  workspaceId: string,
  graph: GraphPackage,
  placement?: ReadonlyMap<string, Placement>,
): ImportSession {
  const placed = placement ?? groupPlacement(graph);
  const session = { id: randomUUID(), graph, supplied: [], ...(placed === undefined ? {} : { placement: placed }) };
  const comparison = compareIncoming(store, workspaceId, bundleOf(session));
  if (!comparison.ok) throw new Error(comparison.problems.join("; "));
  return session;
}

export function supplyShared(session: ImportSession, earlier: GraphPackage): ImportSession {
  return {
    ...session,
    graph: { ...session.graph, assets: [...session.graph.assets, ...earlier.assets] },
    supplied: [...session.supplied, ...versioned(earlier)],
  };
}

function groupPlacement(graph: GraphPackage): ReadonlyMap<string, Placement> | undefined {
  if (graph.groups === undefined) return undefined;
  return new Map([...graph.groups].map(([revisionId, group]) => [revisionId, { sheet: group, row: null, group }]));
}

function versioned(graph: GraphPackage): VersionedDefinition[] {
  return graph.entities.flatMap(({ definition }) => (definition.kind === "suite" ? [] : [definition]));
}

function suitesOf(
  store: WorkspaceStore,
  workspaceId: string,
  graph: GraphPackage,
  decisions: PackageDecisions,
): readonly (ImportSuiteView & { readonly definition: SuiteDefinition })[] {
  const carried = new Set(graph.entities.map(({ definition }) => definition.revisionId));
  return graph.entities.flatMap(({ definition }) => {
    if (definition.kind !== "suite") return [];
    const mine = store.project(workspaceId).getCase(definition.uuid);
    const active = mine?.activeRevisionId == null ? null : store.readSuiteRevision(mine.activeRevisionId);
    const changed = mine !== null && (active === null || suiteContent(active) !== suiteContent(definition));
    const wanted = decisions[definition.revisionId]?.choice;
    return [{
      definition,
      revisionId: definition.revisionId,
      id: definition.id,
      isNew: mine === null,
      changed,
      choice: mine === null
        ? "add"
        : !changed
          ? "skip"
          : wanted === "keep-mine" || wanted === "use-incoming" ? wanted : null,
      members: definition.entries.map((entry) => ({
        id: entry.id ?? entry.caseUuid,
        status: store.project(workspaceId).getCase(entry.caseUuid)?.activeRevisionId === entry.revisionId
          ? "matches your saved case"
          : store.workspaceOf(entry.caseUuid) === workspaceId && store.readRevision(entry.revisionId) !== null
            ? "an earlier version of your case"
            : carried.has(entry.revisionId) ? "comes with this package" : "not available",
      })),
    }];
  });
}

function suiteContent(suite: SuiteDefinition): string {
  const { revisionId: _revision, ...content } = suite;
  return toCaseYaml({ ...content, revisionId: "" });
}

function bundleOf(session: ImportSession) {
  return {
    snapshots: versioned(session.graph),
    supplied: session.supplied,
    ...(session.graph.history === undefined ? {} : { history: [...session.graph.history] }),
  };
}

function basisOf(store: WorkspaceStore, workspaceId: string): string {
  return createHash("sha256").update(JSON.stringify(store.importBasis(workspaceId))).digest("hex");
}

function placementOf(
  store: WorkspaceStore,
  workspaceId: string,
  session: ImportSession,
  item: IncomingItem,
  decision: PackageDecision,
): ImportPlacement | null {
  const wanted = session.placement?.get(item.revisionId);
  if (wanted === undefined) return null;
  const current = item.localUuid === null ? null : store.groupOf(item.localUuid);
  const from = item.localUuid === null || decision.choice === "copy"
    ? null
    : (store.listGroups(workspaceId).find((group) => group.id === current)?.name ?? UNGROUPED);
  return { ...wanted, from, move: decision.move === true };
}

function plan(store: WorkspaceStore, workspaceId: string, session: ImportSession, decisions: PackageDecisions): Planned[] {
  const unarchived = new Set(
    versioned(session.graph).flatMap((definition) => (decisions[definition.revisionId]?.unarchive ? [definition.uuid] : [])),
  );
  const comparison = compareIncoming(store, workspaceId, bundleOf(session), unarchived);
  if (!comparison.ok) throw new Error(comparison.problems.join("; "));

  const incomingByRevision = new Map(versioned(session.graph).map((entry) => [entry.revisionId, entry]));
  const roots = new Set(session.graph.roots.map((root) => root.revisionId));
  const read = (revisionId: string): VersionedDefinition | null =>
    (store.readRevision(revisionId) as VersionedDefinition | null) ??
    incomingByRevision.get(revisionId) ??
    session.supplied.find((entry) => entry.revisionId === revisionId) ??
    null;
  const context = {
    resolveBlock: (binding: { uuid: string; revisionId: string }) =>
      store.blockResolver()(binding) ?? (read(binding.revisionId) as BlockDefinition | null),
    dataset: (definition: CaseDefinition) =>
      definition.dataset === undefined ? null : (read(definition.dataset.revisionId) as DatasetDefinition | null),
  };

  const choiceOf = (item: IncomingItem): IncomingChoice | null => {
    const wanted = decisions[item.revisionId]?.choice;
    if (wanted !== undefined && item.choices.includes(wanted)) return wanted;
    const root = roots.has(item.revisionId);
    if (!root && item.outcome !== "new" && item.outcome !== "identity-conflict") {
      return item.outcome === "unchanged" ? "skip" : "keep-mine";
    }
    return DECIDED[item.outcome] ?? null;
  };
  const activated = new Set(
    comparison.items.flatMap((item) => (["use-incoming", "combine"].includes(choiceOf(item) ?? "") ? [item.uuid] : [])),
  );

  return comparison.items.map((item): Planned => {
    const incoming = incomingByRevision.get(item.revisionId)!;
    const local = item.localRevisionId === null ? null : read(item.localRevisionId);
    const decision = decisions[item.revisionId] ?? {};
    const choice = choiceOf(item);
    const needs: string[] = [];

    const shared = item.sharedRevisions.length === 1 ? read(item.sharedRevisions[0]!.revisionId) : null;
    const combination =
      choice === "combine" && shared !== null && local !== null
        ? combineRevisions(shared, local, incoming, decision.combine, context)
        : null;
    if (choice === null) needs.push("Choose what to do with this item");
    if (combination !== null) {
      if (combination.unresolved.length > 0) needs.push(`Resolve ${combination.unresolved.length} conflicting change(s)`);
      needs.push(...combination.problems);
    }

    const followsLocal =
      WRITES.includes(choice) && choice !== "combine"
        ? [...new Set(blockReferences(incoming).filter(followsLatest).map((reference) => reference.uuid))].flatMap((uuid) => {
            const theirs = carriedBlock(incomingByRevision, uuid);
            const mine = store.readActiveBlock(uuid);
            return theirs === null || mine === null || activated.has(uuid) || contentOf(theirs as BlockDefinition) === contentOf(mine)
              ? []
              : [`${mine.id} follows the block version already here, not the one in this package`];
          })
        : [];
    if (followsLocal.length > 0 && decision.acceptLocal !== true) {
      needs.push("Accept the local block version, activate the incoming block, or skip this item");
    }

    let impact: ImportItemView["impact"] = null;
    if (incoming.kind === "block" && local !== null && (choice === "use-incoming" || choice === "combine")) {
      const candidate = (combination?.definition ?? incoming) as BlockDefinition;
      const review = store.reviewBlock(workspaceId, { ...candidate, revisionId: item.localRevisionId! });
      impact = { following: review.following, pinned: review.pinned };
      needs.push(...review.following.flatMap((entry) => (entry.problem === null ? [] : [`${entry.tcid}: ${entry.problem}`])));
    }

    const base = shared ?? local;
    const changes =
      local === null || base === null || local.kind !== incoming.kind || contentOf(local) === contentOf(incoming)
        ? []
        : combineRevisions(base, local, incoming, {}, context).changes;

    return {
      item,
      incoming,
      local,
      combined: combination?.definition ?? null,
      view: {
        revisionId: item.revisionId,
        kind: item.kind,
        id: item.id,
        name: incoming.name,
        root: roots.has(item.revisionId),
        outcome: item.outcome,
        choices: item.choices,
        choice,
        copyId: decision.copyId ?? `${item.id}-COPY`,
        reason: item.reason ?? null,
        needs,
        archived: item.outcome === "archived-match" || decision.unarchive === true,
        followsLocal,
        acceptLocal: decision.acceptLocal === true,
        changes,
        combination:
          combination === null
            ? null
            : {
                changes: combination.changes,
                preview: combination.preview,
                problems: combination.problems,
                notices: combination.notices,
              },
        impact,
        incoming: toCaseYaml(incoming as EntityDefinition),
        local: local === null ? null : toCaseYaml(local as EntityDefinition),
        placement: placementOf(store, workspaceId, session, item, decision),
      },
    };
  });
}

function incomingOf(planned: readonly Planned[]): Carried {
  return new Map(planned.map((entry) => [entry.item.revisionId, entry.incoming]));
}

function blockedDependencies(store: WorkspaceStore, planned: readonly Planned[]): readonly string[] {
  const byRevision = new Map(planned.map((entry) => [entry.item.revisionId, entry]));
  const carried = incomingOf(planned);
  const problems: string[] = [];
  for (const entry of planned) {
    if (!WRITES.includes(entry.view.choice)) continue;
    for (const revisionId of dependenciesOf(store, entry.combined ?? entry.incoming, carried)) {
      const needed = byRevision.get(revisionId);
      if (needed === undefined) {
        if (store.readRevision(revisionId) === null) {
          problems.push(`${entry.item.id} needs a dependency revision that is not available`);
        }
      } else if (needed.item.outcome === "identity-conflict" && needed.view.choice !== "copy") {
        problems.push(`${entry.item.id} needs ${needed.item.id}, which clashes with an item here; import it as a copy`);
      }
    }
  }
  return [...new Set(problems)];
}

export function reviewImport(
  store: WorkspaceStore,
  workspaceId: string,
  session: ImportSession,
  decisions: PackageDecisions = {},
  vault?: AssetVault,
): ImportView {
  const planned = plan(store, workspaceId, session, decisions);
  const taken = planned.flatMap((entry) =>
    entry.view.choice === "copy" && store.findByTcid(workspaceId, entry.view.copyId) !== null
      ? [`${entry.view.copyId} is already used; choose another ID`]
      : [],
  );
  const problems = [...blockedDependencies(store, planned), ...taken];
  const suites = suitesOf(store, workspaceId, session.graph, decisions);
  for (const { definition } of suites) {
    const owner = store.workspaceOf(definition.uuid);
    if (owner !== null && owner !== workspaceId) {
      problems.push(`Suite ${definition.id} belongs to another project.`);
    }
  }
  return {
    id: session.id,
    basis: basisOf(store, workspaceId),
    items: planned.map((entry) => entry.view),
    suites: suites.map(({ definition: _definition, ...view }) => view),
    missingImages: missingImages(session, vault),
    problems,
    ready:
      problems.length === 0 &&
      planned.every((entry) => entry.view.needs.length === 0) &&
      suites.every((suite) => suite.choice !== null),
  };
}

function baselinesOf(session: ImportSession) {
  return versioned(session.graph).flatMap((definition) =>
    stepsIn(definition).flatMap((step) => {
      const baseline = step.checkpoint?.baseline;
      return baseline === undefined ? [] : [{ id: definition.id, ...baseline }];
    }),
  );
}

function suppliedImages(session: ImportSession): ReadonlyMap<string, Buffer> {
  return new Map(session.graph.assets.map((asset) => [asset.assetId, asset.bytes]));
}

const digest = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex");

function missingImages(session: ImportSession, vault: AssetVault | undefined): readonly string[] {
  const supplied = suppliedImages(session);
  return [...new Set(baselinesOf(session).flatMap((baseline) => {
    const bytes = supplied.get(baseline.assetId) ?? vault?.read(baseline.assetId) ?? null;
    return bytes !== null && digest(bytes) === baseline.sha256 ? [] : [baseline.id];
  }))];
}

function stageImages(session: ImportSession, vault: AssetVault): void {
  vault.discardStaged();
  const supplied = suppliedImages(session);
  for (const baseline of baselinesOf(session)) {
    const bytes = supplied.get(baseline.assetId);
    if (bytes === undefined) continue;
    const existing = vault.read(baseline.assetId);
    if (existing !== null && digest(existing) !== baseline.sha256) {
      throw new Error(`The image ${baseline.assetId} already holds different content here.`);
    }
    vault.stage(baseline.assetId, bytes, baseline.sha256);
  }
}

function sheetOrder(session: ImportSession, placement: Placement): number {
  return [...new Set([...(session.placement?.values() ?? [])].map((entry) => entry.sheet))].indexOf(placement.sheet);
}

function dependenciesFirst(store: WorkspaceStore, planned: readonly Planned[]): readonly Planned[] {
  const byRevision = new Map(planned.map((entry) => [entry.item.revisionId, entry]));
  const ordered = new Set<Planned>();
  const visit = (entry: Planned): void => {
    if (ordered.has(entry)) return;
    for (const revisionId of dependenciesOf(store, entry.combined ?? entry.incoming, incomingOf(planned))) {
      const needed = byRevision.get(revisionId);
      if (needed !== undefined) visit(needed);
    }
    ordered.add(entry);
  };
  for (const entry of planned) visit(entry);
  return [...ordered];
}

export function commitPackageImport(
  store: WorkspaceStore,
  workspaceId: string,
  session: ImportSession,
  decisions: PackageDecisions,
  basis: string,
  vault?: AssetVault,
): PackageImportReceipt {
  if (vault !== undefined) stageImages(session, vault);
  try {
    const receipt = writeImport(store, workspaceId, session, decisions, basis);
    vault?.commitStaged();
    return receipt;
  } catch (cause) {
    vault?.discardStaged();
    throw cause;
  }
}

function writeImport(
  store: WorkspaceStore,
  workspaceId: string,
  session: ImportSession,
  decisions: PackageDecisions,
  basis: string,
): PackageImportReceipt {
  return store.transaction(() => {
    const already = store.importReceipt(session.id);
    if (already !== null) return JSON.parse(already) as PackageImportReceipt;

    if (basisOf(store, workspaceId) !== basis) {
      throw new Error("The library changed since this import was reviewed. Review it again.");
    }
    const planned = plan(store, workspaceId, session, decisions);
    const view = reviewImport(store, workspaceId, session, decisions);
    if (!view.ready) {
      throw new Error(
        `This import is not ready: ${[...view.problems, ...view.items.flatMap((item) => item.needs.map((need) => `${item.id}: ${need}`))].join("; ")}`,
      );
    }

    const needed = new Set<string>();
    const require = (definition: VersionedDefinition): void => {
      for (const revisionId of dependenciesOf(store, definition, incomingOf(planned))) {
        const entry = planned.find((candidate) => candidate.item.revisionId === revisionId);
        if (entry === undefined || needed.has(revisionId)) continue;
        needed.add(revisionId);
        require(entry.incoming);
      }
    };
    for (const entry of planned) {
      if (WRITES.includes(entry.view.choice)) require(entry.combined ?? entry.incoming);
    }
    for (const suite of suitesOf(store, workspaceId, session.graph, decisions)) {
      if (suite.choice !== "add" && suite.choice !== "use-incoming") continue;
      for (const { revisionId } of suite.definition.entries) {
        const member = planned.find((candidate) => candidate.item.revisionId === revisionId);
        if (member === undefined) continue;
        needed.add(revisionId);
        require(member.incoming);
      }
    }

    if (session.graph.history !== undefined) {
      store.recordHistory({
        snapshots: versioned(session.graph),
        history: [...session.graph.history],
      });
    }

    const substitutions = new Map<string, { uuid: string; revisionId: string; id: string }>();
    const landed: PackageImportReceipt["landed"][number][] = [];
    const skipped: string[] = [];

    for (const entry of dependenciesFirst(store, planned)) {
      const { item, view: { choice } } = entry;
      const incoming = applyRemap(entry.incoming as EntityDefinition, substitutions) as VersionedDefinition;
      const writes = WRITES.includes(choice);
      if (!writes && (!needed.has(item.revisionId) || store.readRevision(item.revisionId) !== null)) {
        skipped.push(item.id);
        continue;
      }
      if (decisions[item.revisionId]?.unarchive === true && item.localUuid !== null) {
        store.setArchived(item.localUuid, false);
      }

      if (choice === "copy") {
        const copy = {
          ...incoming,
          uuid: newUuid(),
          id: store.freeTcid(workspaceId, entry.view.copyId),
          revisionId: newUuid(),
        };
        store.importRevision(workspaceId, copy, { parents: [], activate: true });
        substitutions.set(item.revisionId, { uuid: copy.uuid, revisionId: copy.revisionId, id: copy.id });
        landed.push({ kind: copy.kind, id: copy.id, revisionId: copy.revisionId, outcome: "copied" });
        continue;
      }

      const remapped = contentOf(incoming) !== contentOf(entry.incoming);
      const theirs = remapped ? { ...incoming, revisionId: newUuid() } : incoming;
      const parents = remapped ? [item.revisionId] : (store.lineage(item.revisionId)?.parentRevisionIds ?? null);
      const merges =
        choice === "combine" || (choice === "use-incoming" && item.outcome !== "update");
      store.importRevision(workspaceId, theirs, { parents, activate: !merges && writes });
      if (remapped) {
        substitutions.set(item.revisionId, { uuid: theirs.uuid, revisionId: theirs.revisionId, id: theirs.id });
      }

      let revisionId = theirs.revisionId;
      if (merges) {
        const content = choice === "combine"
          ? (applyRemap(entry.combined as EntityDefinition, substitutions) as VersionedDefinition)
          : theirs;
        const merged = { ...content, revisionId: newUuid() };
        store.importRevision(workspaceId, merged, {
          parents: [item.localRevisionId!, theirs.revisionId],
          activate: true,
        });
        revisionId = merged.revisionId;
      }
      landed.push({
        kind: theirs.kind,
        id: theirs.id,
        revisionId,
        outcome: choice === "combine" ? "combined" : !writes ? "dependency" : choice === "add" ? "added" : "replaced",
      });
    }

    for (const { definition, choice } of suitesOf(store, workspaceId, session.graph, decisions)) {
      if (choice !== "add" && choice !== "use-incoming") {
        skipped.push(definition.id);
        continue;
      }
      const remapped = applyRemap(definition, substitutions) as SuiteDefinition;
      const suite = {
        ...remapped,
        entries: remapped.entries.map((entry) => {
          const moved = substitutions.get(entry.revisionId);
          return moved === undefined ? entry : { ...entry, caseUuid: moved.uuid, revisionId: moved.revisionId };
        }),
      };
      const added = store.importEntityRevision(workspaceId, "suite", suite, false);
      landed.push({ kind: "suite", id: added.id, revisionId: added.revisionId, outcome: added.outcome });
    }

    const moved: string[] = [];
    const placed = planned
      .flatMap((entry) => (entry.view.placement === null ? [] : [{ ...entry, placement: entry.view.placement }]))
      .sort((left, right) => sheetOrder(session, left.placement) - sheetOrder(session, right.placement));
    for (const { item, view, placement } of placed) {
      const added = substitutions.get(item.revisionId)?.uuid;
      const created = placement.from === null && WRITES.includes(view.choice);
      const uuid = created ? (added ?? item.uuid) : placement.move ? item.localUuid : null;
      if (uuid === null || placement.from === placement.group) continue;
      const groups = store.listGroups(workspaceId);
      const groupId = placement.group === UNGROUPED
        ? null
        : (groups.find((group) => group.name === placement.group)?.id ?? store.createGroup(workspaceId, placement.group));
      store.moveCase(workspaceId, uuid, groupId);
      if (!created) moved.push(item.id);
    }

    const receipt = { landed, skipped, moved };
    store.saveImportReceipt(session.id, JSON.stringify(receipt));
    return receipt;
  });
}
