import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  graphFor,
  importGraph,
  readGraphPackage,
  reviewGraph,
  runSuite,
  WorkspaceStore,
  writeGraphPackage,
  commitPackageImport,
  openImport,
  readDefinitionWorkbook,
  reviewImport,
  runCase,
  writeDefinitionWorkbook,
  type ImportSession,
  type PackageDecisions,
  type AssetSource,
} from "@atomy/backend";
import {
  defaultCheckpoint,
  freezePlan,
  planSuite,
  selectedRows,
  type BlockDefinition,
  type CaseDefinition,
  type DatasetDefinition,
  type SuiteDefinition,
} from "@atomy/core";
import { PRACTICE_ACCOUNT, VITE_URL } from "../support/practice.js";

let root: string;
let author: WorkspaceStore;
let authorWorkspace: string;
let reviewer: WorkspaceStore;
let reviewerWorkspace: string;

const noAssets: AssetSource = { readAsset: () => null };

function loginBlock(uuid: string): Omit<BlockDefinition, "revisionId"> {
  return {
    schemaVersion: 1,
    kind: "block",
    uuid,
    id: "BLK-LOGIN",
    name: "Sign in",
    inputs: [
      { name: "username", type: "credential", required: true },
      { name: "password", type: "credential", required: true },
    ],
    steps: [
      { id: "open", kind: "action", enabled: true, action: "goto", value: "/login" },
      {
        id: "user",
        kind: "action",
        enabled: true,
        action: "fill",
        target: { label: "Email" },
        value: "{input: username}",
      },
      {
        id: "secret",
        kind: "action",
        enabled: true,
        action: "fill",
        target: { label: "Password" },
        value: "{input: password}",
      },
      { id: "submit", kind: "action", enabled: true, action: "click", target: { role: "button", name: "Sign in" } },
    ],
  };
}

function customers(uuid: string): Omit<DatasetDefinition, "revisionId"> {
  return {
    schemaVersion: 1,
    kind: "dataset",
    uuid,
    id: "DATA-CUSTOMERS",
    name: "Practice customers",
    columns: [{ name: "name", type: "text", required: true }],
    rows: [
      { id: "ada", values: { name: "Ada Fairweather" } },
      { id: "bruno", values: { name: "Bruno Castellan" } },
    ],
  };
}

function searchCase(
  uuid: string,
  pins: { block: { uuid: string; revisionId: string }; dataset: { uuid: string; revisionId: string } },
): CaseDefinition {
  return {
    schemaVersion: 1,
    kind: "case",
    uuid,
    id: "CUST-001",
    name: "Customer search",
    revisionId: randomUUID(),
    dataset: {
      uuid: pins.dataset.uuid,
      revisionId: pins.dataset.revisionId,
      id: "DATA-CUSTOMERS",
      rows: ["ada", "bruno"],
    },
    sections: [
      {
        id: "main",
        name: "Main",
        steps: [
          {
            id: "login-1",
            kind: "block",
            enabled: true,
            occurrenceId: "login-1",
            blockRef: { uuid: pins.block.uuid, revisionId: pins.block.revisionId, id: "BLK-LOGIN" },
            bindings: {
              username: "{credential: qa.username}",
              password: "{credential: qa.password}",
            },
          },
          { id: "customers", kind: "action", enabled: true, action: "click", target: { role: "button", name: "Customers" } },
          {
            id: "search",
            kind: "action",
            enabled: true,
            action: "fill",
            target: { label: "Search customers" },
            value: "{dataset: name}",
          },
          {
            id: "listed",
            kind: "assert",
            enabled: true,
            property: "visibility",
            operator: "visible",
            target: { role: "button", name: "View {dataset: name}" },
          },
        ],
      },
    ],
  };
}

