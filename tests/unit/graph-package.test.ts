import { randomUUID } from "node:crypto";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import JSZip from "jszip";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AssetVault,
  commitPackageImport,
  writeCasePackage,
  confirmMigration,
  stageMigration,
  compareIncoming,
  openImport,
  readDefinitionWorkbook,
  writeDefinitionWorkbook,
  supplyShared,
  reviewImport,
  graphFor,
  payloadPath,
  readGraphPackage,
  importGraph,
  reviewGraph,
  referencedAssets,
  reviewPackage,
  writeGraphPackage,
  WorkspaceStore,
  type AssetSource,
} from "@atomy/backend";
import type {
  BlockDefinition,
  CaseDefinition,
  DatasetDefinition,
  GraphRoot,
  SuiteDefinition,
} from "@atomy/core";

let root: string;
let store: WorkspaceStore;
let workspace: string;

const IMAGE = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
const IMAGE_SHA = createHash("sha256").update(IMAGE).digest("hex");

const assets: AssetSource = {
  readAsset: (assetId) => (assetId === "shot-1" ? IMAGE : null),
};

function innerBlock(uuid: string): Omit<BlockDefinition, "revisionId"> {
  return {
    schemaVersion: 1,
    kind: "block",
    uuid,
    id: "BLK-CREDENTIALS",
    name: "Enter credentials",
    inputs: [{ name: "username", type: "credential", required: true }],
    steps: [
      {
        id: "user",
        kind: "action",
        enabled: true,
        action: "fill",
        target: { label: "Email" },
        value: "{input: username}",
      },
    ],
  };
}

function outerBlock(uuid: string, inner: { uuid: string; revisionId: string }): Omit<BlockDefinition, "revisionId"> {
  return {
    schemaVersion: 1,
    kind: "block",
    uuid,
    id: "BLK-LOGIN",
    name: "Sign in",
    inputs: [{ name: "username", type: "credential", required: true }],
    steps: [
      { id: "open", kind: "action", enabled: true, action: "goto", value: "/login" },
      {
        id: "credentials",
        kind: "block",
        enabled: true,
        occurrenceId: "credentials",
        blockRef: { uuid: inner.uuid, revisionId: inner.revisionId, id: "BLK-CREDENTIALS" },
        bindings: { username: "{input: username}" },
      },
    ],
  };
}

function table(uuid: string): Omit<DatasetDefinition, "revisionId"> {
  return {
    schemaVersion: 1,
    kind: "dataset",
    uuid,
    id: "DATA-CUSTOMERS",
    name: "Practice customers",
    columns: [{ name: "name", type: "text", required: true }],
    rows: [{ id: "ada", values: { name: "Ada Fairweather" } }],
  };
}

function caseUsing(
  uuid: string,
  pins: { block: { uuid: string; revisionId: string }; dataset: { uuid: string; revisionId: string } },
  withBaseline = true,
): CaseDefinition {
  return {
    schemaVersion: 1,
    kind: "case",
    uuid,
    id: "CUST-001",
    name: "Customer search",
    revisionId: randomUUID(),
    dataset: { uuid: pins.dataset.uuid, revisionId: pins.dataset.revisionId, id: "DATA-CUSTOMERS", rows: ["ada"] },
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
            bindings: { username: "{credential: qa.username}" },
          },
          {
            id: "search",
            kind: "action",
            enabled: true,
            action: "fill",
            target: { label: "Search customers" },
            value: "{dataset: name}",
          },
          {
            id: "evidence",
            kind: "screenshot",
            enabled: true,
            caption: "the filtered list",
            checkpoint: {
              id: "shot-1",
              caption: "the filtered list",
              purpose: "visual",
              framing: "automatic",
              scope: "viewport",
              profile: "desktop",
              viewport: { width: 1280, height: 720 },
              landmarks: [],
              required: [],
              masks: [],
              onFailure: "warn",
              mustAlreadyBeInFrame: false,
              timeoutMs: 5000,
              recordedScroll: { x: 0, y: 0 },
              ...(withBaseline
                ? { baseline: { assetId: "shot-1", sha256: IMAGE_SHA, approved: true } }
                : {}),
            },
          },
        ],
      },
    ],
  };
}

interface Seeded {
  readonly innerUuid: string;
  readonly caseRevision: string;
  readonly suiteRevision: string;
  readonly blockRevision: string;
  readonly datasetRevision: string;
}

function seed(withBaseline = true): Seeded {
  const innerUuid = store.createBlock(workspace, "BLK-CREDENTIALS", "Enter credentials");
  const inner = store.saveBlock(innerUuid, { ...innerBlock(innerUuid), revisionId: randomUUID() });

  const outerUuid = store.createBlock(workspace, "BLK-LOGIN", "Sign in");
  const outer = store.saveBlock(outerUuid, {
    ...outerBlock(outerUuid, { uuid: innerUuid, revisionId: inner.revisionId }),
    revisionId: randomUUID(),
  });

  const datasetUuid = store.createDataset(workspace, "DATA-CUSTOMERS", "Practice customers");
  const dataset = store.saveDataset(datasetUuid, { ...table(datasetUuid), revisionId: randomUUID() });

  const caseUuid = store.createCase(workspace, "CUST-001", "Customer search");
  const saved = store.saveSnapshot(
    caseUuid,
    caseUsing(
      caseUuid,
      {
        block: { uuid: outerUuid, revisionId: outer.revisionId },
        dataset: { uuid: datasetUuid, revisionId: dataset.revisionId },
      },
      withBaseline,
    ),
  );

  const suiteUuid = store.createSuite(workspace, "SUITE-001", "Nightly");
  const suite: SuiteDefinition = {
    schemaVersion: 1,
    kind: "suite",
    uuid: suiteUuid,
    id: "SUITE-001",
    name: "Nightly",
    revisionId: randomUUID(),
    entries: [{ caseUuid, revisionId: saved.revisionId, id: "CUST-001" }],
  };
  const savedSuite = store.saveSuite(suiteUuid, suite);

  return {
    innerUuid,
    caseRevision: saved.revisionId,
    suiteRevision: savedSuite.revisionId,
    blockRevision: outer.revisionId,
    datasetRevision: dataset.revisionId,
  };
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "atomy-graph-"));
  store = new WorkspaceStore(join(root, "workspace.sqlite"));
  workspace = store.createWorkspace("Graphs").id;
});

afterEach(() => {
  store.close();
  rmSync(root, { recursive: true, force: true });
});

