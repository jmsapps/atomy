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
  type AssetSource,
} from "@atomy/backend";
import {
  planSuite,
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