function seedAuthor(): { suiteRevision: string; caseUuid: string; blockUuid: string } {
  const blockUuid = author.createBlock(authorWorkspace, "BLK-LOGIN", "Sign in");
  const block = author.saveBlock(blockUuid, { ...loginBlock(blockUuid), revisionId: randomUUID() });

  const datasetUuid = author.createDataset(authorWorkspace, "DATA-CUSTOMERS", "Practice customers");
  const dataset = author.saveDataset(datasetUuid, { ...customers(datasetUuid), revisionId: randomUUID() });

  const caseUuid = author.createCase(authorWorkspace, "CUST-001", "Customer search");
  const saved = author.saveSnapshot(
    caseUuid,
    searchCase(caseUuid, {
      block: { uuid: blockUuid, revisionId: block.revisionId },
      dataset: { uuid: datasetUuid, revisionId: dataset.revisionId },
    }),
  );

  const suiteUuid = author.createSuite(authorWorkspace, "SUITE-001", "Nightly");
  const suite: SuiteDefinition = {
    schemaVersion: 1,
    kind: "suite",
    uuid: suiteUuid,
    id: "SUITE-001",
    name: "Nightly",
    revisionId: randomUUID(),
    entries: [{ caseUuid, revisionId: saved.revisionId, id: "CUST-001" }],
  };
  return { suiteRevision: author.saveSuite(suiteUuid, suite).revisionId, caseUuid, blockUuid };
}

test.beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "atomy-graph-e2e-"));
  author = new WorkspaceStore(join(root, "author.sqlite"));
  authorWorkspace = author.createWorkspace("Author").id;
  reviewer = new WorkspaceStore(join(root, "reviewer.sqlite"));
  reviewerWorkspace = reviewer.createWorkspace("Reviewer").id;
});

test.afterEach(() => {
  author.close();
  reviewer.close();
  rmSync(root, { recursive: true, force: true });
});

test("a whole suite crosses to an empty workspace and runs there (ST-15.2, AT-11)", async () => {
  const seeded = seedAuthor();

  const graph = graphFor([{ kind: "suite", revisionId: seeded.suiteRevision }], author.graphSources());
  const pkg = await readGraphPackage(await writeGraphPackage(graph, noAssets));

  const review = reviewGraph(reviewer, reviewerWorkspace, pkg);
  expect(review.entities.map((entry) => entry.outcome)).toEqual(["new", "new", "new", "new"]);

  importGraph(reviewer, reviewerWorkspace, pkg, {
    accept: pkg.entities.map((entity) => entity.definition.revisionId),
  });

  // The landed suite plans and runs against the reviewer's own application.
  const suiteUuid = reviewer.listCases(reviewerWorkspace, { kind: "suite" })[0]!.uuid;
  const planned = planSuite(reviewer.readActiveSuite(suiteUuid)!, reviewer.suiteSources(), {
    baseUrl: VITE_URL,
    environmentLabel: "Practice",
  });
  expect(planned.problems).toEqual([]);
  expect(planned.members).toHaveLength(2);

  const results = await runSuite(planned, {
    credentials: { username: PRACTICE_ACCOUNT.email, password: PRACTICE_ACCOUNT.password },
    headless: true,
    artifactsRoot: join(root, "artifacts"),
  });
  expect(results.map((entry) => entry.record.outcome)).toEqual(["passed", "passed"]);
  expect(JSON.stringify(results[0]!.record.steps)).toContain("Ada Fairweather");
  expect(JSON.stringify(results[1]!.record.steps)).toContain("Bruno Castellan");
});

