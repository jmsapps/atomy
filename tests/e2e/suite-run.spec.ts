import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { concurrencyOf, planSuite, validateSuite, type CaseDefinition, type DatasetDefinition, type SuiteDefinition } from "@atomy/core";
import { runSuite, WorkspaceStore } from "@atomy/backend";
import { PRACTICE_ACCOUNT, VITE_URL } from "../support/practice.js";

const TARGETS = [
  { name: "Vite React", url: VITE_URL },
] as const;

let root: string;
let store: WorkspaceStore;
let workspace: string;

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

const SIGN_IN = [
  { id: "open", kind: "action" as const, enabled: true, action: "goto" as const, value: "/login" },
  {
    id: "user",
    kind: "action" as const,
    enabled: true,
    action: "fill" as const,
    target: { label: "Email" },
    value: "{credential: qa.username}",
  },
  {
    id: "secret",
    kind: "action" as const,
    enabled: true,
    action: "fill" as const,
    target: { label: "Password" },
    value: "{credential: qa.password}",
  },
  { id: "submit", kind: "action" as const, enabled: true, action: "click" as const, target: { role: "button", name: "Sign in" } },
];

/** Two sections, so the suite can run only the second one diagnostically. */
function sectionedCase(uuid: string): CaseDefinition {
  return {
    schemaVersion: 1,
    kind: "case",
    uuid,
    id: "LOGIN-001",
    name: "Successful login",
    revisionId: randomUUID(),
    sections: [
      { id: "credentials", name: "Enter credentials", steps: SIGN_IN },
      {
        id: "verify",
        name: "Verify",
        steps: [
          {
            id: "dashboard",
            kind: "assert",
            enabled: true,
            property: "visibility",
            operator: "visible",
            target: { role: "heading", name: "Dashboard" },
          },
        ],
      },
    ],
  };
}

function manualCase(uuid: string): CaseDefinition {
  return {
    schemaVersion: 1,
    kind: "case",
    uuid,
    id: "MANUAL-001",
    name: "Reviewed by hand",
    revisionId: randomUUID(),
    sections: [
      {
        id: "main",
        name: "Main",
        steps: [
          { id: "by-hand", kind: "manual", enabled: true, description: "Check the invoice by hand." },
        ],
      },
    ],
  };
}

/** Signs in, opens Customers, searches for the row's name and captures it. */
function rowCase(uuid: string, dataset: { uuid: string; revisionId: string }): CaseDefinition {
  return {
    schemaVersion: 1,
    kind: "case",
    uuid,
    id: "CUST-001",
    name: "Customer search",
    revisionId: randomUUID(),
    dataset: { uuid: dataset.uuid, revisionId: dataset.revisionId, id: "DATA-CUSTOMERS", rows: ["ada", "bruno"] },
    sections: [
      {
        id: "main",
        name: "Main",
        steps: [
          ...SIGN_IN,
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
          {
            id: "evidence",
            kind: "screenshot",
            enabled: true,
            caption: "the filtered list",
            checkpoint: {
              id: "shot-1",
              caption: "the filtered list",
              viewport: { width: 1280, height: 720 },
              recordedScroll: { x: 0, y: 0 },
              landmarks: [],
              required: [],
              masks: [],
              echoes: [],
            },
          },
        ],
      },
    ],
  };
}

test.beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "atomy-suite-"));
  store = new WorkspaceStore(join(root, "workspace.sqlite"));
  workspace = store.createWorkspace("Suites").id;
});

test.afterEach(() => {
  store.close();
  rmSync(root, { recursive: true, force: true });
});

