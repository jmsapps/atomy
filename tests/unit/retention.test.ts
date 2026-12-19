import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AssetVault, referencedAssets, WorkspaceStore } from "@atomy/backend";
import type { CaseDefinition } from "@atomy/core";

let root: string;
let store: WorkspaceStore;
let workspace: string;
let vault: AssetVault;

const IMAGE = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
const IMAGE_SHA = createHash("sha256").update(IMAGE).digest("hex");

function caseWithBaseline(uuid: string, assetId: string): CaseDefinition {
  return {
    schemaVersion: 1,
    kind: "case",
    uuid,
    id: "VIS-001",
    name: "Overview looks right",
    revisionId: randomUUID(),
    sections: [
      {
        id: "main",
        name: "Main",
        steps: [
          {
            id: "evidence",
            kind: "screenshot",
            enabled: true,
            caption: "the overview card",
            checkpoint: {
              id: "shot-1",
              caption: "the overview card",
              purpose: "visual",
              framing: "automatic",
              scope: "viewport",
              profile: "desktop",
              viewport: { width: 1280, height: 720 },
              landmarks: [],
              required: [],
              masks: [],
              onFailure: "fail",
              mustAlreadyBeInFrame: false,
              timeoutMs: 10_000,
              recordedScroll: { x: 0, y: 0 },
              baseline: { assetId, sha256: IMAGE_SHA, approved: true },
            },
          },
        ],
      },
    ],
  };
}

/** A run whose evidence is a real file on disk, the way the runner writes one. */
function recordRunWith(caseUuid: string, revisionId: string, startedAt: string): string {
  const runId = randomUUID();
  const evidence = join(root, "runs", `${runId}.png`);
  mkdirSync(join(root, "runs"), { recursive: true });
  writeFileSync(evidence, IMAGE);

  store.recordRun({
    runId,
    caseUuid,
    revisionId,
    tcid: "VIS-001",
    caseName: "Overview looks right",
    environmentLabel: "Practice",
    baseUrl: "http://127.0.0.1:5174",
    startedAt,
    durationMs: 10,
    outcome: "passed",
    reason: null,
    datasetRowId: null,
    profile: "desktop",
    blockPins: [],
    steps: [
      {
        occurrence: `${caseUuid}/main/evidence`,
        stepId: "evidence",
        instruction: "Capture the overview card.",
        status: "passed",
        evidencePath: evidence,
        durationMs: 10,
      },
    ],
  });
  return runId;
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "atomy-retain-"));
  store = new WorkspaceStore(join(root, "workspace.sqlite"));
  workspace = store.createWorkspace("Retention").id;
  vault = new AssetVault(join(root, "vault"));
  vault.stage("shot-1", IMAGE, IMAGE_SHA);
  vault.commitStaged();
});

afterEach(() => {
  store.close();
  rmSync(root, { recursive: true, force: true });
});

