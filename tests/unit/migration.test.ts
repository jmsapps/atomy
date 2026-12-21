import { createHash, randomUUID } from "node:crypto";
import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import {
  cancelMigration,
  confirmMigration,
  describeMigration,
  MigrationRefused,
  stageMigration,
  validateIncoming,
  writeCasePackage,
  writeGraphPackage,
  graphFor,
  type SchemaMigration,
} from "@atomy/backend";
import {
  APP_VERSION,
  ApprovalRefused,
  approveBaseline,
  checkVersions,
  DecisionRefused,
  PACKAGE_FORMAT,
  requireUserDecision,
  SCHEMA_VERSION,
  standingOf,
  type BlockDefinition,
  type CaseDefinition,
  type GraphSources,
  type RenderingFingerprint,
  type ScreenshotCheckpoint,
} from "@atomy/core";

const digest = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex");

function block(): BlockDefinition {
  return {
    schemaVersion: SCHEMA_VERSION,
    kind: "block",
    uuid: randomUUID(),
    id: "BLK-LOGIN",
    name: "Sign in",
    revisionId: randomUUID(),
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

function caseUsing(pinned: BlockDefinition): CaseDefinition {
  return {
    schemaVersion: SCHEMA_VERSION,
    kind: "case",
    uuid: randomUUID(),
    id: "CUST-001",
    name: "Customer search",
    reqId: "REQ-1",
    revisionId: randomUUID(),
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
            blockRef: { uuid: pinned.uuid, revisionId: pinned.revisionId, id: "BLK-LOGIN" },
            bindings: { username: "{credential: qa.username}" },
          },
        ],
      },
    ],
  };
}

function sourcesFor(entities: readonly (BlockDefinition | CaseDefinition)[]): GraphSources {
  const byRevision = new Map(entities.map((entity) => [entity.revisionId, entity]));
  return {
    readCase: (revisionId) => {
      const found = byRevision.get(revisionId);
      return found !== undefined && found.kind === "case" ? found : null;
    },
    readBlock: (revisionId) => {
      const found = byRevision.get(revisionId);
      return found !== undefined && found.kind === "block" ? found : null;
    },
    readDataset: () => null,
    readSuite: () => null,
    assetDigest: () => null,
  };
}

async function graphPackageOf(pinned: BlockDefinition, definition: CaseDefinition): Promise<Buffer> {
  const graph = graphFor([{ kind: "case", revisionId: definition.revisionId }], sourcesFor([pinned, definition]));
  return writeGraphPackage(graph, { readAsset: () => null });
}

/** A controlled fixture: a package claiming a format this build cannot know. */
async function fromTheFuture(): Promise<Buffer> {
  const archive = new JSZip();
  archive.file(
    "manifest.json",
    JSON.stringify({ formatVersion: PACKAGE_FORMAT + 1, producerVersion: "9.9.9", roots: [], files: [] }),
  );
  return archive.generateAsync({ type: "nodebuffer" });
}

describe("version lines move independently", () => {
  it("judges schema and package format separately", () => {
    const report = checkVersions({ schemaVersion: SCHEMA_VERSION, packageFormat: 1, producerVersion: APP_VERSION });
    expect(report.schema.verdict).toBe("current");
    expect(report.package.verdict).toBe("migratable");
    expect(report.verdict).toBe("migratable");
    expect(report.problems).toEqual([]);
  });

  it("refuses a version written by a newer build, on either line", () => {
    const newerFormat = checkVersions({ schemaVersion: SCHEMA_VERSION, packageFormat: PACKAGE_FORMAT + 1 });
    expect(newerFormat.package.verdict).toBe("unsupported");
    expect(newerFormat.schema.verdict).toBe("current");
    expect(newerFormat.package.reason).toContain("newer build");

    const newerSchema = checkVersions({ schemaVersion: SCHEMA_VERSION + 1, packageFormat: PACKAGE_FORMAT });
    expect(newerSchema.schema.verdict).toBe("unsupported");
    expect(newerSchema.package.verdict).toBe("current");
  });

  it("records the producing application without letting it decide readability", () => {
    const report = checkVersions({
      schemaVersion: SCHEMA_VERSION,
      packageFormat: PACKAGE_FORMAT,
      producerVersion: "99.0.0",
    });
    expect(report.producer).toEqual({ found: "99.0.0", current: APP_VERSION, matches: false });
    expect(report.verdict).toBe("current");
    expect(report.problems).toEqual([]);
  });
});

