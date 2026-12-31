import { expect, test } from "@playwright/test";
import { createHash, randomUUID } from "node:crypto";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  AssetVault,
  captureCheck,
  comparePngs,
  graphFor,
  importGraph,
  readGraphPackage,
  WorkspaceStore,
  writeGraphPackage,
  type AssetSource,
} from "@atomy/backend";
import {
  approveBaseline,
  checkBaseline,
  type CaseDefinition,
  type RenderingFingerprint,
  type Step,
} from "@atomy/core";
import { PRACTICE_ACCOUNT, VITE_URL } from "../support/practice.js";
import { openRecorderTarget, type RecorderHarness } from "../support/recorder.js";

let harness: RecorderHarness;
let root: string;

const FINGERPRINT: RenderingFingerprint = {
  browser: "chromium",
  platform: "test",
  viewport: { width: 1280, height: 720 },
  scale: 1,
  locale: "en-GB",
  timeZone: "UTC",
  colourScheme: "light",
  fonts: "system",
};

const OVERVIEW: Step = {
  id: "overview",
  kind: "assert",
  enabled: true,
  property: "visibility",
  operator: "visible",
  target: { role: "heading", name: "Overview" },
  screenshot: { area: "viewport", caption: "the overview card" },
};

async function capture(name: string, check: Step = OVERVIEW): Promise<string> {
  const path = join(root, name);
  await captureCheck(harness.page, check, { path, echoes: [] });
  return path;
}

async function dashboard(): Promise<RecorderHarness> {
  harness = await openRecorderTarget(`${VITE_URL}/login`);
  harness.session.setArtifactsRoot(join(root, "previews"));
  const page = harness.page;
  await page.getByLabel("Email", { exact: true }).fill(PRACTICE_ACCOUNT.email);
  await page.getByLabel("Password", { exact: true }).fill(PRACTICE_ACCOUNT.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.getByRole("heading", { name: "Recent activity" }).waitFor();
  return harness;
}

const digest = (file: string): string =>
  createHash("sha256").update(readFileSync(file)).digest("hex");

test.beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "atomy-visual-"));
});

test.afterEach(async () => {
  await harness?.stop();
  rmSync(root, { recursive: true, force: true });
});

test("needs review, then passes, then fails with a diff (ST-16.5, AT-09)", async () => {
  await dashboard();

  // --- 1. No baseline yet: Needs review, and the run does not invent one -------
  expect(checkBaseline(OVERVIEW, FINGERPRINT).status).toBe("missing");

  const first = await capture("run-1.png");
  expect(checkBaseline(OVERVIEW, FINGERPRINT).status).toBe("missing");

  // --- 2. Approve explicitly, from that run ------------------------------------
  const vault = new AssetVault(join(root, "vault"));
  vault.stage("shot-1", readFileSync(first), digest(first));
  vault.commitStaged();

  const approved: Step = {
    ...OVERVIEW,
    screenshot: approveBaseline(
      OVERVIEW,
      { assetId: "shot-1", sha256: digest(first) },
      {
        reviewer: "QA",
        approvedAt: new Date(0).toISOString(),
        sourceRunId: "run-1",
        actor: { origin: "user", name: "QA" },
        revisionId: "rev-1",
      },
      FINGERPRINT,
    ),
  };
  expect(checkBaseline(approved, FINGERPRINT).status).toBe("ready");

  // --- 3. Rerun unchanged: the pixels match ------------------------------------
  const second = await capture("run-2.png", approved);
  const match = await comparePngs(harness.page, vault.path("shot-1"), second, {
    diffPath: join(root, "diff-2.png"),
  });
  expect(match.incomparable).toBeNull();
  expect(match.differing).toBe(0);
  expect(match.matched).toBe(true);
  // Nothing to look at, so no diff is written.
  expect(match.diffPath).toBeNull();

  // --- 4. Change one visible component: failure with a diff --------------------
  await harness.page.evaluate(() => {
    const overview = [...document.querySelectorAll("h2")].find(
      (node) => node.textContent?.trim() === "Overview",
    )!;
    // A sibling paragraph, so the required heading itself is untouched.
    overview.nextElementSibling!.textContent = "This copy changed in the new build.";
  });

  const third = await capture("run-3.png", approved);
  const mismatch = await comparePngs(harness.page, vault.path("shot-1"), third, {
    diffPath: join(root, "diff-3.png"),
  });

  expect(mismatch.matched).toBe(false);
  expect(mismatch.differing).toBeGreaterThan(0);
  expect(existsSync(mismatch.diffPath!)).toBe(true);

  // SHOT-06: expected, actual and diff are all there to look at, and the approved
  // image is unchanged after the failure.
  for (const file of [vault.path("shot-1"), third, mismatch.diffPath!]) {
    expect(existsSync(file)).toBe(true);
  }
  expect(digest(vault.path("shot-1"))).toBe(approved.screenshot!.baseline!.sha256);
});

