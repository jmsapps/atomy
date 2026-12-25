import { canonicalCredentialId } from "./credentials.js";
import { followsLatest, MAX_BLOCK_DEPTH, type BlockBinding, type BlockDefinition } from "./blocks.js";
import type { CaseDefinition } from "./definition.js";
import type { DatasetDefinition } from "./datasets.js";
import type { SuiteDefinition } from "./suites.js";
import type { Step } from "./case-draft.js";

export type EntityKind = "case" | "block" | "dataset" | "suite";

export type EntityDefinition =
  | CaseDefinition
  | BlockDefinition
  | DatasetDefinition
  | SuiteDefinition;

export interface GraphEntity {
  readonly kind: EntityKind;
  readonly uuid: string;
  readonly id: string;
  readonly revisionId: string;
  readonly definition: EntityDefinition;
}

/** SHOT: an approved image a visual checkpoint compares against. */
export interface GraphAsset {
  readonly assetId: string;
  readonly sha256: string;
  /** The checkpoint that asked for it, for a readable diagnostic. */
  readonly checkpointId: string;
}

export interface GraphRoot {
  readonly kind: EntityKind;
  readonly revisionId: string;
}

export interface GraphSources {
  readonly readCase: (revisionId: string) => CaseDefinition | null;
  readonly readBlock: (revisionId: string) => BlockDefinition | null;
  readonly readDataset: (revisionId: string) => DatasetDefinition | null;
  readonly readSuite: (revisionId: string) => SuiteDefinition | null;
  /** PROJ-05: a following reference exports whatever it resolves to now. */
  readonly resolveBlock?: (binding: BlockBinding) => BlockDefinition | null;
}

export interface PackageGraph {
  readonly roots: readonly GraphRoot[];
  /** Deduplicated by revision UUID, dependencies before the things that need them. */
  readonly entities: readonly GraphEntity[];
  readonly assets: readonly GraphAsset[];
  /** PKG-02: a pinned dependency that is not available to export. */
  readonly problems: readonly string[];
  /** PKG-02: the alias names a recipient must bind before running this. */
  readonly credentials: readonly string[];
}

const CREDENTIAL_REFERENCE = /\{credential:\s*([^}]+)\}/g;

function stepsOf(definition: EntityDefinition): readonly Step[] {
  if (definition.kind === "case") return definition.sections.flatMap((section) => section.steps);
  if (definition.kind === "block") return definition.steps;
  return [];
}

function credentialsIn(definition: EntityDefinition): readonly string[] {
  const found: string[] = [];
  const scan = (value: string | undefined): void => {
    for (const match of (value ?? "").matchAll(CREDENTIAL_REFERENCE)) {
      const alias = match[1]?.trim();
      if (alias !== undefined && alias !== "") found.push(canonicalCredentialId(alias));
    }
  };

  for (const step of stepsOf(definition)) {
    scan(step.value);
    for (const bound of Object.values(step.bindings ?? {})) scan(bound);
  }
  if (definition.kind === "dataset") {
    for (const row of definition.rows) for (const value of Object.values(row.values)) scan(value);
  }
  return found;
}

/**
 * PKG-02: walk every pinned reference transitively from the selected roots,
 * deduplicating by revision UUID. Dependencies come out before the entities that
 * need them, so an import can land them in an order that never dangles.
 */