describe("walking a dependency graph (PKG-02, ST-15.1)", () => {
  it("collects a case with its nested blocks, table and image", () => {
    const seeded = seed();
    const graph = graphFor(
      [{ kind: "case", revisionId: seeded.caseRevision }],
      store.graphSources(),
    );

    expect(graph.problems).toEqual([]);
    expect(graph.entities.map((entity) => entity.id)).toEqual([
      "DATA-CUSTOMERS",
      "BLK-CREDENTIALS",
      "BLK-LOGIN",
      "CUST-001",
    ]);
    // Dependencies come before the things that need them.
    expect(graph.entities.at(-1)?.kind).toBe("case");
    expect(graph.assets).toEqual([{ assetId: "shot-1", sha256: IMAGE_SHA, checkpointId: "shot-1" }]);
    expect(graph.credentials).toEqual(["qa.username"]);
  });

  it("collects a suite through the cases it pins", () => {
    const seeded = seed();
    const graph = graphFor(
      [{ kind: "suite", revisionId: seeded.suiteRevision }],
      store.graphSources(),
    );
    expect(graph.entities.map((entity) => entity.kind)).toEqual([
      "dataset",
      "block",
      "block",
      "case",
      "suite",
    ]);
  });

  it("refuses to export a following suite until its active dependencies can be packaged", () => {
    const seeded = seed();
    const original = store.readSuiteRevision(seeded.suiteRevision)!;
    const graph = graphFor([{ kind: "suite", revisionId: seeded.suiteRevision }], {
      ...store.graphSources(),
      readSuite: () => ({ ...original, entries: original.entries.map((entry) => ({ ...entry, follow: true })) }),
    });
    expect(graph.problems).toEqual([expect.stringContaining("export of following suites is not available")]);
  });

  it("writes every revision once, however many roots reach it", () => {
    const seeded = seed();
    const roots: GraphRoot[] = [
      { kind: "suite", revisionId: seeded.suiteRevision },
      { kind: "case", revisionId: seeded.caseRevision },
      { kind: "block", revisionId: seeded.blockRevision },
    ];
    const graph = graphFor(roots, store.graphSources());
    const revisions = graph.entities.map((entity) => entity.revisionId);
    expect(new Set(revisions).size).toBe(revisions.length);
    expect(graph.entities).toHaveLength(5);
  });

  it("names a pinned dependency it cannot read", () => {
    const seeded = seed();
    // The nested block goes missing from under the one that pins it.
    const broken = new WorkspaceStore(join(root, "workspace.sqlite"));
    const sources = {
      ...broken.graphSources(),
      readBlock: (revisionId: string) =>
        revisionId === seeded.blockRevision ? broken.readBlockRevision(revisionId) : null,
    };
    const graph = graphFor([{ kind: "case", revisionId: seeded.caseRevision }], sources);
    expect(graph.problems).toHaveLength(1);
    expect(graph.problems[0]).toContain("block BLK-CREDENTIALS revision");
    expect(graph.problems[0]).toContain("not available to export");
    broken.close();
  });

  it("refuses a baseline that was never approved", () => {
    const seeded = seed();
    const current = store.readActive(
      store.listCases(workspace)[0]!.uuid,
    )!;
    store.saveSnapshot(store.listCases(workspace)[0]!.uuid, {
      ...current,
      sections: current.sections.map((section) => ({
        ...section,
        steps: section.steps.map((step) =>
          step.kind === "screenshot"
            ? {
                ...step,
                checkpoint: {
                  ...step.checkpoint!,
                  baseline: { assetId: "shot-1", sha256: IMAGE_SHA, approved: false },
                },
              }
            : step,
        ),
      })),
    });

    const graph = graphFor(
      [{ kind: "case", revisionId: store.getCase(store.listCases(workspace)[0]!.uuid)!.activeRevisionId! }],
      store.graphSources(),
    );
    expect(graph.problems[0]).toContain("is not approved");
    expect(graph.assets).toEqual([]);
    expect(seeded.caseRevision).not.toBe("");
  });
});

describe("reviewing before sharing (PKG-01, PKG-04)", () => {
  it("reports the roots, the counts, the size and the image", () => {
    const seeded = seed();
    const graph = graphFor([{ kind: "suite", revisionId: seeded.suiteRevision }], store.graphSources());
    const review = reviewPackage(graph, assets);

    expect(review.roots).toEqual([{ kind: "suite", id: "SUITE-001" }]);
    expect(review.counts).toEqual({ case: 1, block: 2, dataset: 1, suite: 1 });
    expect(review.assets).toBe(1);
    expect(review.estimatedBytes).toBeGreaterThan(IMAGE.length);
    expect(review.unresolved).toEqual([]);
    expect(review.sensitive).toEqual([]);
  });

  it("reports an image the workspace no longer has", () => {
    const seeded = seed();
    const graph = graphFor([{ kind: "case", revisionId: seeded.caseRevision }], store.graphSources());
    const review = reviewPackage(graph, { readAsset: () => null });
    expect(review.unresolved[0]).toContain("image shot-1");
    expect(review.unresolved[0]).toContain("not on disk");
  });

  it("flags a session credential value found in any payload", () => {
    const seeded = seed();
    const graph = graphFor([{ kind: "case", revisionId: seeded.caseRevision }], store.graphSources());
    const review = reviewPackage(graph, assets, ["Ada Fairweather"]);
    expect(review.sensitive).toContain("dataset DATA-CUSTOMERS contains a session credential value");
  });

  it("marks a case whose steps are all manual", () => {
    const uuid = store.createCase(workspace, "MANUAL-001", "By hand");
    const saved = store.saveSnapshot(uuid, {
      schemaVersion: 1,
      kind: "case",
      uuid,
      id: "MANUAL-001",
      name: "By hand",
      revisionId: randomUUID(),
      sections: [
        { id: "main", name: "Main", steps: [{ id: "step", kind: "manual", enabled: true, description: "Look." }] },
      ],
    });
    const graph = graphFor([{ kind: "case", revisionId: saved.revisionId }], store.graphSources());
    expect(reviewPackage(graph, assets).manualOnly).toEqual(["MANUAL-001"]);
  });
});