test("images of different sizes are reported, not compared (SHOT-06)", async () => {
  await dashboard();
  const fullPage = await capture("full-page.png", { ...OVERVIEW, screenshot: { area: "fullPage" } });
  const viewport = await capture("viewport.png");

  const comparison = await comparePngs(harness.page, fullPage, viewport);
  expect(comparison.matched).toBe(false);
  expect(comparison.incomparable).toContain("different sizes");
  expect(comparison.diffPath).toBeNull();
});

test("an approved image travels with its case and still matches (AT-11, ST-16.5)", async () => {
  await dashboard();
  const store = new WorkspaceStore(join(root, "author.sqlite"));
  const workspace = store.createWorkspace("Author").id;
  const vault = new AssetVault(join(root, "vault"));

  const captured = await capture("baseline.png");
  vault.stage("shot-1", readFileSync(captured), digest(captured));
  vault.commitStaged();

  const approved: Step = {
    ...OVERVIEW,
    screenshot: approveBaseline(
      OVERVIEW,
      { assetId: "shot-1", sha256: digest(captured) },
      {
        reviewer: "QA",
        approvedAt: new Date(0).toISOString(),
        sourceRunId: "run-1",
        actor: { origin: "user", name: "QA" },
        revisionId: "rev-1",
      },
      FINGERPRINT,
    ),
  };

  const caseUuid = store.createCase(workspace, "VIS-001", "Overview looks right");
  const definition: CaseDefinition = {
    schemaVersion: 1,
    kind: "case",
    uuid: caseUuid,
    id: "VIS-001",
    name: "Overview looks right",
    revisionId: randomUUID(),
    sections: [
      {
        id: "main",
        name: "Main",
        steps: [
          approved,
        ],
      },
    ],
  };
  const saved = store.saveSnapshot(caseUuid, definition);

  // PKG-02: the exact approved image travels with the case.
  const assets: AssetSource = { readAsset: (id) => vault.read(id) };
  const graph = graphFor([{ kind: "case", revisionId: saved.revisionId }], store.graphSources());
  const pkg = await readGraphPackage(await writeGraphPackage(graph, assets));
  expect(pkg.assets).toHaveLength(1);
  expect(createHash("sha256").update(pkg.assets[0]!.bytes).digest("hex")).toBe(
    approved.screenshot!.baseline!.sha256,
  );

  // The recipient lands it and compares against the same bytes.
  const recipient = new WorkspaceStore(join(root, "recipient.sqlite"));
  const recipientWorkspace = recipient.createWorkspace("Recipient").id;
  const recipientVault = new AssetVault(join(root, "recipient-vault"));
  importGraph(
    recipient,
    recipientWorkspace,
    pkg,
    { accept: pkg.entities.map((entity) => entity.definition.revisionId) },
    recipientVault,
  );

  expect(recipientVault.has("shot-1")).toBe(true);
  const landed = recipient.readActive(caseUuid)!;
  const landedCheck = landed.sections[0]!.steps[0]!;
  expect(checkBaseline(landedCheck, FINGERPRINT).status).toBe("ready");

  const replay = await capture("replay.png", landedCheck);
  const comparison = await comparePngs(harness.page, recipientVault.path("shot-1"), replay);
  expect(comparison.differing).toBe(0);
  expect(comparison.matched).toBe(true);

  // An incompatible profile is Needs review, not a silent pass or failure.
  expect(
    checkBaseline(landedCheck, { ...FINGERPRINT, colourScheme: "dark" }).status,
  ).toBe("incompatible");

  store.close();
  recipient.close();
});

test("a failed run never rewrites the approved image (SHOT-06)", async () => {
  await dashboard();
  const vault = new AssetVault(join(root, "vault"));
  const captured = await capture("baseline.png");
  vault.stage("shot-1", readFileSync(captured), digest(captured));
  vault.commitStaged();
  const before = digest(vault.path("shot-1"));

  // The page changes and the run fails its comparison.
  await harness.page.evaluate(() => {
    const overview = [...document.querySelectorAll("h2")].find(
      (node) => node.textContent?.trim() === "Overview",
    )!;
    overview.nextElementSibling!.textContent = "Something else entirely.";
  });
  const rerun = await capture("rerun.png");
  const comparison = await comparePngs(harness.page, vault.path("shot-1"), rerun, {
    diffPath: join(root, "diff.png"),
  });
  expect(comparison.matched).toBe(false);

  // The approved asset is byte-identical, and the run evidence is a separate file.
  expect(digest(vault.path("shot-1"))).toBe(before);
  copyFileSync(rerun, join(root, "evidence.png"));
  expect(digest(join(root, "evidence.png"))).not.toBe(before);
});