for (const target of TARGETS) {
  test(`${target.name} runs a suite of a section, a manual case and two rows (ST-14.4, AT-15)`, async () => {
    const datasetUuid = store.createDataset(workspace, "DATA-CUSTOMERS", "Practice customers");
    const dataset = store.saveDataset(datasetUuid, { ...customers(datasetUuid), revisionId: randomUUID() });

    const sectioned = store.createCase(workspace, "LOGIN-001", "Successful login");
    const sectionedRevision = store.saveSnapshot(sectioned, sectionedCase(sectioned));
    const manual = store.createCase(workspace, "MANUAL-001", "Reviewed by hand");
    const manualRevision = store.saveSnapshot(manual, manualCase(manual));
    const rows = store.createCase(workspace, "CUST-001", "Customer search");
    const rowsRevision = store.saveSnapshot(
      rows,
      rowCase(rows, { uuid: datasetUuid, revisionId: dataset.revisionId }),
    );

    const suiteUuid = store.createSuite(workspace, "SUITE-001", "Nightly");
    const suite: SuiteDefinition = {
      schemaVersion: 1,
      kind: "suite",
      uuid: suiteUuid,
      id: "SUITE-001",
      name: "Nightly",
      revisionId: randomUUID(),
      entries: [
        // EDIT-04: only the second section, so this member is diagnostic.
        { caseUuid: sectioned, revisionId: sectionedRevision.revisionId, id: "LOGIN-001", range: { sectionId: "verify" } },
        { caseUuid: manual, revisionId: manualRevision.revisionId, id: "MANUAL-001" },
        { caseUuid: rows, revisionId: rowsRevision.revisionId, id: "CUST-001" },
      ],
    };
    expect(validateSuite(suite)).toEqual([]);
    store.saveSuite(suiteUuid, suite);

    // --- RUN-02: discovery registers one run per case and row ----------------
    const planned = planSuite(store.readActiveSuite(suiteUuid)!, store.suiteSources(), {
      baseUrl: target.url,
      environmentLabel: "Practice",
    });
    expect(planned.problems).toEqual([]);
    expect(planned.members.map((member) => `${member.tcid}${member.plan.datasetRowId ?? ""}`)).toEqual([
      "LOGIN-001",
      "MANUAL-001",
      "CUST-001ada",
      "CUST-001bruno",
    ]);

    const artifacts = join(root, "artifacts");
    const results = await runSuite(planned, {
      credentials: { username: PRACTICE_ACCOUNT.email, password: PRACTICE_ACCOUNT.password },
      headless: true,
      artifactsRoot: artifacts,
    });
    expect(results).toHaveLength(4);

    const byKey = new Map(
      results.map((entry) => [`${entry.member.tcid}${entry.member.plan.datasetRowId ?? ""}`, entry]),
    );

    // --- RUN-05: a diagnostic range and a manual case cannot earn a pass -----
    const diagnostic = byKey.get("LOGIN-001")!;
    expect(diagnostic.member.plan.diagnostic).toBe(true);
    expect(diagnostic.record.outcome).not.toBe("passed");

    const byHand = byKey.get("MANUAL-001")!;
    expect(byHand.record.outcome).not.toBe("passed");
    expect(byHand.record.steps.every((step) => step.status !== "passed")).toBe(true);

    // --- the two rows each pass, on their own values ------------------------
    const ada = byKey.get("CUST-001ada")!;
    const bruno = byKey.get("CUST-001bruno")!;
    expect(ada.record.outcome).toBe("passed");
    expect(bruno.record.outcome).toBe("passed");
    expect(JSON.stringify(ada.record.steps)).toContain("Ada Fairweather");
    expect(JSON.stringify(ada.record.steps)).not.toContain("Bruno Castellan");
    expect(JSON.stringify(bruno.record.steps)).toContain("Bruno Castellan");
    expect(JSON.stringify(bruno.record.steps)).not.toContain("Ada Fairweather");

    // --- RUN-03: isolated contexts, so no row inherits another's session ----
    expect(ada.record.runId).not.toBe(bruno.record.runId);
    for (const entry of [ada, bruno]) {
      // Each row signed in for itself: its own run opened the login page first.
      expect(entry.record.steps[0]?.stepId).toBe("open");
      expect(entry.record.steps[0]?.status).toBe("passed");
    }

    // --- DATA-04: evidence paths stay distinct ------------------------------
    const adaShot = ada.record.steps.find((step) => step.stepId === "evidence")?.evidencePath;
    const brunoShot = bruno.record.steps.find((step) => step.stepId === "evidence")?.evidencePath;
    expect(adaShot).toBeTruthy();
    expect(brunoShot).toBeTruthy();
    expect(adaShot).not.toBe(brunoShot);
    // Folder names are slugs, so they are safe on every filesystem.
    expect(adaShot).toContain(join("suite-001", "cust-001", "ada"));
    expect(brunoShot).toContain(join("suite-001", "cust-001", "bruno"));
    expect(existsSync(adaShot!)).toBe(true);
    expect(existsSync(brunoShot!)).toBe(true);

    // Every member wrote under its own case folder and nowhere else.
    expect(readdirSync(join(artifacts, "suite-001")).sort()).toEqual(["cust-001"]);
    expect(readdirSync(join(artifacts, "suite-001", "cust-001")).sort()).toEqual(["ada", "bruno"]);
  });
}