test("a returned edit upgrades only what was chosen and leaves local consumers alone (ST-15.2)", async () => {
  const seeded = seedAuthor();
  const graph = graphFor([{ kind: "suite", revisionId: seeded.suiteRevision }], author.graphSources());
  const pkg = await readGraphPackage(await writeGraphPackage(graph, noAssets));
  importGraph(reviewer, reviewerWorkspace, pkg, {
    accept: pkg.entities.map((entity) => entity.definition.revisionId),
  });

  // The author now has a second case on the same block, which must not move.
  const otherUuid = author.createCase(authorWorkspace, "CUST-002", "Another journey");
  const blockRevision = author.readActiveBlock(seeded.blockUuid)!.revisionId;
  const datasetRevision = author.readActive(seeded.caseUuid)!.dataset!.revisionId;
  const datasetUuid = author.readActive(seeded.caseUuid)!.dataset!.uuid;
  author.saveSnapshot(otherUuid, {
    ...searchCase(otherUuid, {
      block: { uuid: seeded.blockUuid, revisionId: blockRevision },
      dataset: { uuid: datasetUuid, revisionId: datasetRevision },
    }),
    id: "CUST-002",
    name: "Another journey",
  });

  // The reviewer edits the case and sends it back on its own.
  const reviewerCase = reviewer
    .listCases(reviewerWorkspace, { kind: "case" })
    .find((row) => row.tcid === "CUST-001")!.uuid;
  const edited = reviewer.saveSnapshot(reviewerCase, {
    ...reviewer.readActive(reviewerCase)!,
    name: "Customer search (reviewed)",
  });
  const returning = graphFor([{ kind: "case", revisionId: edited.revisionId }], reviewer.graphSources());
  const returned = await readGraphPackage(await writeGraphPackage(returning, noAssets));

  const back = reviewGraph(author, authorWorkspace, returned);
  const changed = back.entities.find((entry) => entry.id === "CUST-001")!;
  expect(changed.outcome).toBe("changed");
  expect(changed.changes.map((change) => change.field)).toContain("Case.name");
  // IMP-06: the review names every entity the decision touches.
  expect(back.affected).toEqual(["CUST-001"]);
  // The block and the table come back unchanged, so they are identical, not changes.
  expect(back.entities.filter((entry) => entry.outcome === "identical")).toHaveLength(2);

  importGraph(author, authorWorkspace, returned, { accept: [edited.revisionId] });

  expect(author.readActive(seeded.caseUuid)?.name).toBe("Customer search (reviewed)");
  // CUST-002 kept its own revision and still pins the same block.
  expect(author.readActive(otherUuid)?.name).toBe("Another journey");
  expect(author.readActive(otherUuid)?.sections[0]?.steps[0]?.blockRef?.revisionId).toBe(blockRevision);
  expect(author.history(seeded.blockUuid)).toHaveLength(1);
});

test("a choice that would dangle is refused before anything is written (IMP-04)", async () => {
  const seeded = seedAuthor();
  const graph = graphFor([{ kind: "suite", revisionId: seeded.suiteRevision }], author.graphSources());
  const pkg = await readGraphPackage(await writeGraphPackage(graph, noAssets));

  // Accepting only the suite would leave it pointing at a case that is not here.
  const suiteRevision = pkg.entities.find((entity) => entity.kind === "suite")!.definition.revisionId;
  expect(() =>
    importGraph(reviewer, reviewerWorkspace, pkg, { accept: [suiteRevision] }),
  ).toThrow(/dangling revision/);

  // Nothing was written, so there is nothing to plan against either.
  expect(reviewer.listCases(reviewerWorkspace, { kind: "suite" })).toEqual([]);
  expect(reviewer.listCases(reviewerWorkspace, { kind: "case" })).toEqual([]);

  // Accepting the case as well makes the same choice land cleanly.
  const caseRevision = pkg.entities.find((entity) => entity.kind === "case")!.definition.revisionId;
  const needed = pkg.entities
    .filter((entity) => entity.kind !== "suite")
    .map((entity) => entity.definition.revisionId);
  importGraph(reviewer, reviewerWorkspace, pkg, { accept: [...needed, suiteRevision] });

  const landedSuite = reviewer.listCases(reviewerWorkspace, { kind: "suite" })[0]!.uuid;
  const planned = planSuite(reviewer.readActiveSuite(landedSuite)!, reviewer.suiteSources(), {
    baseUrl: VITE_URL,
  });
  expect(planned.problems).toEqual([]);
  expect(caseRevision).not.toBe("");
});