describe("the package itself (PKG-03, AT-11)", () => {
  it("round-trips every entity and the image", async () => {
    const seeded = seed();
    const graph = graphFor([{ kind: "suite", revisionId: seeded.suiteRevision }], store.graphSources());
    const read = await readGraphPackage(await writeGraphPackage(graph, assets));

    expect(read.roots).toEqual([{ kind: "suite", revisionId: seeded.suiteRevision }]);
    expect(read.entities.map((entity) => entity.definition.id).sort()).toEqual([
      "BLK-CREDENTIALS",
      "BLK-LOGIN",
      "CUST-001",
      "DATA-CUSTOMERS",
      "SUITE-001",
    ]);
    expect(read.assets).toEqual([{ assetId: "shot-1", bytes: IMAGE }]);
  });

  it("writes an inventory with a checksum for every payload", async () => {
    const seeded = seed();
    const graph = graphFor([{ kind: "case", revisionId: seeded.caseRevision }], store.graphSources());
    const archive = await JSZip.loadAsync(await writeGraphPackage(graph, assets));
    const manifest = JSON.parse(await archive.file("manifest.json")!.async("string")) as {
      formatVersion: number;
      files: { path: string; sha256: string; bytes: number; kind?: string }[];
      requirements: { credentials: string[]; assets: { assetId: string; sha256: string }[] };
    };

    expect(manifest.formatVersion).toBe(3);
    expect(manifest.files).toHaveLength(5);
    expect(manifest.files.every((file) => file.sha256.length === 64 && file.bytes > 0)).toBe(true);
    expect(manifest.requirements.credentials).toEqual(["qa.username"]);
    expect(manifest.requirements.assets).toEqual([{ assetId: "shot-1", sha256: IMAGE_SHA }]);
    // Exactly one entry per payload, and every declared path is in the archive.
    expect(new Set(manifest.files.map((file) => file.path)).size).toBe(manifest.files.length);
    for (const file of manifest.files) expect(archive.file(file.path)).not.toBeNull();
  });

  it("refuses to export a graph with a missing dependency", async () => {
    const seeded = seed();
    const graph = graphFor([{ kind: "case", revisionId: seeded.caseRevision }], {
      ...store.graphSources(),
      readDataset: () => null,
    });
    await expect(writeGraphPackage(graph, assets)).rejects.toThrow(/missing dependencies/);
  });

  it("refuses to export when a required image is gone", async () => {
    const seeded = seed();
    const graph = graphFor([{ kind: "case", revisionId: seeded.caseRevision }], store.graphSources());
    await expect(writeGraphPackage(graph, { readAsset: () => null })).rejects.toThrow(
      /image shot-1/,
    );
  });

  it("refuses to export content that carries a session value (PKG-04)", async () => {
    const seeded = seed();
    const graph = graphFor([{ kind: "case", revisionId: seeded.caseRevision }], store.graphSources());
    await expect(writeGraphPackage(graph, assets, { echoes: ["Ada Fairweather"] })).rejects.toThrow(
      /Review and remove private content/,
    );
  });

  it("rejects a tampered payload", async () => {
    const seeded = seed();
    const graph = graphFor([{ kind: "case", revisionId: seeded.caseRevision }], store.graphSources());
    const archive = await JSZip.loadAsync(await writeGraphPackage(graph, assets));
    const path = payloadPath("case", seeded.caseRevision);
    archive.file(path, (await archive.file(path)!.async("string")).replace("Customer search", "Edited"), {
      createFolders: false,
    });
    await expect(
      readGraphPackage(await archive.generateAsync({ type: "nodebuffer" })),
    ).rejects.toThrow(/does not match its checksum|not the declared size/);
  });

  it("rejects a tampered image", async () => {
    const seeded = seed();
    const graph = graphFor([{ kind: "case", revisionId: seeded.caseRevision }], store.graphSources());
    const archive = await JSZip.loadAsync(await writeGraphPackage(graph, assets));
    archive.file("assets/shot-1.png", Buffer.from("not an image"), { createFolders: false });
    await expect(
      readGraphPackage(await archive.generateAsync({ type: "nodebuffer" })),
    ).rejects.toThrow(/does not match its checksum|not the declared size/);
  });

  it("rejects a payload removed from the archive", async () => {
    const seeded = seed();
    const graph = graphFor([{ kind: "case", revisionId: seeded.caseRevision }], store.graphSources());
    const archive = await JSZip.loadAsync(await writeGraphPackage(graph, assets));
    archive.remove(payloadPath("dataset", seeded.datasetRevision));
    await expect(
      readGraphPackage(await archive.generateAsync({ type: "nodebuffer" })),
    ).rejects.toThrow(/is missing datasets\//);
  });

  it("rejects a file the manifest never declared", async () => {
    const seeded = seed();
    const graph = graphFor([{ kind: "case", revisionId: seeded.caseRevision }], store.graphSources());
    const archive = await JSZip.loadAsync(await writeGraphPackage(graph, assets));
    archive.file("assets/extra.png", IMAGE, { createFolders: false });
    await expect(
      readGraphPackage(await archive.generateAsync({ type: "nodebuffer" })),
    ).rejects.toThrow(/manifest does not declare/);
  });

  it("rejects an unsafe path outright", async () => {
    const archive = new JSZip();
    archive.file("../escape.yaml", "kind: case", { createFolders: false });
    await expect(
      readGraphPackage(await archive.generateAsync({ type: "nodebuffer" })),
    ).rejects.toThrow(/invalid relative path|Unexpected or duplicate ZIP path/);
  });
});

describe("landing a graph in another workspace (IMP-02, IMP-03, ST-15.2)", () => {
  let recipient: WorkspaceStore;
  let recipientWorkspace: string;

  beforeEach(() => {
    recipient = new WorkspaceStore(join(root, "recipient.sqlite"));
    recipientWorkspace = recipient.createWorkspace("Recipient").id;
  });

  afterEach(() => recipient.close());

  async function packaged(): Promise<Awaited<ReturnType<typeof readGraphPackage>>> {
    const seeded = seed();
    const graph = graphFor([{ kind: "suite", revisionId: seeded.suiteRevision }], store.graphSources());
    return readGraphPackage(await writeGraphPackage(graph, assets));
  }

  function acceptAll(pkg: Awaited<ReturnType<typeof readGraphPackage>>): string[] {
    return pkg.entities.map((entity) => entity.definition.revisionId);
  }

  it("calls every entity new in an empty library", async () => {
    const pkg = await packaged();
    const review = reviewGraph(recipient, recipientWorkspace, pkg);
    expect(review.entities.every((entry) => entry.outcome === "new")).toBe(true);
    expect(review.dangling).toEqual([]);
  });

  it("lands the whole graph with its pins resolving (AT-11)", async () => {
    const pkg = await packaged();
    const receipt = importGraph(recipient, recipientWorkspace, pkg, { accept: acceptAll(pkg) });

    expect(receipt.skipped).toEqual([]);
    expect(receipt.landed).toHaveLength(5);
    // Every pin the landed case names is readable in the recipient's workspace.
    const landedCase = recipient
      .listCases(recipientWorkspace)
      .map((row) => recipient.readActive(row.uuid)!)
      .find((definition) => definition.id === "CUST-001")!;
    const resolve = recipient.blockResolver();
    for (const section of landedCase.sections) {
      for (const step of section.steps) {
        if (step.kind === "block") expect(resolve(step.blockRef!)).not.toBeNull();
      }
    }
    expect(recipient.datasetFor(landedCase)).not.toBeNull();
  });

  it("reimport adds no duplicates (AT-11)", async () => {
    const pkg = await packaged();
    importGraph(recipient, recipientWorkspace, pkg, { accept: acceptAll(pkg) });
    const after = recipient.listCases(recipientWorkspace, { kind: "case" }).length;
    const blocks = recipient.listCases(recipientWorkspace, { kind: "block" }).length;

    const second = reviewGraph(recipient, recipientWorkspace, pkg);
    expect(second.entities.every((entry) => entry.outcome === "identical")).toBe(true);

    const receipt = importGraph(recipient, recipientWorkspace, pkg, { accept: acceptAll(pkg) });
    expect(receipt.landed.every((entry) => entry.outcome === "reused")).toBe(true);
    expect(recipient.listCases(recipientWorkspace, { kind: "case" })).toHaveLength(after);
    expect(recipient.listCases(recipientWorkspace, { kind: "block" })).toHaveLength(blocks);
    // One revision each, not two.
    for (const row of recipient.listCases(recipientWorkspace, { kind: "block" })) {
      expect(recipient.history(row.uuid)).toHaveLength(1);
    }
  });

  it("shows what changed field by field when a case comes back edited (IMP-02)", async () => {
    const pkg = await packaged();
    importGraph(recipient, recipientWorkspace, pkg, { accept: acceptAll(pkg) });

    const caseUuid = recipient
      .listCases(recipientWorkspace, { kind: "case" })
      .find((row) => row.tcid === "CUST-001")!.uuid;
    const current = recipient.readActive(caseUuid)!;
    const edited = { ...current, revisionId: randomUUID(), name: "Customer search (reviewed)" };
    const returned = {
      ...pkg,
      roots: [{ kind: "case" as const, revisionId: edited.revisionId }],
      entities: [{ kind: "case" as const, definition: edited }],
    };

    const review = reviewGraph(recipient, recipientWorkspace, returned);
    expect(review.entities[0]?.outcome).toBe("changed");
    expect(review.entities[0]?.changes.map((change) => change.field)).toContain("Case.name");
    expect(review.affected).toEqual(["CUST-001"]);
  });

  it("refuses a revision identifier that already means something else (DATA-02)", async () => {
    const pkg = await packaged();
    importGraph(recipient, recipientWorkspace, pkg, { accept: acceptAll(pkg) });

    const caseEntity = pkg.entities.find((entity) => entity.kind === "case")!;
    const forged = {
      ...pkg,
      roots: [{ kind: "case" as const, revisionId: caseEntity.definition.revisionId }],
      entities: [
        { kind: "case" as const, definition: { ...(caseEntity.definition as CaseDefinition), name: "Forged" } },
      ],
    };

    const review = reviewGraph(recipient, recipientWorkspace, forged);
    expect(review.entities[0]?.outcome).toBe("conflict");
    expect(review.dangling[0]).toContain("cannot land as itself");
    expect(() =>
      importGraph(recipient, recipientWorkspace, forged, { accept: [caseEntity.definition.revisionId] }),
    ).toThrow(/already means something else/);
  });

  it("remaps a copy so the case follows the block it actually got (IMP-05)", async () => {
    const pkg = await packaged();
    // The recipient already uses that exact revision identifier for other content,
    // so the incoming block can only land as a copy.
    const blockEntity = pkg.entities.find((entity) => entity.definition.id === "BLK-CREDENTIALS")!;
    const incoming = blockEntity.definition as BlockDefinition;
    recipient.importBlockRevision(recipientWorkspace, { ...incoming, name: "Mine" });
    const mine = incoming.uuid;

    const receipt = importGraph(recipient, recipientWorkspace, pkg, { accept: acceptAll(pkg) });
    expect(receipt.remapped).toHaveLength(1);

    // The outer block now points at the copy, not at the recipient's own block.
    const outer = recipient
      .listCases(recipientWorkspace, { kind: "block" })
      .map((row) => recipient.readActiveBlock(row.uuid)!)
      .find((block) => block.id === "BLK-LOGIN")!;
    const nested = outer.steps.find((step) => step.kind === "block")!.blockRef!;
    expect(nested.revisionId).toBe(receipt.remapped[0]?.to);
    expect(recipient.blockResolver()(nested)).not.toBeNull();
    // The recipient's own block kept its content.
    expect(recipient.readActiveBlock(mine)?.name).toBe("Mine");
  });

  it("writes nothing at all when any part of the graph fails (STORE-03)", async () => {
    const pkg = await packaged();
    const before = recipient.listCases(recipientWorkspace, { kind: "case" }).length;

    const broken = {
      ...pkg,
      entities: [
        ...pkg.entities,
        {
          kind: "case" as const,
          definition: {
            ...(pkg.entities.find((entity) => entity.kind === "case")!.definition as CaseDefinition),
            name: "Second with the same revision",
          },
        },
      ],
    };

    expect(() =>
      importGraph(recipient, recipientWorkspace, broken, { accept: acceptAll(broken) }),
    ).toThrow();
    expect(recipient.listCases(recipientWorkspace, { kind: "case" })).toHaveLength(before);
    expect(recipient.listCases(recipientWorkspace, { kind: "block" })).toHaveLength(0);
  });

  it("skips what was not accepted and says so", async () => {
    const pkg = await packaged();
    const only = pkg.entities
      .filter((entity) => entity.kind !== "suite")
      .map((entity) => entity.definition.revisionId);

    const receipt = importGraph(recipient, recipientWorkspace, pkg, { accept: only });
    expect(receipt.skipped).toEqual(["SUITE-001"]);
    expect(recipient.listCases(recipientWorkspace, { kind: "suite" })).toHaveLength(0);
    expect(recipient.listCases(recipientWorkspace, { kind: "case" })).toHaveLength(1);
  });
});

describe("recovering an interrupted import (STORE-03, AT-14)", () => {
  let recipient: WorkspaceStore;
  let recipientWorkspace: string;
  let vault: AssetVault;

  beforeEach(() => {
    recipient = new WorkspaceStore(join(root, "recovery.sqlite"));
    recipientWorkspace = recipient.createWorkspace("Recovery").id;
    vault = new AssetVault(join(root, "vault"));
  });

  afterEach(() => recipient.close());

  async function packaged(): Promise<Awaited<ReturnType<typeof readGraphPackage>>> {
    const seeded = seed();
    const graph = graphFor([{ kind: "case", revisionId: seeded.caseRevision }], store.graphSources());
    return readGraphPackage(await writeGraphPackage(graph, assets));
  }

  const all = (pkg: Awaited<ReturnType<typeof readGraphPackage>>): string[] =>
    pkg.entities.map((entity) => entity.definition.revisionId);

  it("verifies an image before anything is written and keeps nothing on failure", async () => {
    const pkg = await packaged();
    const tampered = {
      ...pkg,
      assets: [{ assetId: "shot-1", bytes: Buffer.from("not the declared image") }],
    };

    expect(() =>
      importGraph(recipient, recipientWorkspace, tampered, { accept: all(pkg) }, vault),
    ).toThrow(/does not match its declared checksum/);

    // AT-14: the library is exactly as it was, and no image is visible.
    expect(recipient.listCases(recipientWorkspace, { kind: "case" })).toEqual([]);
    expect(recipient.listCases(recipientWorkspace, { kind: "block" })).toEqual([]);
    expect(vault.has("shot-1")).toBe(false);
  });

  it("makes the image visible only once the transaction commits", async () => {
    const pkg = await packaged();
    importGraph(recipient, recipientWorkspace, pkg, { accept: all(pkg) }, vault);

    expect(vault.has("shot-1")).toBe(true);
    expect(vault.read("shot-1")).toEqual(IMAGE);
    expect(recipient.listCases(recipientWorkspace, { kind: "case" })).toHaveLength(1);
  });

  it("leaves no image behind when the transaction fails part way (AT-14)", async () => {
    const pkg = await packaged();
    const broken = {
      ...pkg,
      entities: [
        ...pkg.entities,
        {
          kind: "case" as const,
          definition: {
            ...(pkg.entities.find((entity) => entity.kind === "case")!.definition as CaseDefinition),
            name: "A second case on the same revision",
          },
        },
      ],
    };

    expect(() =>
      importGraph(recipient, recipientWorkspace, broken, { accept: all(broken) }, vault),
    ).toThrow();

    expect(recipient.listCases(recipientWorkspace, { kind: "case" })).toEqual([]);
    expect(recipient.listCases(recipientWorkspace, { kind: "dataset" })).toEqual([]);
    expect(vault.has("shot-1")).toBe(false);
  });

  it("refuses a decision taken against a library that has moved (IMP-03)", async () => {
    const pkg = await packaged();
    const review = reviewGraph(recipient, recipientWorkspace, pkg);

    // Someone else writes to the workspace between the review and the decision.
    const other = recipient.createCase(recipientWorkspace, "OTHER-001", "Something else");
    recipient.saveSnapshot(other, {
      schemaVersion: 1,
      kind: "case",
      uuid: other,
      id: "OTHER-001",
      name: "Something else",
      revisionId: randomUUID(),
      sections: [{ id: "main", name: "Main", steps: [] }],
    });

    expect(() =>
      importGraph(recipient, recipientWorkspace, pkg, { accept: all(pkg), basis: review.basis }, vault),
    ).toThrow(/Review it again/);
    expect(recipient.listCases(recipientWorkspace, { kind: "block" })).toEqual([]);
    expect(vault.has("shot-1")).toBe(false);
  });

  it("accepts the decision when the library has not moved", async () => {
    const pkg = await packaged();
    const review = reviewGraph(recipient, recipientWorkspace, pkg);
    const receipt = importGraph(
      recipient,
      recipientWorkspace,
      pkg,
      { accept: all(pkg), basis: review.basis },
      vault,
    );
    expect(receipt.skipped).toEqual([]);
  });

  it("clears a half-written staging area on restart", async () => {
    const pkg = await packaged();
    // A previous process staged an image and died before committing.
    vault.stage("shot-1", IMAGE, IMAGE_SHA);
    const restarted = new AssetVault(join(root, "vault"));
    restarted.recover();

    expect(restarted.has("shot-1")).toBe(false);
    expect(all(pkg).length).toBeGreaterThan(0);
  });

  it("keeps every image a retained revision still points at (STORE-03)", async () => {
    const pkg = await packaged();
    importGraph(recipient, recipientWorkspace, pkg, { accept: all(pkg) }, vault);

    const caseUuid = recipient.listCases(recipientWorkspace, { kind: "case" })[0]!.uuid;
    // The case moves on to a revision with no image at all.
    const current = recipient.readActive(caseUuid)!;
    recipient.saveSnapshot(caseUuid, {
      ...current,
      sections: current.sections.map((section) => ({
        ...section,
        steps: section.steps.filter((step) => step.kind !== "screenshot"),
      })),
    });

    // Cleanup must still keep the image the earlier revision points at.
    const keep = referencedAssets(recipient, recipientWorkspace);
    expect(keep.has("shot-1")).toBe(true);
    expect(vault.sweep(keep)).toEqual([]);
    expect(vault.has("shot-1")).toBe(true);
  });

  it("removes an image nothing points at any more", () => {
    vault.stage("orphan", IMAGE, IMAGE_SHA);
    vault.commitStaged();
    expect(vault.has("orphan")).toBe(true);

    expect(vault.sweep(referencedAssets(recipient, recipientWorkspace))).toEqual(["orphan"]);
    expect(vault.has("orphan")).toBe(false);
  });
});

describe("classifying incoming revisions (ST-15.2, TEAM-01)", () => {
  let bob: WorkspaceStore;
  let bobProject: string;

  beforeEach(() => {
    bob = new WorkspaceStore(join(root, "bob.sqlite"));
    bobProject = bob.createWorkspace("Bob").id;
  });
  afterEach(() => bob.close());

  function caseText(uuid: string, name: string, id = "LOGIN-001"): CaseDefinition {
    return {
      schemaVersion: 2,
      kind: "case",
      uuid,
      id,
      name,
      revisionId: randomUUID(),
      sections: [{ id: "main", name: "Main", steps: [{ id: "open", kind: "action", enabled: true, action: "goto", value: "/login" }] }],
    };
  }

  function seed(id = "LOGIN-001"): { uuid: string; first: CaseDefinition } {
    const uuid = store.createCase(workspace, id, "First");
    const saved = store.saveSnapshot(uuid, caseText(uuid, "First", id));
    return { uuid, first: store.readRevision(saved.revisionId)! };
  }

  function edit(target: WorkspaceStore, uuid: string, name: string): CaseDefinition {
    const current = target.readActive(uuid)!;
    const saved = target.saveSnapshot(uuid, { ...current, name });
    return target.readRevision(saved.revisionId)!;
  }

  function share(snapshot: CaseDefinition): void {
    bob.recordHistory({ snapshots: [snapshot], history: store.exportHistory([snapshot.revisionId]) });
    bob.importEntityRevision(bobProject, "case", snapshot, false);
  }

  function compare(
    target: WorkspaceStore,
    project: string,
    source: WorkspaceStore,
    snapshot: CaseDefinition,
    supplied: readonly CaseDefinition[] = [],
  ) {
    const result = compareIncoming(target, project, {
      snapshots: [snapshot],
      history: source.exportHistory([snapshot.revisionId]),
      supplied,
    });
    if (!result.ok) throw new Error(result.problems.join("; "));
    return result.items[0]!;
  }

  it("follows ancestry, not local numbering, through a shared revision and back", () => {
    const { uuid } = seed();
    edit(store, uuid, "Second");
    const third = edit(store, uuid, "Third");

    expect(compare(bob, bobProject, store, third)).toMatchObject({ outcome: "new", choices: ["add"] });
    share(third);
    expect(bob.history(uuid).map((row) => row.number)).toEqual([1]);
    expect(compare(store, workspace, bob, third).outcome).toBe("unchanged");

    edit(bob, uuid, "Bob once");
    const twice = edit(bob, uuid, "Bob twice");
    expect(compare(store, workspace, bob, twice)).toMatchObject({
      outcome: "update",
      choices: ["use-incoming", "keep-mine"],
      localRevisionId: third.revisionId,
    });
    expect(compare(bob, bobProject, store, third).outcome).toBe("older");
    expect(store.history(uuid)).toHaveLength(3);
  });

  it("asks for a choice when both sides changed, and compares content before that", () => {
    const { uuid, first } = seed();
    share(first);
    const mine = edit(store, uuid, "Mine");
    const theirs = edit(bob, uuid, "Theirs");

    expect(compare(store, workspace, bob, theirs)).toMatchObject({
      outcome: "both-edited",
      choices: ["keep-mine", "use-incoming", "combine", "copy"],
      sharedRevisions: [{ revisionId: first.revisionId, available: true }],
    });
    const same = edit(bob, uuid, mine.name);
    expect(compare(store, workspace, bob, same)).toMatchObject({ outcome: "unchanged", choices: ["skip"] });
  });

  it("disables combining until the shared snapshot is supplied", () => {
    const { uuid, first } = seed();
    const omitted = edit(store, uuid, "Shared but not sent");
    const latest = edit(store, uuid, "Sent");
    share(latest);
    edit(bob, uuid, "Theirs");
    const fork = new WorkspaceStore(join(root, "fork.sqlite"));
    const forkProject = fork.createWorkspace("Fork").id;
    fork.recordHistory({ snapshots: [omitted], history: store.exportHistory([omitted.revisionId]) });
    fork.importEntityRevision(forkProject, "case", omitted, false);
    fork.recordHistory({ snapshots: [first] });
    const forked = edit(fork, uuid, "Forked");

    const without = compare(bob, bobProject, fork, forked);
    expect(without.sharedRevisions).toEqual([{ revisionId: omitted.revisionId, available: false }]);
    expect(without.choices).not.toContain("combine");
    expect(without.reason).toContain(omitted.revisionId);
    const impostor = { ...omitted, uuid: randomUUID() };
    expect(compare(bob, bobProject, fork, forked, [impostor]).choices).not.toContain("combine");
    expect(compare(bob, bobProject, fork, forked, [omitted]).choices).toContain("combine");
    fork.close();
  });

  it("does not combine when there are two latest shared revisions", () => {
    const uuid = store.createCase(workspace, "LOGIN-001", "First");
    const [base, left, right, mine, theirs] = [1, 2, 3, 4, 5].map(() => randomUUID());
    const record = (revisionId: string, parentRevisionIds: string[]) => ({ entityId: uuid, revisionId, parentRevisionIds });
    const history = [record(base!, []), record(left!, [base!]), record(right!, [base!]), record(mine!, [left!, right!])];
    const active = { ...caseText(uuid, "Mine"), revisionId: mine! };
    store.recordHistory({ snapshots: [active], history });
    store.importEntityRevision(workspace, "case", active, false);

    const result = compareIncoming(store, workspace, {
      snapshots: [{ ...caseText(uuid, "Theirs"), revisionId: theirs! }],
      history: [...history.slice(0, 3), record(theirs!, [right!, left!])],
    });

    expect(result.ok && result.items[0]).toMatchObject({
      outcome: "both-edited",
      choices: ["keep-mine", "use-incoming", "copy"],
      sharedRevisions: [{ revisionId: left! < right! ? left : right }, { revisionId: left! < right! ? right : left }],
    });
  });

  it("requires review when history cannot establish a relationship", () => {
    const { uuid } = seed();
    const result = compareIncoming(store, workspace, { snapshots: [caseText(uuid, "Legacy")] });
    expect(result.ok && result.items[0]).toMatchObject({
      outcome: "history-unavailable",
      choices: ["keep-mine", "use-incoming", "copy"],
    });
  });

  it("never attaches history by business ID, and reports archived and duplicate matches", () => {
    const { uuid, first } = seed();
    const stranger = caseText(randomUUID(), "Stranger");
    const renamed = { ...caseText(uuid, "Renamed id", "LOGIN-009") };
    const outcome = (snapshots: CaseDefinition[]) => {
      const result = compareIncoming(store, workspace, { snapshots });
      return result.ok ? result.items.map((item) => [item.outcome, item.choices]) : result.problems;
    };

    expect(outcome([stranger])).toEqual([["identity-conflict", ["keep-mine", "copy"]]]);
    expect(outcome([renamed])).toEqual([["identity-conflict", ["keep-mine", "copy"]]]);
    const twins = [caseText(randomUUID(), "One", "NEW-1"), caseText(randomUUID(), "Two", "NEW-1")];
    expect(outcome(twins)).toEqual([
      ["identity-conflict", ["keep-mine", "copy"]],
      ["identity-conflict", ["keep-mine", "copy"]],
    ]);

    store.setArchived(uuid, true);
    expect(outcome([first])).toEqual([["archived-match", ["unarchive", "keep-mine"]]]);
    expect(outcome([stranger])).toEqual([["identity-conflict", ["keep-mine", "copy", "unarchive"]]]);
  });

  it("separates a follower resolving elsewhere from an edit to the case, and still classifies a stored dependency", () => {
    const blockUuid = store.createBlock(workspace, "BLK-CREDENTIALS", "Enter credentials");
    const saveBlock = (name: string) => {
      const saved = store.saveBlock(blockUuid, { ...innerBlock(blockUuid), name, revisionId: randomUUID() });
      return store.readBlockRevision(saved.revisionId)!;
    };
    const shipped = saveBlock("Shipped");
    const uuid = store.createCase(workspace, "LOGIN-001", "Uses block");
    const definition: CaseDefinition = {
      ...caseText(uuid, "Uses block"),
      sections: [{ id: "main", name: "Main", steps: [{
        id: "use", kind: "block", enabled: true, occurrenceId: "use",
        blockRef: { uuid: blockUuid, revisionId: shipped.revisionId, follow: "latest" },
        bindings: { username: "{credential: qa.username}" },
      }] }],
    };
    const saved = store.readRevision(store.saveSnapshot(uuid, definition).revisionId)!;
    const current = saveBlock("Current");

    const result = compareIncoming(store, workspace, { snapshots: [shipped, saved], history: store.exportHistory([shipped.revisionId, saved.revisionId]) });
    if (!result.ok) throw new Error(result.problems.join("; "));
    const [block, owner] = result.items;

    expect(block).toMatchObject({ outcome: "older", localRevisionId: current.revisionId });
    expect(owner).toMatchObject({ outcome: "unchanged" });
    expect(owner!.dependencyChanges).toEqual([
      { slot: "use", uuid: blockUuid, change: "resolution", follow: "latest", localRevisionId: current.revisionId, incomingRevisionId: shipped.revisionId },
    ]);

    const pinned = {
      ...saved,
      revisionId: randomUUID(),
      sections: [{ ...saved.sections[0]!, steps: [{ ...saved.sections[0]!.steps[0]!, blockRef: { uuid: blockUuid, revisionId: shipped.revisionId } }] }],
    };
    const changed = compareIncoming(store, workspace, { snapshots: [pinned] });
    expect(changed.ok && changed.items[0]!.dependencyChanges[0]).toMatchObject({ change: "definition", follow: "pinned" });
  });
});

describe("reviewing and committing an import (ST-16.1, ST-16.3, TEAM-02..04)", () => {
  let alice: WorkspaceStore;
  let bob: WorkspaceStore;
  let aliceWorkspace: string;
  let bobWorkspace: string;

  beforeEach(() => {
    alice = new WorkspaceStore(join(root, "alice.sqlite"));
    bob = new WorkspaceStore(join(root, "bob.sqlite"));
    aliceWorkspace = alice.createWorkspace("Alice").id;
    bobWorkspace = bob.createWorkspace("Bob").id;
  });

  afterEach(() => {
    alice.close();
    bob.close();
  });

  const heading = (id: string, name: string) =>
    ({ id, kind: "assert" as const, enabled: true, property: "visibility" as const, operator: "visible" as const, target: { role: "heading", name } });

  async function send(from: WorkspaceStore, workspaceId: string, revisionIds: readonly string[]) {
    const graph = graphFor(revisionIds.map((revisionId) => ({ kind: "case" as const, revisionId })), from.graphSources());
    const history = from.exportHistory(graph.entities.map((entity) => entity.revisionId));
    return readGraphPackage(await writeGraphPackage(graph, assets, { history }));
  }

  function save(store: WorkspaceStore, uuid: string, steps: CaseDefinition["sections"][number]["steps"]): string {
    const current = store.readActive(uuid)!;
    return store.saveSnapshot(uuid, { ...current, sections: [{ ...current.sections[0]!, steps }] }).revisionId;
  }

  async function shared() {
    const uuid = alice.createCase(aliceWorkspace, "LOGIN-001", "Login");
    const first = alice.saveSnapshot(uuid, {
      schemaVersion: 2, kind: "case", uuid, id: "LOGIN-001", name: "Login", revisionId: randomUUID(),
      sections: [{ id: "main", name: "Main", steps: [heading("dashboard", "Dashboard")] }],
    }).revisionId;
    const pkg = await send(alice, aliceWorkspace, [first]);
    const session = openImport(bob, bobWorkspace, pkg);
    commitPackageImport(bob, bobWorkspace, session, {}, reviewImport(bob, bobWorkspace, session).basis);
    return { uuid, first };
  }

  it("publishes one combined revision with both parents, once, keeping the draft (MVP-20)", async () => {
    const { uuid } = await shared();
    const dashboard = heading("dashboard", "Dashboard");
    const mine = save(alice, uuid, [dashboard, heading("shot", "Screenshot area")]);
    const theirs = save(bob, uuid, [dashboard, heading("menu", "Account menu")]);
    alice.saveDraft(uuid, "{}", mine);

    const session = openImport(alice, aliceWorkspace, await send(bob, bobWorkspace, [theirs]));
    const open = reviewImport(alice, aliceWorkspace, session);
    expect(open.items[0]).toMatchObject({ outcome: "both-edited", choice: null });
    expect(open.ready).toBe(false);
    expect(() => commitPackageImport(alice, aliceWorkspace, session, {}, open.basis)).toThrow("not ready");

    const unordered = reviewImport(alice, aliceWorkspace, session, { [theirs]: { choice: "combine" } });
    expect(unordered.ready).toBe(false);
    const decisions = {
      [theirs]: { choice: "combine" as const, combine: { "order:section:main:step:dashboard": { order: ["step:menu", "step:shot"] } } },
    };
    const ready = reviewImport(alice, aliceWorkspace, session, decisions);
    expect(ready.ready).toBe(true);

    const receipt = commitPackageImport(alice, aliceWorkspace, session, decisions, ready.basis);
    expect(commitPackageImport(alice, aliceWorkspace, session, decisions, ready.basis)).toEqual(receipt);
    const active = alice.getCase(uuid)!.activeRevisionId!;
    expect(alice.readActive(uuid)!.sections[0]!.steps.map((step) => step.id)).toEqual(["dashboard", "menu", "shot"]);
    expect(alice.lineage(active)!.parentRevisionIds).toEqual([mine, theirs]);
    expect(alice.readRevision(mine)).not.toBeNull();
    expect(alice.readRevision(theirs)).not.toBeNull();
    expect(alice.readDraft(uuid)).not.toBeNull();

    const again = openImport(alice, aliceWorkspace, await send(bob, bobWorkspace, [theirs]));
    expect(reviewImport(alice, aliceWorkspace, again).items[0]).toMatchObject({ outcome: "older", choice: "keep-mine" });
    const back = openImport(bob, bobWorkspace, await send(alice, aliceWorkspace, [active]));
    expect(reviewImport(bob, bobWorkspace, back).items[0]).toMatchObject({ outcome: "update" });
  });

  it("refuses a stale preview, rolls back an interrupted commit and retries it", async () => {
    const { uuid } = await shared();
    const theirs = save(bob, uuid, [heading("dashboard", "Home")]);
    const session = openImport(alice, aliceWorkspace, await send(bob, bobWorkspace, [theirs]));
    const before = reviewImport(alice, aliceWorkspace, session);
    alice.saveDraft(uuid, "{}", before.items[0]!.revisionId);
    expect(() => commitPackageImport(alice, aliceWorkspace, session, {}, before.basis)).toThrow("changed since");

    const fresh = reviewImport(alice, aliceWorkspace, session);
    const active = alice.getCase(uuid)!.activeRevisionId;
    const interrupted = vi.spyOn(alice, "saveImportReceipt").mockImplementationOnce(() => {
      throw new Error("interrupted");
    });
    expect(() => commitPackageImport(alice, aliceWorkspace, session, {}, fresh.basis)).toThrow("interrupted");
    expect(alice.getCase(uuid)!.activeRevisionId).toBe(active);
    expect(alice.readRevision(theirs)).toBeNull();
    interrupted.mockRestore();
    commitPackageImport(alice, aliceWorkspace, session, {}, fresh.basis);
    expect(alice.getCase(uuid)!.activeRevisionId).toBe(theirs);
  });

  it("imports an identity clash only as a copy and keeps mine without writing", async () => {
    const { uuid } = await shared();
    const other = bob.createCase(bobWorkspace, "LOGIN-002", "Other");
    const theirs = bob.saveSnapshot(other, {
      ...bob.readActive(uuid)!, uuid: other, id: "LOGIN-002", name: "Other", revisionId: randomUUID(),
    }).revisionId;
    alice.createCase(aliceWorkspace, "LOGIN-002", "Mine");
    const session = openImport(alice, aliceWorkspace, await send(bob, bobWorkspace, [theirs]));
    const count = alice.listCases(aliceWorkspace).length;

    const keep = { [theirs]: { choice: "keep-mine" as const } };
    commitPackageImport(alice, aliceWorkspace, session, keep, reviewImport(alice, aliceWorkspace, session, keep).basis);
    expect(alice.listCases(aliceWorkspace)).toHaveLength(count);

    const second = openImport(alice, aliceWorkspace, await send(bob, bobWorkspace, [theirs]));
    const copy = { [theirs]: { choice: "copy" as const, copyId: "LOGIN-003" } };
    commitPackageImport(alice, aliceWorkspace, second, copy, reviewImport(alice, aliceWorkspace, second, copy).basis);
    expect(alice.findByTcid(aliceWorkspace, "LOGIN-003")!.uuid).not.toBe(other);
  });

  it("activates a shared block only on request and shows 34 followers and three pins (MVP-28)", async () => {
    const blockUuid = alice.createBlock(aliceWorkspace, "BLK-NAV", "Navigate");
    const block = {
      schemaVersion: 2 as const, kind: "block" as const, uuid: blockUuid, id: "BLK-NAV", name: "Navigate",
      revisionId: randomUUID(), inputs: [], steps: [heading("landed", "Home")],
    };
    const v1 = alice.saveBlock(blockUuid, block).revisionId;
    const addCase = (tcid: string, follow: "latest" | "pinned") => {
      const uuid = alice.createCase(aliceWorkspace, tcid, tcid);
      return alice.saveSnapshot(uuid, {
        schemaVersion: 2, kind: "case", uuid, id: tcid, name: tcid, revisionId: randomUUID(),
        sections: [{ id: "main", name: "Main", steps: [{
          id: "nav", kind: "block", enabled: true, occurrenceId: "nav",
          blockRef: { uuid: blockUuid, revisionId: v1, id: "BLK-NAV", follow },
        }] }],
      }).revisionId;
    };
    const followers = Array.from({ length: 34 }, (_, index) => addCase(`F-${index}`, "latest"));
    for (let index = 0; index < 3; index += 1) addCase(`P-${index}`, "pinned");

    const first = openImport(bob, bobWorkspace, await send(alice, aliceWorkspace, [followers[0]!]));
    commitPackageImport(bob, bobWorkspace, first, {}, reviewImport(bob, bobWorkspace, first).basis);
    const bobBlock = bob.readActiveBlock(blockUuid)!;
    const v2 = bob.saveBlock(blockUuid, { ...bobBlock, steps: [heading("landed", "Welcome")] }).revisionId;
    const bobCase = bob.listCases(bobWorkspace)[0]!;
    const edited = bob.saveSnapshot(bobCase.uuid, { ...bob.readActive(bobCase.uuid)!, name: "Edited" }).revisionId;
    const archive = await writeCasePackage(bob.readRevision(edited)!, bob.blockResolver(), (ids) => bob.exportHistory(ids));
    const pkg = confirmMigration(await stageMigration(archive));

    const session = openImport(alice, aliceWorkspace, pkg);
    const preview = reviewImport(alice, aliceWorkspace, session);
    const dependency = preview.items.find((item) => item.kind === "block")!;
    expect(dependency).toMatchObject({ root: false, choice: "keep-mine" });
    expect(preview.items.find((item) => item.root)!.followsLocal).toHaveLength(1);
    expect(preview.ready).toBe(false);

    const activate = reviewImport(alice, aliceWorkspace, session, { [v2]: { choice: "use-incoming" } });
    const impact = activate.items.find((item) => item.kind === "block")!.impact!;
    expect([impact.following.length, impact.pinned.length]).toEqual([34, 3]);

    const local = { [edited]: { acceptLocal: true } };
    commitPackageImport(alice, aliceWorkspace, session, local, reviewImport(alice, aliceWorkspace, session, local).basis);
    expect(alice.getCase(blockUuid)!.activeRevisionId).toBe(v1);
    expect(alice.readBlockRevision(v2)).toBeNull();
  });
});

describe("format 3 exchange between two projects (ST-18.1, MVP-17)", () => {
  let recipient: WorkspaceStore;
  let recipientWorkspace: string;
  let vault: AssetVault;

  beforeEach(() => {
    recipient = new WorkspaceStore(":memory:");
    recipientWorkspace = recipient.createWorkspace("Recipient").id;
    vault = new AssetVault(join(root, "format-3"));
  });

  afterEach(() => recipient.close());

  async function exported(kind: "case" | "suite" = "suite", seeded = seed()) {
    const revisionId = kind === "case" ? seeded.caseRevision : seeded.suiteRevision;
    const graph = graphFor([{ kind, revisionId }], store.graphSources());
    return writeGraphPackage(graph, assets, {
      history: store.exportHistory(graph.entities.map((entity) => entity.revisionId)),
      groups: new Map([[seeded.caseRevision, "Accounts"]]),
    });
  }

  function commit(pkg: Awaited<ReturnType<typeof readGraphPackage>>, decisions = {}) {
    const session = openImport(recipient, recipientWorkspace, pkg);
    const view = reviewImport(recipient, recipientWorkspace, session, decisions, vault);
    return commitPackageImport(recipient, recipientWorkspace, session, decisions, view.basis, vault);
  }

  it("carries the group, pins, dataset, suite, resolutions and image", async () => {
    const seeded = seed();
    const bytes = await exported("suite", seeded);
    const manifest = JSON.parse(await (await JSZip.loadAsync(bytes)).file("manifest.json")!.async("string"));
    expect(manifest.resolutions.map((entry: { occurrence: string }) => entry.occurrence)).toEqual([
      "login-1",
      "login-1/credentials",
    ]);

    commit(await readGraphPackage(bytes));

    expect(recipient.readRevision(seeded.caseRevision)).toEqual(store.readRevision(seeded.caseRevision));
    expect(recipient.readBlockRevision(seeded.blockRevision)).toEqual(store.readBlockRevision(seeded.blockRevision));
    expect(recipient.readDatasetRevision(seeded.datasetRevision)).not.toBeNull();
    expect(recipient.readSuiteRevision(seeded.suiteRevision)).toEqual(store.readSuiteRevision(seeded.suiteRevision));
    expect(recipient.collectionCases(recipientWorkspace).map((entry) => entry.groupName)).toEqual(["Accounts"]);
    expect(vault.read("shot-1")).toEqual(IMAGE);
  });

  it("rejects a suite identity owned by another project before writing", async () => {
    const seeded = seed();
    const sent = store.readSuiteRevision(seeded.suiteRevision)!;
    const foreign = store.createWorkspace("Other project").id;
    const received = { ...sent, revisionId: randomUUID(), name: "Changed suite" };
    expect(() => store.importEntityRevision(foreign, "suite", received, false)).toThrow();
    expect(store.readActiveSuite(sent.uuid)).toEqual(sent);
    expect(store.readSuiteRevision(received.revisionId)).toBeNull();
    expect(store.listCases(foreign)).toHaveLength(0);
    const graph = graphFor([{ kind: "suite", revisionId: seeded.suiteRevision }], store.graphSources());
    const pkg = await readGraphPackage(await writeGraphPackage(graph, assets, {
      history: store.exportHistory(graph.entities.map((entity) => entity.revisionId)),
    }));
    const session = openImport(store, foreign, pkg);
    const view = reviewImport(store, foreign, session);
    expect(view.ready).toBe(false);
    expect(view.problems).toContainEqual(expect.stringContaining("belongs to another project"));
    expect(() => commitPackageImport(store, foreign, session, {}, view.basis)).toThrow();
    expect(store.listCases(foreign)).toHaveLength(0);
    expect(store.readActiveSuite(sent.uuid)).toEqual(sent);
  });

  it("asks before replacing a suite that differs here", async () => {
    const seeded = seed();
    commit(await readGraphPackage(await exported("suite", seeded)));
    const sent = store.readSuiteRevision(seeded.suiteRevision)!;
    const renamed = { ...sent, revisionId: randomUUID(), name: "Their smoke run" };
    store.importEntityRevision(workspace, "suite", renamed, false);
    const pkg = await readGraphPackage(await exported("suite", { ...seeded, suiteRevision: renamed.revisionId }));

    const session = openImport(recipient, recipientWorkspace, pkg);
    const open = reviewImport(recipient, recipientWorkspace, session, {}, vault);
    expect(open.ready).toBe(false);
    expect(open.suites[0]).toMatchObject({ changed: true, choice: null });
    expect(open.suites[0]!.members.map((member) => member.status)).toEqual(["matches your saved case"]);

    commit(pkg, { [renamed.revisionId]: { choice: "keep-mine" } });
    expect(recipient.readSuiteRevision(seeded.suiteRevision)).not.toBeNull();
    expect(recipient.readSuiteRevision(renamed.revisionId)).toBeNull();
    commit(pkg, { [renamed.revisionId]: { choice: "use-incoming" } });
    expect(recipient.readSuiteRevision(renamed.revisionId)?.name).toBe("Their smoke run");
  });

  it.each(["assets/shot-1.png", "datasets/"])("rejects a package without %s", async (missing) => {
    const archive = await JSZip.loadAsync(await exported("case"));
    const manifest = JSON.parse(await archive.file("manifest.json")!.async("string")) as { files: { path: string }[] };
    for (const file of manifest.files.filter((entry) => entry.path.startsWith(missing))) archive.remove(file.path);
    manifest.files = manifest.files.filter((entry) => !entry.path.startsWith(missing));
    archive.file("manifest.json", JSON.stringify(manifest));

    await expect(readGraphPackage(await archive.generateAsync({ type: "nodebuffer" }))).rejects.toThrow(
      /incomplete|missing the approved image/,
    );
  });

  it("rejects a destination carrying credentials and keeps a reviewed absolute one", async () => {
    const uuid = store.createCase(workspace, "NAV-001", "Destination");
    const save = (value: string) => store.saveSnapshot(uuid, {
      schemaVersion: 1, kind: "case", uuid, id: "NAV-001", name: "Destination", revisionId: randomUUID(),
      sections: [{ id: "main", name: "Main", steps: [{ id: "open", kind: "action", action: "goto", value, enabled: true }] }],
    });
    const send = (revisionId: string) =>
      writeGraphPackage(graphFor([{ kind: "case", revisionId }], store.graphSources()), assets);

    await expect(send(save("https://user:secret@example.test/login").revisionId)).rejects.toThrow(/credentials/);
    await expect(send(save("javascript:alert(1)").revisionId)).rejects.toThrow(/destination/);
    const kept = await readGraphPackage(await send(save("https://example.test/login").revisionId));
    expect(kept.entities[0]!.definition).toEqual(store.readActive(uuid));
  });

  it("takes a baseline from a ZIP supplied to a workbook review", async () => {
    const seeded = seed();
    const reading = await readDefinitionWorkbook(
      await writeDefinitionWorkbook(store, workspace, { caseUuids: [store.readRevision(seeded.caseRevision)!.uuid] }),
    );
    if (!reading.ok) throw new Error(reading.problems.map((problem) => problem.reason).join("; "));
    const session = openImport(recipient, recipientWorkspace, reading.graph, reading.placement);
    expect(reviewImport(recipient, recipientWorkspace, session, {}, vault).missingImages).toEqual(["CUST-001"]);

    const supplied = supplyShared(session, await readGraphPackage(await exported("case", seeded)));
    const view = reviewImport(recipient, recipientWorkspace, supplied, {}, vault);
    expect(view.missingImages).toEqual([]);
    commitPackageImport(recipient, recipientWorkspace, supplied, {}, view.basis, vault);
    expect(vault.read("shot-1")).toEqual(IMAGE);
  });
});