test("parallel execution is opt-in and refuses shared data (ST-14.5, RUN-03)", async () => {
  const datasetUuid = store.createDataset(workspace, "DATA-CUSTOMERS", "Practice customers");
  const dataset = store.saveDataset(datasetUuid, { ...customers(datasetUuid), revisionId: randomUUID() });

  const rows = store.createCase(workspace, "CUST-001", "Customer search");
  const rowsRevision = store.saveSnapshot(
    rows,
    rowCase(rows, { uuid: datasetUuid, revisionId: dataset.revisionId }),
  );
  const manual = store.createCase(workspace, "MANUAL-001", "Reviewed by hand");
  const manualRevision = store.saveSnapshot(manual, manualCase(manual));

  const suiteUuid = store.createSuite(workspace, "SUITE-004", "Disjoint rows");
  const base = {
    schemaVersion: 1 as const,
    kind: "suite" as const,
    uuid: suiteUuid,
    id: "SUITE-004",
    name: "Disjoint rows",
    revisionId: randomUUID(),
  };

  // --- serial by default, however independent the entries say they are -------
  const serialOnly: SuiteDefinition = {
    ...base,
    entries: [
      { caseUuid: rows, revisionId: rowsRevision.revisionId, id: "CUST-001", independent: true },
      // Left undeclared on purpose: this one always runs on its own.
      { caseUuid: manual, revisionId: manualRevision.revisionId, id: "MANUAL-001" },
    ],
  };
  store.saveSuite(suiteUuid, serialOnly);
  const planned = planSuite(store.readActiveSuite(suiteUuid)!, store.suiteSources(), {
    baseUrl: VITE_URL,
  });
  const byDefault = concurrencyOf(planned, serialOnly);
  expect(byDefault.parallel).toEqual([]);
  expect(byDefault.serial).toHaveLength(3);

  // --- opted in, the disjoint rows run together ------------------------------
  const optedIn: SuiteDefinition = { ...serialOnly, parallel: { workers: 2 } };
  const opened = concurrencyOf(planned, optedIn);
  expect(opened.refusals).toEqual([]);
  expect(opened.parallel.map((member) => member.plan.datasetRowId).sort()).toEqual(["ada", "bruno"]);
  expect(opened.serial.map((member) => member.tcid)).toEqual(["MANUAL-001"]);

  // --- an entry that does not declare independence stays serial --------------
  const undeclared: SuiteDefinition = {
    ...optedIn,
    entries: optedIn.entries.map((entry) => {
      const { independent: _declared, ...rest } = entry;
      return rest;
    }),
  };
  expect(concurrencyOf(planned, undeclared).parallel).toEqual([]);
  expect(concurrencyOf(planned, undeclared).serial).toHaveLength(3);

  // --- two cases over the same row are refused and run on their own ----------
  const sameRow = store.createCase(workspace, "CUST-002", "Second customer search");
  const sameRowRevision = store.saveSnapshot(sameRow, {
    ...rowCase(sameRow, { uuid: datasetUuid, revisionId: dataset.revisionId }),
    id: "CUST-002",
    dataset: { uuid: datasetUuid, revisionId: dataset.revisionId, id: "DATA-CUSTOMERS", rows: ["ada"] },
  });
  const shared: SuiteDefinition = {
    ...base,
    parallel: { workers: 2 },
    entries: [
      { caseUuid: rows, revisionId: rowsRevision.revisionId, id: "CUST-001", independent: true },
      { caseUuid: sameRow, revisionId: sameRowRevision.revisionId, id: "CUST-002", independent: true },
    ],
  };
  store.saveSuite(suiteUuid, shared, {
    expectedActiveRevisionId: store.getCase(suiteUuid)!.activeRevisionId,
  });
  const sharedPlan = planSuite(store.readActiveSuite(suiteUuid)!, store.suiteSources(), {
    baseUrl: VITE_URL,
  });
  const guarded = concurrencyOf(sharedPlan, shared);

  expect(guarded.refusals.map((problem) => problem.reason)).toEqual([
    "CUST-001 shares dataset row ada with another case, so it runs on its own",
    "CUST-002 shares dataset row ada with another case, so it runs on its own",
  ]);
  // Only the row nobody else touches is left in the parallel lane.
  expect(guarded.parallel.map((member) => member.plan.datasetRowId)).toEqual(["bruno"]);
  expect(guarded.serial).toHaveLength(2);
});

