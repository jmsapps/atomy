import { createHash } from "node:crypto";
import {
  collectGraph,
  ENVIRONMENT_SITE,
  stepsIn,
  type BundleContents,
  type BundleItemName,
  type DatasetDefinition,
  type EnvironmentFields,
  type GraphRoot,
  type PackageGraph,
} from "@atomy/core";
import { reviewPackage, writeGraphPackage, type AssetSource } from "./graph-package.js";
import { portableTranslation, translated } from "./portable-identity.js";
import type { WorkspaceStore } from "./workspace-store.js";

export interface BundleSource {
  readonly store: WorkspaceStore;
  readonly workspaceId: string;
  readonly assets: AssetSource;
  readonly secrets: readonly string[];
}

export function projectBasis(store: WorkspaceStore, workspaceId: string): string {
  return createHash("sha256").update(JSON.stringify(store.importBasis(workspaceId))).digest("hex");
}

function projectGraph(store: WorkspaceStore, workspaceId: string): PackageGraph {
  const library = store.libraryRoots(workspaceId);
  const collected = collectGraph(library, store.graphSources());
  const listed = new Set(library.map((root) => root.revisionId));
  const alsoActive = collected.entities
    .filter((entity) => !listed.has(entity.revisionId) && store.getCase(entity.uuid)?.activeRevisionId === entity.revisionId)
    .map(({ kind, revisionId }): GraphRoot => ({ kind, revisionId }));
  return { ...collected, roots: [...library, ...alsoActive] };
}

const named = ({ id, name }: BundleItemName): BundleItemName => ({ id, name });

function sitesIn(graph: PackageGraph): readonly string[] {
  const sites = new Set<string>();
  for (const { definition } of graph.entities) {
    if (definition.kind === "suite" || definition.kind === "dataset") continue;
    for (const step of stepsIn(definition)) {
      if (step.action === "goto" && URL.canParse(step.value ?? "")) sites.add(new URL(step.value!).origin);
    }
    if (definition.kind === "case") {
      for (const { site } of definition.credentials ?? []) if (site !== ENVIRONMENT_SITE) sites.add(site);
    }
  }
  return [...sites].sort();
}

function testDataIn(graph: PackageGraph): BundleContents["testData"] {
  const tables = graph.entities.flatMap(({ definition }): BundleContents["testData"] =>
    definition.kind === "dataset" ? [{ name: definition.name, rows: rowsOf(definition) }] : [],
  );
  const typed = graph.entities.flatMap(({ definition }) =>
    definition.kind === "case" || definition.kind === "block"
      ? stepsIn(definition).flatMap((step) =>
          (step.action === "fill" || step.action === "select") && step.value !== undefined && !/\{(credential|input|dataset|data):/.test(step.value)
            ? [step.value]
            : [],
        )
      : [],
  );
  const values = [...new Set(typed)].sort();
  return values.length === 0 ? tables : [...tables, { name: "Values typed in steps", rows: values }];
}

export function rowsOf(dataset: DatasetDefinition): readonly string[] {
  return dataset.rows.map((row) => dataset.columns.map((column) => row.values[column.name] ?? "").join(" · "));
}

function excludedFrom(store: WorkspaceStore, workspaceId: string): readonly string[] {
  const drafts = new Set(store.listDrafts(workspaceId).map((draft) => draft.caseUuid));
  return (["case", "block"] as const).flatMap((kind) =>
    store.listCases(workspaceId, { kind }).flatMap((row) => {
      if (row.activeRevisionId === null) return [`${row.name} has never been saved, so it stays here.`];
      return drafts.has(row.uuid) ? [`${row.name} has unsaved edits. The saved version is included.`] : [];
    }),
  );
}

function environmentsIn(store: WorkspaceStore, workspaceId: string): readonly EnvironmentFields[] {
  return store
    .listEnvironments(workspaceId)
    .filter(({ archived }) => !archived)
    .map(({ name, baseUrl, sites }) => ({ name, baseUrl, sites }));
}

function archiveName(projectName: string): string {
  const safe = projectName.replace(/[\u0000-\u001f<>:"/\\|?*]+/g, " ").replace(/\s+/g, " ").replace(/[. ]+$/, "").trim();
  return `${safe === "" ? "Atomy project" : safe}.atomy`;
}

function inspect({ store, workspaceId, assets, secrets }: BundleSource) {
  const graph = projectGraph(store, workspaceId);
  const review = reviewPackage(graph, assets, secrets);
  const published = (kind: "case" | "block"): readonly BundleItemName[] =>
    graph.entities.filter((entity) => entity.kind === kind && graph.roots.some((root) => root.revisionId === entity.revisionId))
      .map((entity) => named(entity.definition));
  const project = store.listWorkspaces().find((workspace) => workspace.id === workspaceId);
  const contents: BundleContents = {
    fileName: archiveName(project?.name ?? ""),
    basis: projectBasis(store, workspaceId),
    cases: published("case"),
    blocks: published("block"),
    environments: environmentsIn(store, workspaceId),
    sites: sitesIn(graph),
    testData: testDataIn(graph),
    excluded: excludedFrom(store, workspaceId),
    problems: [...review.unresolved, ...review.sensitive].map((problem) => problem.replace(/ revision [0-9a-f-]{36}/g, "")),
  };
  return { graph, contents };
}

export function bundleContents(source: BundleSource): BundleContents {
  return inspect(source).contents;
}

export async function writeProjectBundle(source: BundleSource, basis: string): Promise<{ readonly name: string; readonly bytes: Buffer }> {
  const { store, workspaceId, assets, secrets } = source;
  const { graph, contents } = inspect(source);
  if (contents.basis !== basis) throw new Error("The project changed since you opened this page. Open the export again.");
  if (graph.roots.length === 0) throw new Error("Save a case or block before exporting this project.");

  const translation = portableTranslation(store, workspaceId);
  const portable = (id: string): string => translation.ids.get(id) ?? id;
  const groupNames = store
    .collectionCases(workspaceId)
    .flatMap((member) =>
      member.activeRevisionId === null || member.groupId === null
        ? []
        : [[portable(member.activeRevisionId), member.groupName] as const],
    );

  const bytes = await writeGraphPackage(translated(graph, translation), assets, {
    echoes: secrets,
    history: translated(store.exportHistory(graph.entities.map((entity) => entity.revisionId)), translation),
    groups: new Map(groupNames),
    environments: contents.environments,
  });
  return { name: contents.fileName, bytes };
}