describe("deleting and expiring runs (REPORT-02, ST-17.3)", () => {
  function seed(): { caseUuid: string; old: string; recent: string; revisionId: string } {
    const caseUuid = store.createCase(workspace, "VIS-001", "Overview looks right");
    const saved = store.saveSnapshot(caseUuid, caseWithBaseline(caseUuid, "shot-1"));
    const old = recordRunWith(caseUuid, saved.revisionId, "2026-01-01T09:00:00.000Z");
    const recent = recordRunWith(caseUuid, saved.revisionId, "2026-12-18T09:00:00.000Z");
    return { caseUuid, old, recent, revisionId: saved.revisionId };
  }

  it("deletes one run and names the evidence it owned", () => {
    const { caseUuid, old } = seed();
    const files = store.deleteRun(old);

    expect(files).toHaveLength(1);
    expect(store.readRun(old)).toBeNull();
    expect(store.listRuns(caseUuid)).toHaveLength(1);
    // The caller owns removing the files; the store only says which they were.
    expect(existsSync(files[0]!)).toBe(true);
  });

  it("deleting a run leaves the case, its revisions and its baseline alone", () => {
    const { caseUuid, old, revisionId } = seed();
    store.deleteRun(old);

    expect(store.readActive(caseUuid)).not.toBeNull();
    expect(store.readRevision(revisionId)).not.toBeNull();
    expect(store.history(caseUuid)).toHaveLength(1);
    expect(vault.has("shot-1")).toBe(true);
  });

  it("expires runs older than the cutoff and keeps the most recent", () => {
    const { caseUuid, old, recent } = seed();
    const expired = store.expireRuns(workspace, { before: "2026-06-01T00:00:00.000Z" });

    expect(expired.removed).toEqual([old]);
    expect(expired.evidence).toHaveLength(1);
    expect(store.listRuns(caseUuid).map((run) => run.runId)).toEqual([recent]);
  });

  it("never leaves a case with no history, however old its only run is", () => {
    const caseUuid = store.createCase(workspace, "VIS-002", "Only one run");
    const saved = store.saveSnapshot(caseUuid, {
      ...caseWithBaseline(caseUuid, "shot-1"),
      id: "VIS-002",
    });
    recordRunWith(caseUuid, saved.revisionId, "2020-01-01T00:00:00.000Z");

    const expired = store.expireRuns(workspace, { before: "2026-12-18T00:00:00.000Z" });
    expect(expired.removed).toEqual([]);
    expect(store.listRuns(caseUuid)).toHaveLength(1);
  });

  it("keeps as many recent runs per case as retention asks for", () => {
    const { caseUuid } = seed();
    recordRunWith(caseUuid, store.getCase(caseUuid)!.activeRevisionId!, "2026-02-01T09:00:00.000Z");

    const expired = store.expireRuns(workspace, {
      before: "2026-12-01T00:00:00.000Z",
      keepPerCase: 2,
    });
    expect(expired.removed).toHaveLength(1);
    expect(store.listRuns(caseUuid)).toHaveLength(2);
  });

  it("expiry touches no definition, revision or approved image", () => {
    const { caseUuid, revisionId } = seed();
    store.expireRuns(workspace, { before: "2026-06-01T00:00:00.000Z" });

    expect(store.readRevision(revisionId)).not.toBeNull();
    expect(store.history(caseUuid)).toHaveLength(1);
    expect(store.readActive(caseUuid)?.sections[0]?.steps[0]?.checkpoint?.baseline?.sha256).toBe(
      IMAGE_SHA,
    );
    expect(vault.has("shot-1")).toBe(true);
  });

  it("an asset sweep after expiry still keeps the approved image", () => {
    seed();
    store.expireRuns(workspace, { before: "2026-06-01T00:00:00.000Z" });

    const keep = referencedAssets(store, workspace);
    expect(keep.has("shot-1")).toBe(true);
    expect(vault.sweep(keep)).toEqual([]);
    expect(vault.read("shot-1")).toEqual(IMAGE);
  });

  it("leaves unrelated cases in the workspace untouched", () => {
    const { caseUuid } = seed();
    const other = store.createCase(workspace, "OTHER-001", "Something else");
    store.saveSnapshot(other, { ...caseWithBaseline(other, "shot-1"), id: "OTHER-001" });
    recordRunWith(other, store.getCase(other)!.activeRevisionId!, "2026-12-18T10:00:00.000Z");

    store.expireRuns(workspace, { before: "2026-06-01T00:00:00.000Z" });

    expect(store.listRuns(other)).toHaveLength(1);
    expect(store.listCases(workspace).map((row) => row.tcid).sort()).toEqual([
      "OTHER-001",
      "VIS-001",
    ]);
    expect(store.listRuns(caseUuid)).toHaveLength(1);
  });

  it("deleting a run that is not there changes nothing", () => {
    const { caseUuid } = seed();
    expect(store.deleteRun(randomUUID())).toEqual([]);
    expect(store.listRuns(caseUuid)).toHaveLength(2);
  });
});