test("cancelling a review launches no target and writes nothing (IMP-04)", async () => {
  const seeded = seedAuthor();
  const graph = graphFor([{ kind: "suite", revisionId: seeded.suiteRevision }], author.graphSources());
  const pkg = await readGraphPackage(await writeGraphPackage(graph, noAssets));

  // Reviewing is a pure read: it may not write, and it may not open a browser.
  const before = reviewer.listCases(reviewerWorkspace, { kind: "case" }).length;
  const review = reviewGraph(reviewer, reviewerWorkspace, pkg);
  expect(review.entities).toHaveLength(4);
  expect(reviewer.listCases(reviewerWorkspace, { kind: "case" })).toHaveLength(before);
  expect(reviewer.listCases(reviewerWorkspace, { kind: "block" })).toHaveLength(0);
  expect(reviewer.listCases(reviewerWorkspace, { kind: "dataset" })).toHaveLength(0);
  expect(reviewer.listCases(reviewerWorkspace, { kind: "suite" })).toHaveLength(0);
});

test("a workspace reopened after each failure shows the original or the whole import (AT-14)", async () => {
  const seeded = seedAuthor();
  const graph = graphFor([{ kind: "suite", revisionId: seeded.suiteRevision }], author.graphSources());
  const pkg = await readGraphPackage(await writeGraphPackage(graph, noAssets));
  const file = join(root, "reviewer.sqlite");
  const accept = pkg.entities.map((entity) => entity.definition.revisionId);

  const reopened = (): { cases: number; blocks: number; suites: number } => {
    reviewer.close();
    reviewer = new WorkspaceStore(file);
    return {
      cases: reviewer.listCases(reviewerWorkspace, { kind: "case" }).length,
      blocks: reviewer.listCases(reviewerWorkspace, { kind: "block" }).length,
      suites: reviewer.listCases(reviewerWorkspace, { kind: "suite" }).length,
    };
  };

  const empty = { cases: 0, blocks: 0, suites: 0 };
  expect(reopened()).toEqual(empty);

  // 1. A cancelled preview writes nothing.
  reviewGraph(reviewer, reviewerWorkspace, pkg);
  expect(reopened()).toEqual(empty);

  // 2. A package whose block payload was removed never reaches the workspace.
  const withoutBlock = { ...pkg, entities: pkg.entities.filter((entity) => entity.kind !== "block") };
  expect(() =>
    importGraph(reviewer, reviewerWorkspace, withoutBlock, { accept }),
  ).toThrow();
  expect(reopened()).toEqual(empty);

  // 3. A commit that fails part way leaves nothing behind.
  const broken = {
    ...pkg,
    entities: [
      ...pkg.entities,
      {
        kind: "case" as const,
        definition: {
          ...(pkg.entities.find((entity) => entity.kind === "case")!.definition as CaseDefinition),
          name: "A clashing second case",
        },
      },
    ],
  };
  expect(() =>
    importGraph(reviewer, reviewerWorkspace, broken, {
      accept: broken.entities.map((entity) => entity.definition.revisionId),
    }),
  ).toThrow();
  expect(reopened()).toEqual(empty);

  // 4. The whole import, or none of it.
  importGraph(reviewer, reviewerWorkspace, pkg, { accept });
  expect(reopened()).toEqual({ cases: 1, blocks: 1, suites: 1 });
});

type Format = "workbook" | "zip";

async function send(from: WorkspaceStore, workspaceId: string, format: Format): Promise<Buffer> {
  if (format === "workbook") return writeDefinitionWorkbook(from, workspaceId);
  const graph = graphFor(from.libraryRoots(workspaceId), from.graphSources());
  return writeGraphPackage(graph, noAssets, {
    history: from.exportHistory(graph.entities.map((entity) => entity.revisionId)),
  });
}