describe("staging a supported migration", () => {
  it("lifts a format 1 package, preserving the original bytes", async () => {
    const pinned = block();
    const definition = caseUsing(pinned);
    const bytes = await writeCasePackage(definition, () => pinned);
    const before = digest(bytes);

    const staged = await stageMigration(bytes);

    expect(staged.summary.ok).toBe(true);
    expect(staged.summary.versions.package.found).toBe(1);
    expect(staged.summary.versions.package.verdict).toBe("migratable");
    expect(staged.summary.steps.map((step) => step.line)).toEqual(["package"]);
    expect(staged.summary.entities.map((entry) => entry.id)).toEqual(["BLK-LOGIN", "CUST-001"]);

    expect(staged.summary.original.sha256).toBe(before);
    expect(staged.summary.original.bytes.equals(bytes)).toBe(true);
    expect(digest(bytes)).toBe(before);
  });

  it("commits only when confirmed, and gives the original back when cancelled", async () => {
    const pinned = block();
    const definition = caseUsing(pinned);
    const bytes = await writeCasePackage(definition, () => pinned);
    const before = digest(bytes);

    const staged = await stageMigration(bytes);
    const cancelled = cancelMigration(staged);
    expect(cancelled.sha256).toBe(before);
    expect(cancelled.bytes.equals(bytes)).toBe(true);
    expect(cancelled.byteLength).toBe(bytes.length);

    const confirmed = confirmMigration(staged);
    expect(confirmed.roots).toEqual([{ kind: "case", revisionId: definition.revisionId }]);
    expect(confirmed.entities.map((entry) => entry.definition.id)).toEqual(["BLK-LOGIN", "CUST-001"]);
    expect(digest(bytes)).toBe(before);
  });

  it("passes a current format 2 package through with no steps", async () => {
    const pinned = block();
    const definition = caseUsing(pinned);
    const staged = await stageMigration(await graphPackageOf(pinned, definition));

    expect(staged.summary.ok).toBe(true);
    expect(staged.summary.steps).toEqual([]);
    expect(staged.summary.regeneratedPins).toEqual([]);
    expect(staged.summary.versions.verdict).toBe("current");
    expect(confirmMigration(staged).entities).toHaveLength(2);
  });
});