test(`${TARGETS[0].name} runs disjoint rows in parallel without crossing them (ST-14.5)`, async () => {
  const datasetUuid = store.createDataset(workspace, "DATA-CUSTOMERS", "Practice customers");
  const dataset = store.saveDataset(datasetUuid, { ...customers(datasetUuid), revisionId: randomUUID() });
  const rows = store.createCase(workspace, "CUST-001", "Customer search");
  const rowsRevision = store.saveSnapshot(
    rows,
    rowCase(rows, { uuid: datasetUuid, revisionId: dataset.revisionId }),
  );

  const suiteUuid = store.createSuite(workspace, "SUITE-005", "Parallel rows");
  const suite: SuiteDefinition = {
    schemaVersion: 1,
    kind: "suite",
    uuid: suiteUuid,
    id: "SUITE-005",
    name: "Parallel rows",
    revisionId: randomUUID(),
    parallel: { workers: 2 },
    entries: [{ caseUuid: rows, revisionId: rowsRevision.revisionId, id: "CUST-001", independent: true }],
  };
  store.saveSuite(suiteUuid, suite);

  const planned = planSuite(store.readActiveSuite(suiteUuid)!, store.suiteSources(), {
    baseUrl: TARGETS[0].url,
    environmentLabel: "Practice",
  });
  const concurrency = concurrencyOf(planned, suite);
  expect(concurrency.parallel).toHaveLength(2);

  const artifacts = join(root, "artifacts");
  const results = await runSuite(planned, {
    credentials: { username: PRACTICE_ACCOUNT.email, password: PRACTICE_ACCOUNT.password },
    headless: true,
    artifactsRoot: artifacts,
    concurrency,
  });

  expect(results).toHaveLength(2);
  expect(results.every((entry) => entry.record.outcome === "passed")).toBe(true);

  const ada = results.find((entry) => entry.member.plan.datasetRowId === "ada")!;
  const bruno = results.find((entry) => entry.member.plan.datasetRowId === "bruno")!;
  // No cross-row state: each run only ever saw its own customer.
  expect(JSON.stringify(ada.record.steps)).not.toContain("Bruno Castellan");
  expect(JSON.stringify(bruno.record.steps)).not.toContain("Ada Fairweather");

  // No duplicate actions: each row signed in exactly once.
  for (const entry of [ada, bruno]) {
    expect(entry.record.steps.filter((step) => step.stepId === "submit")).toHaveLength(1);
  }

  // No artifact overwrite: two files, one per row, both present.
  const adaShot = ada.record.steps.find((step) => step.stepId === "evidence")?.evidencePath;
  const brunoShot = bruno.record.steps.find((step) => step.stepId === "evidence")?.evidencePath;
  expect(adaShot).not.toBe(brunoShot);
  expect(existsSync(adaShot!)).toBe(true);
  expect(existsSync(brunoShot!)).toBe(true);
  expect(readdirSync(join(artifacts, "suite-005", "cust-001")).sort()).toEqual(["ada", "bruno"]);
});

test("cancelling a suite keeps what finished and starts nothing new (RUN-03)", async () => {
  const manual = store.createCase(workspace, "MANUAL-001", "Reviewed by hand");
  const manualRevision = store.saveSnapshot(manual, manualCase(manual));
  const second = store.createCase(workspace, "MANUAL-002", "Also by hand");
  const secondRevision = store.saveSnapshot(second, { ...manualCase(second), id: "MANUAL-002" });

  const suiteUuid = store.createSuite(workspace, "SUITE-006", "Cancelled");
  const suite: SuiteDefinition = {
    schemaVersion: 1,
    kind: "suite",
    uuid: suiteUuid,
    id: "SUITE-006",
    name: "Cancelled",
    revisionId: randomUUID(),
    entries: [
      { caseUuid: manual, revisionId: manualRevision.revisionId, id: "MANUAL-001" },
      { caseUuid: second, revisionId: secondRevision.revisionId, id: "MANUAL-002" },
    ],
  };
  store.saveSuite(suiteUuid, suite);

  const planned = planSuite(store.readActiveSuite(suiteUuid)!, store.suiteSources(), {
    baseUrl: VITE_URL,
  });
  const controller = new AbortController();
  controller.abort();

  const results = await runSuite(planned, { headless: true, signal: controller.signal });
  expect(results).toEqual([]);
});