async function receive(to: WorkspaceStore, workspaceId: string, format: Format, bytes: Buffer) {
  if (format === "zip") return openImport(to, workspaceId, await readGraphPackage(bytes));
  const reading = await readDefinitionWorkbook(bytes);
  if (!reading.ok) throw new Error(reading.problems.map((problem) => problem.reason).join("; "));
  return openImport(to, workspaceId, reading.graph, reading.placement);
}

function commit(to: WorkspaceStore, workspaceId: string, session: ImportSession, decisions: PackageDecisions = {}) {
  const view = reviewImport(to, workspaceId, session, decisions);
  return commitPackageImport(to, workspaceId, session, decisions, view.basis);
}

const heading = (id: string, name: string) => ({
  id, kind: "assert" as const, enabled: true, property: "visibility" as const, operator: "visible" as const,
  target: { role: "heading", name },
});

function editSteps(store: WorkspaceStore, uuid: string, edit: (steps: Steps) => Steps, extra: Partial<CaseDefinition> = {}): string {
  const current = store.readActive(uuid)!;
  return store.saveSnapshot(uuid, {
    ...current, ...extra, revisionId: randomUUID(),
    sections: [{ ...current.sections[0]!, steps: edit(current.sections[0]!.steps) }],
  }).revisionId;
}

type Steps = CaseDefinition["sections"][number]["steps"];