export function collectGraph(
  roots: readonly GraphRoot[],
  sources: GraphSources,
): PackageGraph {
  const entities: GraphEntity[] = [];
  const assets: GraphAsset[] = [];
  const problems: string[] = [];
  const credentials = new Set<string>();
  const seen = new Set<string>();
  const seenAssets = new Set<string>();

  const emit = (kind: EntityKind, definition: EntityDefinition): void => {
    entities.push({
      kind,
      uuid: definition.uuid,
      id: definition.id,
      revisionId: definition.revisionId,
      definition,
    });
    for (const alias of credentialsIn(definition)) credentials.add(alias);
  };

  const takeAssets = (definition: EntityDefinition, where: string): void => {
    for (const step of stepsOf(definition)) {
      const baseline = step.checkpoint?.baseline;
      if (baseline === undefined) continue;
      if (seenAssets.has(baseline.assetId)) continue;
      seenAssets.add(baseline.assetId);
      if (!baseline.approved) {
        problems.push(`${where} checkpoint ${step.checkpoint!.id} has a baseline that is not approved`);
        continue;
      }
      assets.push({
        assetId: baseline.assetId,
        sha256: baseline.sha256,
        checkpointId: step.checkpoint!.id,
      });
    }
  };

  const walkBlock = (binding: BlockBinding, where: string, depth: number): void => {
    if (depth > MAX_BLOCK_DEPTH) {
      problems.push(`${where} nests deeper than ${MAX_BLOCK_DEPTH} blocks`);
      return;
    }
    const block =
      followsLatest(binding) && sources.resolveBlock !== undefined
        ? sources.resolveBlock(binding)
        : sources.readBlock(binding.revisionId);
    if (block === null) {
      problems.push(
        `${where} pins block ${binding.id ?? binding.uuid} revision ${binding.revisionId}, which is not available to export`,
      );
      return;
    }
    if (seen.has(block.revisionId)) return;
    seen.add(block.revisionId);

    // Depth first: a nested pin is written before the block that needs it.
    for (const step of block.steps) {
      if (step.kind === "block" && step.blockRef !== undefined) {
        walkBlock(step.blockRef, `block ${block.id}`, depth + 1);
      }
    }
    takeAssets(block, `block ${block.id}`);
    emit("block", block);
  };

  const walkCase = (revisionId: string, where: string): void => {
    if (seen.has(revisionId)) return;
    const definition = sources.readCase(revisionId);
    if (definition === null) {
      problems.push(`${where} revision ${revisionId} is not available to export`);
      return;
    }
    seen.add(revisionId);

    const binding = definition.dataset;
    if (binding !== undefined && !seen.has(binding.revisionId)) {
      const dataset = sources.readDataset(binding.revisionId);
      if (dataset === null) {
        problems.push(
          `case ${definition.id} pins table ${binding.id ?? binding.uuid} revision ${binding.revisionId}, which is not available to export`,
        );
      } else {
        seen.add(binding.revisionId);
        emit("dataset", dataset);
      }
    }

    for (const section of definition.sections) {
      for (const step of section.steps) {
        if (step.kind === "block" && step.blockRef !== undefined) {
          walkBlock(step.blockRef, `case ${definition.id}`, 1);
        }
      }
    }
    takeAssets(definition, `case ${definition.id}`);
    emit("case", definition);
  };

  for (const root of roots) {
    if (root.kind === "suite") {
      if (seen.has(root.revisionId)) continue;
      const suite = sources.readSuite(root.revisionId);
      if (suite === null) {
        problems.push(`suite revision ${root.revisionId} is not available to export`);
        continue;
      }
      seen.add(root.revisionId);
      for (const entry of suite.entries) {
        if (entry.follow === true) {
          problems.push(`suite ${suite.id} follows ${entry.id ?? entry.caseUuid}; export of following suites is not available yet`);
          continue;
        }
        walkCase(entry.revisionId, `suite ${suite.id} entry ${entry.id ?? entry.caseUuid}`);
      }
      emit("suite", suite);
      continue;
    }
    if (root.kind === "case") {
      walkCase(root.revisionId, "case");
      continue;
    }
    if (root.kind === "block") {
      walkBlock({ uuid: "", revisionId: root.revisionId }, "selection", 1);
      continue;
    }
    if (seen.has(root.revisionId)) continue;
    const dataset = sources.readDataset(root.revisionId);
    if (dataset === null) {
      problems.push(`table revision ${root.revisionId} is not available to export`);
      continue;
    }
    seen.add(root.revisionId);
    emit("dataset", dataset);
  }

  return {
    roots,
    entities,
    assets,
    problems,
    credentials: [...credentials].sort(),
  };
}

export interface GraphSummary {
  readonly roots: readonly { kind: EntityKind; id: string }[];
  readonly counts: Record<EntityKind, number>;
  readonly assets: number;
  /** PKG-01: before any bytes are written, what the recipient will receive. */
  readonly estimatedBytes: number;
  readonly unresolved: readonly string[];
  /** PKG-02: a case with no executable step cannot be run by the recipient. */
  readonly manualOnly: readonly string[];
}

/** PKG-01: the review a person reads before deciding to share anything. */
export function describeGraph(graph: PackageGraph, assetBytes = 0): GraphSummary {
  const counts: Record<EntityKind, number> = { case: 0, block: 0, dataset: 0, suite: 0 };
  const manualOnly: string[] = [];
  let estimatedBytes = assetBytes;

  for (const entity of graph.entities) {
    counts[entity.kind] += 1;
    estimatedBytes += JSON.stringify(entity.definition).length;
    if (entity.kind === "case") {
      const steps = stepsOf(entity.definition);
      if (steps.length > 0 && steps.every((step) => step.kind === "manual")) {
        manualOnly.push(entity.id);
      }
    }
  }

  const rootIds = graph.roots.map((root) => {
    const found = graph.entities.find((entity) => entity.revisionId === root.revisionId);
    return { kind: root.kind, id: found?.id ?? root.revisionId };
  });

  return {
    roots: rootIds,
    counts,
    assets: graph.assets.length,
    estimatedBytes,
    unresolved: graph.problems,
    manualOnly,
  };
}