describe("a controlled schema migration", () => {
  /** A fixture standing in for a retired shape: a block whose steps were "actions". */
  const renameSteps: SchemaMigration = {
    from: SCHEMA_VERSION - 1,
    to: SCHEMA_VERSION,
    describe: "rename actions to steps",
    apply: (document) => {
      const { actions, ...rest } = document as { actions?: unknown };
      return { ...rest, steps: actions };
    },
  };

  async function olderPackage(): Promise<{ bytes: Buffer; blockRevision: string; caseRevision: string }> {
    const pinned = block();
    const definition = caseUsing(pinned);
    const bytes = await graphPackageOf(pinned, definition);

    // Rewrite the block payload into the retired shape, and re-inventory the archive
    // so the package is internally consistent at the version it claims.
    const archive = await JSZip.loadAsync(bytes);
    const path = `blocks/${pinned.revisionId}.yaml`;
    const source = await archive.file(path)!.async("string");
    const older = source
      .replace(`schemaVersion: ${SCHEMA_VERSION}`, `schemaVersion: ${SCHEMA_VERSION - 1}`)
      .replace("\nsteps:", "\nactions:");
    const payload = Buffer.from(older);
    archive.file(path, payload, { createFolders: false });

    const manifest = JSON.parse(await archive.file("manifest.json")!.async("string")) as {
      files: { path: string; sha256: string; bytes: number }[];
    };
    const entry = manifest.files.find((file) => file.path === path)!;
    entry.sha256 = digest(payload);
    entry.bytes = payload.length;
    archive.file("manifest.json", JSON.stringify(manifest));

    return {
      bytes: await archive.generateAsync({ type: "nodebuffer" }),
      blockRevision: pinned.revisionId,
      caseRevision: definition.revisionId,
    };
  }

  it("migrates, revalidates and regenerates every pin that named the old revision", async () => {
    const { bytes, blockRevision, caseRevision } = await olderPackage();
    const before = digest(bytes);

    const staged = await stageMigration(bytes, [renameSteps]);

    expect(staged.summary.problems).toEqual([]);
    expect(staged.summary.ok).toBe(true);
    expect(staged.summary.steps).toEqual([
      { line: "schema", from: SCHEMA_VERSION - 1, to: SCHEMA_VERSION, describe: "rename actions to steps", subject: "BLK-LOGIN" },
    ]);

    const graph = confirmMigration(staged);
    const migratedBlock = graph.entities.find((entry) => entry.kind === "block")!.definition;
    const migratedCase = graph.entities.find((entry) => entry.kind === "case")!.definition as CaseDefinition;

    expect(migratedBlock.schemaVersion).toBe(SCHEMA_VERSION);
    expect(migratedBlock.revisionId).not.toBe(blockRevision);
    expect(migratedCase.revisionId).not.toBe(caseRevision);

    const pin = migratedCase.sections[0]!.steps[0]!.blockRef!;
    expect(pin.revisionId).toBe(migratedBlock.revisionId);
    expect(graph.roots).toEqual([{ kind: "case", revisionId: migratedCase.revisionId }]);

    const regenerated = staged.summary.regeneratedPins;
    expect(regenerated).toContainEqual({ entity: "BLK-LOGIN", from: blockRevision, to: migratedBlock.revisionId });
    expect(regenerated).toContainEqual({ entity: "CUST-001", from: blockRevision, to: migratedBlock.revisionId });
    expect(regenerated).toContainEqual({ entity: "CUST-001", from: caseRevision, to: migratedCase.revisionId });

    expect(digest(bytes)).toBe(before);
  });

  it("keeps the original bytes when the same migration is cancelled", async () => {
    const { bytes } = await olderPackage();
    const before = digest(bytes);
    const staged = await stageMigration(bytes, [renameSteps]);

    expect(cancelMigration(staged).bytes.equals(bytes)).toBe(true);
    expect(digest(bytes)).toBe(before);
  });

  it("refuses the retired shape when no migration is registered to read it", async () => {
    const { bytes } = await olderPackage();
    const staged = await stageMigration(bytes, []);

    expect(staged.summary.ok).toBe(false);
    expect(staged.migrated).toBeNull();
    // Schema 1 is read natively, so nothing rewrites this payload. What refuses it
    // is its own content: the retired field is named rather than dropped.
    expect(staged.summary.steps).toEqual([]);
    expect(staged.summary.problems.join(" ")).toContain("BLK-LOGIN is not valid:");
    expect(staged.summary.problems.join(" ")).toContain("actions");
    expect(cancelMigration(staged).bytes.equals(bytes)).toBe(true);
    expect(() => confirmMigration(staged)).toThrow(MigrationRefused);
  });

  it("reads a schema the build understands without rewriting its revision identity", async () => {
    const pinned = block();
    const definition = caseUsing(pinned);
    const bytes = await graphPackageOf(pinned, definition);
    const staged = await stageMigration(bytes, []);

    expect(staged.summary.problems).toEqual([]);
    expect(staged.summary.steps).toEqual([]);
    expect(staged.summary.regeneratedPins).toEqual([]);
    expect(staged.summary.entities.map((entry) => entry.revisionId)).toEqual([
      pinned.revisionId,
      definition.revisionId,
    ]);
  });

  it("reports an unknown field a migration failed to account for, rather than dropping it", async () => {
    const { bytes } = await olderPackage();
    const leavesRubbish: SchemaMigration = {
      ...renameSteps,
      apply: (document) => ({ ...renameSteps.apply(document), leftover: "a field this build does not know" }),
    };

    const staged = await stageMigration(bytes, [leavesRubbish]);

    expect(staged.summary.ok).toBe(false);
    expect(staged.summary.problems.join(" ")).toContain("not valid after migration");
    expect(staged.summary.problems.join(" ")).toContain("leftover");
    expect(() => confirmMigration(staged)).toThrow(MigrationRefused);
  });
});

describe("rejecting what cannot be migrated", () => {
  it("refuses a package from a newer build and keeps its bytes", async () => {
    const bytes = await fromTheFuture();
    const staged = await stageMigration(bytes);

    expect(staged.summary.ok).toBe(false);
    expect(staged.migrated).toBeNull();
    expect(staged.summary.problems.join(" ")).toContain("newer build");
    expect(staged.summary.original.bytes.equals(bytes)).toBe(true);
    expect(() => confirmMigration(staged)).toThrow(MigrationRefused);
  });

  it("refuses a file that is not a package at all", async () => {
    const staged = await stageMigration(Buffer.from("not a zip"));
    expect(staged.summary.ok).toBe(false);
    expect(staged.summary.problems.join(" ")).toContain("cannot be read as a package");
  });

  it("summarises everything before any of it is committed", async () => {
    const pinned = block();
    const bytes = await writeCasePackage(caseUsing(pinned), () => pinned);
    const lines = describeMigration((await stageMigration(bytes)).summary).join("\n");

    expect(lines).toContain("Package format 1");
    expect(lines).toContain("carry its pinned blocks as a graph");
    expect(lines).toContain("case CUST-001");
    expect(lines).toContain("block BLK-LOGIN");
  });
});

