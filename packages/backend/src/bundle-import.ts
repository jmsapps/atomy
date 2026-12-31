import { createHash } from "node:crypto";
import {
  blockReferences,
  followsLatest,
  stepsIn,
  type BundleAnswers,
  type BundleReceipt,
  type VersionedDefinition,
} from "@atomy/core";
import type { AssetVault } from "./asset-vault.js";
import { evaluateBundle, type BundleSession, type Settlement } from "./bundle-review.js";
import { UNGROUPED } from "./report-selection.js";
import { projectBasis } from "./project-bundle.js";
import type { WorkspaceStore } from "./workspace-store.js";

export class StaleImport extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = "StaleImport";
  }
}

const digest = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex");

function stageImages(session: BundleSession, vault: AssetVault): void {
  vault.discardStaged();
  const supplied = new Map(session.graph.assets.map((asset) => [asset.assetId, asset.bytes]));
  for (const { definition } of session.graph.entities) {
    if (definition.kind === "suite") continue;
    for (const step of stepsIn(definition)) {
      const baseline = step.screenshot?.baseline;
      const bytes = baseline === undefined ? undefined : supplied.get(baseline.assetId);
      if (baseline === undefined || bytes === undefined) continue;
      const existing = vault.read(baseline.assetId);
      if (existing !== null && digest(existing) !== baseline.sha256) {
        throw new Error(`The approved image for ${definition.name} already holds different content here.`);
      }
      vault.stage(baseline.assetId, bytes, baseline.sha256);
    }
  }
}

function pinnedBy(definition: VersionedDefinition): readonly string[] {
  return [
    ...blockReferences(definition).filter((reference) => !followsLatest(reference)).map((reference) => reference.revisionId),
    ...(definition.kind === "case" && definition.dataset !== undefined ? [definition.dataset.revisionId] : []),
  ];
}

function snapshotsNeeded(
  settlements: readonly Settlement[],
  carried: ReadonlyMap<string, VersionedDefinition>,
): readonly VersionedDefinition[] {
  const needed = new Map<string, VersionedDefinition>();
  const visit = (definition: VersionedDefinition): void => {
    for (const revisionId of pinnedBy(definition)) {
      const snapshot = carried.get(revisionId);
      if (snapshot === undefined || needed.has(revisionId)) continue;
      needed.set(revisionId, snapshot);
      visit(snapshot);
    }
  };
  for (const { publish } of settlements) for (const { definition } of publish) visit(definition);
  return [...needed.values()];
}

function place(store: WorkspaceStore, workspaceId: string, caseUuid: string, groupName: string): void {
  if (groupName === UNGROUPED) return;
  const group = store.listGroups(workspaceId).find((entry) => entry.name === groupName);
  store.moveCase(workspaceId, caseUuid, group?.id ?? store.createGroup(workspaceId, groupName));
}

export function importBundle(
  store: WorkspaceStore,
  workspaceId: string,
  session: BundleSession,
  answers: BundleAnswers,
  basis: string,
  vault?: AssetVault,
): BundleReceipt {
  if (vault !== undefined) stageImages(session, vault);
  try {
    const receipt = writeBundle(store, workspaceId, session, answers, basis, vault);
    vault?.commitStaged();
    return receipt;
  } catch (cause) {
    vault?.discardStaged();
    throw cause;
  }
}

function writeBundle(
  store: WorkspaceStore,
  workspaceId: string,
  session: BundleSession,
  answers: BundleAnswers,
  basis: string,
  vault: AssetVault | undefined,
): BundleReceipt {
  return store.transaction(() => {
    const already = store.importReceipt(session.id);
    if (already !== null) return JSON.parse(already) as BundleReceipt;
    if (projectBasis(store, workspaceId) !== basis) throw new StaleImport("Something in this project changed.");

    const { review, settlements, carried, records, remembered } = evaluateBundle(store, workspaceId, session, answers, vault);
    if (!review.ready) throw new Error("Finish reviewing the changes before importing.");

    store.rememberPortableIds(workspaceId, remembered);
    store.recordAncestry(records);

    for (const { unarchive } of settlements) if (unarchive !== null) store.setArchived(unarchive, false);
    for (const snapshot of snapshotsNeeded(settlements, carried)) {
      if (store.readRevision(snapshot.revisionId) !== null) continue;
      store.importRevision(workspaceId, snapshot, {
        parents: records.find((record) => record.revisionId === snapshot.revisionId)?.parentRevisionIds ?? null,
        activate: false,
      });
    }
    for (const { publish } of settlements) {
      for (const { definition, ...options } of publish) store.importRevision(workspaceId, definition, options);
    }
    for (const groupName of new Set(session.graph.groups?.values())) {
      for (const { publish, group } of settlements) {
        const added = publish.at(-1)?.definition;
        if (group === groupName && added?.kind === "case") place(store, workspaceId, added.uuid, group);
      }
    }

    const environments = review.environments.filter(({ outcome }) => outcome === "added").map(({ incoming }) => incoming);
    for (const environment of environments) store.createEnvironment(workspaceId, environment, { reviewed: false });

    const named = (outcome: Settlement["outcome"]): readonly string[] =>
      settlements.filter((settlement) => settlement.outcome === outcome).map((settlement) => settlement.name);
    const receipt = { environments: environments.map(({ name }) => name), added: named("added"), updated: named("updated"), combined: named("combined"), kept: named("kept") };
    store.saveImportReceipt(session.id, JSON.stringify(receipt));
    return receipt;
  });
}