test("a suite reports a member it cannot plan and runs the rest (RUN-02)", async () => {
  const good = store.createCase(workspace, "MANUAL-001", "Reviewed by hand");
  const goodRevision = store.saveSnapshot(good, manualCase(good));

  const suiteUuid = store.createSuite(workspace, "SUITE-002", "Partly broken");
  const suite: SuiteDefinition = {
    schemaVersion: 1,
    kind: "suite",
    uuid: suiteUuid,
    id: "SUITE-002",
    name: "Partly broken",
    revisionId: randomUUID(),
    entries: [
      { caseUuid: randomUUID(), revisionId: randomUUID(), id: "GONE-001" },
      { caseUuid: good, revisionId: goodRevision.revisionId, id: "MANUAL-001" },
    ],
  };
  store.saveSuite(suiteUuid, suite);

  const planned = planSuite(store.readActiveSuite(suiteUuid)!, store.suiteSources(), {
    baseUrl: VITE_URL,
  });
  expect(planned.problems).toHaveLength(1);
  expect(planned.problems[0]?.reason).toContain("GONE-001 revision");
  expect(planned.members.map((member) => member.tcid)).toEqual(["MANUAL-001"]);
});

test("a suite refuses an entry with no pinned revision and a repeated entry", () => {
  const base = {
    schemaVersion: 1 as const,
    kind: "suite" as const,
    uuid: randomUUID(),
    id: "SUITE-003",
    name: "Broken",
    revisionId: randomUUID(),
  };
  const pinned = randomUUID();

  expect(
    validateSuite({ ...base, entries: [{ caseUuid: randomUUID(), revisionId: "" }] }).map(
      (error) => error.reason,
    ),
  ).toContain("a suite entry must pin a revision");

  expect(
    validateSuite({
      ...base,
      entries: [
        { caseUuid: "a", revisionId: pinned, id: "LOGIN-001" },
        { caseUuid: "a", revisionId: pinned, id: "LOGIN-001" },
      ],
    }).map((error) => error.reason),
  ).toContain("duplicate entry LOGIN-001");

  // The same case twice is fine when the ranges differ.
  expect(
    validateSuite({
      ...base,
      entries: [
        { caseUuid: "a", revisionId: pinned, range: { sectionId: "one" } },
        { caseUuid: "a", revisionId: pinned, range: { sectionId: "two" } },
      ],
    }),
  ).toEqual([]);

  expect(validateSuite({ ...base, entries: [] }).map((error) => error.field)).toContain("entries");
});

test("a following suite freezes the saved case revision at launch (ST-13.1, MVP-29)", async () => {
  const uuid = store.createCase(workspace, "LOGIN-001", "Successful login");
  const first = store.saveSnapshot(uuid, sectionedCase(uuid));
  const suiteUuid = store.createSuite(workspace, "FOLLOW", "Following");
  store.saveSuite(suiteUuid, {
    schemaVersion: 2, kind: "suite", uuid: suiteUuid, id: "FOLLOW", name: "Following", revisionId: randomUUID(),
    entries: [{ caseUuid: uuid, revisionId: first.revisionId, follow: true }],
  });
  const suite = store.readActiveSuite(suiteUuid)!;
  const frozen = planSuite(suite, store.suiteSources(workspace), { baseUrl: VITE_URL });
  const original = store.readActive(uuid)!;
  const changed: CaseDefinition = {
    ...original,
    sections: original.sections.map((section) => ({
      ...section,
      steps: section.steps.map((step) => step.id === "dashboard"
        ? { ...step, target: { role: "heading", name: "Missing heading" } }
        : step),
    })),
  };
  const next = store.saveSnapshot(uuid, changed, { expectedActiveRevisionId: first.revisionId });
  const later = planSuite(suite, store.suiteSources(workspace), { baseUrl: VITE_URL });
  expect(frozen.members[0]?.plan.revisionId).toBe(first.revisionId);
  expect(later.members[0]?.plan.revisionId).toBe(next.revisionId);
  const options = { credentials: { username: PRACTICE_ACCOUNT.email, password: PRACTICE_ACCOUNT.password }, headless: true, artifactsRoot: join(root, "runs"), timeoutMs: 1000 };
  expect((await runSuite(frozen, options))[0]?.record.outcome).toBe("passed");
  expect((await runSuite(later, options))[0]?.record.outcome).toBe("failed");
});