describe("origin never changes the checks", () => {
  const authored = [
    `schemaVersion: ${SCHEMA_VERSION}`,
    "kind: block",
    `uuid: ${randomUUID()}`,
    "id: BLK-LOGIN",
    "name: Sign in",
    `revisionId: ${randomUUID()}`,
    "inputs: []",
    "steps:",
    "  - id: open",
    "    kind: action",
    "    enabled: true",
    "    action: goto",
    "    value: /login",
    "",
  ].join("\n");

  it("validates a person's, the recorder's and an agent's work identically", () => {
    const results = (["user", "recorder", "agent"] as const).map((origin) =>
      validateIncoming("block", authored, { origin, name: origin }),
    );
    expect(results.every((result) => result.ok)).toBe(true);

    const rejected = (["user", "recorder", "agent"] as const).map((origin) =>
      validateIncoming("block", `${authored}unknownField: 1\n`, { origin, name: origin }),
    );
    expect(rejected.every((result) => !result.ok)).toBe(true);
    const reasons = rejected.map((result) => (result.ok ? "" : result.errors.map((e) => e.reason).join()));
    expect(new Set(reasons).size).toBe(1);
  });

  it("lets an agent propose but not publish", () => {
    expect(standingOf("agent")).toBe("propose");
    expect(standingOf("user")).toBe("publish");
    expect(standingOf("recorder")).toBe("publish");

    const proposed = validateIncoming("block", authored, { origin: "agent", name: "assistant" });
    expect(proposed.ok && proposed.standing).toBe("propose");
  });

  it("keeps import conflict resolution a person's decision", () => {
    expect(() => requireUserDecision("resolve an import conflict", { origin: "agent", name: "assistant" }))
      .toThrow(DecisionRefused);
    expect(() => requireUserDecision("resolve an import conflict", { origin: "user", name: "QA" })).not.toThrow();
  });
});

describe("baseline approval stays explicit", () => {
  const FINGERPRINT: RenderingFingerprint = {
    browser: "chromium",
    platform: "darwin",
    viewport: { width: 1280, height: 720 },
    scale: 1,
    locale: "en-GB",
    timeZone: "UTC",
    colourScheme: "light",
    fonts: "system",
  };

  const checkpoint: ScreenshotCheckpoint = {
    id: "shot-1",
    caption: "the overview",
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
  };

  const image = { assetId: "shot-1", sha256: "a".repeat(64) };

  it("refuses an approval from anything but a person", () => {
    for (const origin of ["agent", "recorder"] as const) {
      expect(() =>
        approveBaseline(
          checkpoint,
          image,
          { reviewer: origin, approvedAt: "2026-01-01T00:00:00.000Z", sourceRunId: "run-1", actor: { origin, name: origin }, revisionId: "rev-1" },
          FINGERPRINT,
        ),
      ).toThrow(DecisionRefused);
    }
  });

  it("refuses an approval against an unpublished draft", () => {
    expect(() =>
      approveBaseline(
        checkpoint,
        image,
        {
          reviewer: "QA",
          approvedAt: "2026-01-01T00:00:00.000Z",
          sourceRunId: "run-1",
          actor: { origin: "user", name: "QA" },
          revisionId: null,
        },
        FINGERPRINT,
      ),
    ).toThrow(ApprovalRefused);
  });

  it("records who approved what, against which revision", () => {
    const approved = approveBaseline(
      checkpoint,
      image,
      {
        reviewer: "QA",
        approvedAt: "2026-01-01T00:00:00.000Z",
        sourceRunId: "run-1",
        actor: { origin: "user", name: "QA" },
        revisionId: "rev-7",
      },
      FINGERPRINT,
    );
    expect(approved.baseline?.revisionId).toBe("rev-7");
    expect(approved.baseline?.reviewerOrigin).toBe("user");
    expect(approved.baseline?.approved).toBe(true);
  });
});