for (const [out, back] of [["workbook", "zip"], ["zip", "workbook"]] as const) {
  test(`${out} out and ${back} back reach the same decisions and combined graph (ST-18.2, MVP-20)`, async () => {
    const blockUuid = author.createBlock(authorWorkspace, "BLK-LOGIN", "Sign in");
    const block = author.saveBlock(blockUuid, { ...loginBlock(blockUuid), revisionId: randomUUID() });
    const datasetUuid = author.createDataset(authorWorkspace, "DATA-CUSTOMERS", "Practice customers");
    const dataset = author.saveDataset(datasetUuid, { ...customers(datasetUuid), revisionId: randomUUID() });
    const create = (tcid: string): string => {
      const uuid = author.createCase(authorWorkspace, tcid, tcid);
      const seeded = searchCase(uuid, {
        block: { uuid: blockUuid, revisionId: block.revisionId },
        dataset: { uuid: datasetUuid, revisionId: dataset.revisionId },
      });
      author.saveSnapshot(uuid, {
        ...seeded, id: tcid, name: tcid,
        dataset: { ...seeded.dataset!, rows: ["ada"] },
        sections: [{ ...seeded.sections[0]!, steps: seeded.sections[0]!.steps.map((step) =>
          step.blockRef === undefined ? step : { ...step, blockRef: { ...step.blockRef, follow: "latest" as const } }) }],
      });
      return uuid;
    };
    const first = create("CUST-001");
    const second = create("CUST-002");
    commit(reviewer, reviewerWorkspace,
      await receive(reviewer, reviewerWorkspace, out, await send(author, authorWorkspace, out)));
    const older = await send(reviewer, reviewerWorkspace, back);

    const mine = editSteps(author, first, (steps) => [
      ...steps, { id: "shot", kind: "screenshot", enabled: true, caption: "Filtered list",
        checkpoint: {
          ...defaultCheckpoint("shot", "Filtered list"),
          viewport: { width: 1280, height: 720 },
          recordedScroll: { x: 0, y: 0 },
          landmarks: [{ target: { role: "heading", name: "Customers" }, bounds: { x: 40, y: 220, width: 220, height: 40 },
            visibility: "full", containers: [], fixed: false, required: true, removed: false }],
        } },
    ]);
    const theirs = editSteps(reviewer, first, (steps) => [...steps, heading("check", "Customers")]);
    const theirBlock = reviewer.saveBlock(blockUuid, {
      ...reviewer.readActiveBlock(blockUuid)!, name: "Sign in and land", revisionId: randomUUID(),
    });
    const theirDataset = reviewer.saveDataset(datasetUuid, {
      ...reviewer.readDatasetRevision(dataset.revisionId)!, name: "Customers, renamed", revisionId: randomUUID(),
    });
    const current = reviewer.readActive(second)!;
    const theirSecond = editSteps(reviewer, second, (steps) => steps, {
      dataset: { ...current.dataset!, revisionId: theirDataset.revisionId },
    });
    const returned = await send(reviewer, reviewerWorkspace, back);

    const session = await receive(author, authorWorkspace, back, returned);
    const open = reviewImport(author, authorWorkspace, session);
    expect(Object.fromEntries(open.items.filter((item) => item.outcome !== "unchanged")
      .map((item) => [`${item.id} ${item.revisionId}`, item.outcome]))).toEqual({
      [`CUST-001 ${theirs}`]: "both-edited",
      [`CUST-002 ${theirSecond}`]: "update",
      [`BLK-LOGIN ${theirBlock.revisionId}`]: "update",
      [`DATA-CUSTOMERS ${theirDataset.revisionId}`]: "update",
    });

    const untouched = () => JSON.stringify(author.importBasis(authorWorkspace));
    const before = untouched();
    const decisions: PackageDecisions = {
      [theirs]: { choice: "combine" },
      [theirBlock.revisionId]: { choice: "use-incoming" },
      [theirDataset.revisionId]: { choice: "use-incoming" },
    };
    reviewImport(author, authorWorkspace, session, decisions);
    expect(untouched()).toBe(before);

    const stale = reviewImport(author, authorWorkspace, session, decisions);
    author.saveDraft(second, "{}", author.readActive(second)!.revisionId);
    expect(() => commitPackageImport(author, authorWorkspace, session, decisions, stale.basis)).toThrow("changed");
    expect(author.readActive(first)!.revisionId).toBe(mine);

    const pending = reviewImport(author, authorWorkspace, session, decisions);
    const order = pending.items.find((item) => item.revisionId === theirs)!.combination!.changes
      .find((change) => change.type === "order")!;
    const checkFirst = [...order.options!.map((option) => option.id)]
      .sort((left, right) => Number(right.includes("check")) - Number(left.includes("check")));
    decisions[theirs] = { choice: "combine", combine: { [order.key]: { order: checkFirst } } };
    commit(author, authorWorkspace, session, decisions);

    const combined = author.readActive(first)!;
    expect(combined.sections[0]!.steps.slice(-2).map((step) => step.id)).toEqual(["check", "shot"]);
    expect(author.lineage(combined.revisionId)!.parentRevisionIds).toEqual([mine, theirs]);
    expect(author.readActive(second)!.revisionId).toBe(theirSecond);
    expect(author.readActiveBlock(blockUuid)!.revisionId).toBe(theirBlock.revisionId);
    expect(author.readDatasetRevision(theirDataset.revisionId)!.name).toBe("Customers, renamed");
    expect(author.readDatasetRevision(dataset.revisionId)!.name).toBe("Practice customers");

    for (const repeated of [returned, older]) {
      const again = await receive(author, authorWorkspace, back, repeated);
      expect(commit(author, authorWorkspace, again).landed).toEqual([]);
    }

    const [row] = selectedRows(combined.dataset, author.datasetFor(combined));
    const record = await runCase(
      freezePlan(combined, {
        baseUrl: VITE_URL, environmentLabel: "Practice", resolveBlock: author.blockResolver(), row: row!,
      }),
      {
        credentials: { username: PRACTICE_ACCOUNT.email, password: PRACTICE_ACCOUNT.password },
        headless: true,
        artifactsRoot: join(root, "artifacts"),
      },
    );
    expect(record.outcome, JSON.stringify(record)).toBe("passed");
    for (const stepId of ["check", "shot"]) {
      expect(record.steps.filter((step) => step.stepId === stepId)).toHaveLength(1);
    }
  });
}
