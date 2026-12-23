import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import JSZip from "jszip";
import { expect, test } from "@playwright/test";
import { startEditor } from "../support/editor.js";
import { VITE_URL } from "../support/practice.js";
import { writeCasePackage } from "../../packages/backend/src/case-package.js";
import { writeGraphPackage, graphFor } from "../../packages/backend/src/graph-package.js";
import type { CaseDefinition, GraphSources } from "@atomy/core";

function simple(uuid: string): CaseDefinition {
  return {
    schemaVersion: 1,
    kind: "case",
    uuid,
    id: "LOGIN-001",
    name: "Login",
    reqId: "REQ-1",
    revisionId: randomUUID(),
    sections: [
      {
        id: "login",
        name: "Login",
        steps: [{ id: "open", kind: "action", action: "goto", value: "/login", enabled: true }],
      },
    ],
  };
}

function sourcesFor(definition: CaseDefinition): GraphSources {
  return {
    readCase: (revisionId) => (revisionId === definition.revisionId ? definition : null),
    readBlock: () => null,
    readDataset: () => null,
    readSuite: () => null,
    assetDigest: () => null,
  };
}

async function zipAt(name: string, bytes: Buffer): Promise<string> {
  const path = join(mkdtempSync(join(tmpdir(), "atomy-migration-")), name);
  writeFileSync(path, bytes);
  return path;
}

test("an older package shows what reading it needed before anything is committed (OPS-03)", async ({ page }) => {
  const editor = await startEditor({ prefillUrl: `${VITE_URL}/login` });
  try {
    const definition = simple(randomUUID());
    const zip = await zipAt("case-v1.zip", await writeCasePackage(definition));

    await page.goto(editor.url);
    await page.getByRole("button", { name: "Library", exact: true }).click();
    await page.getByLabel("Import case ZIP").setInputFiles(zip);

    const summary = page.getByRole("list", { name: "Versions and migration" });
    await expect(summary).toContainText("Package format 1");
    await expect(summary).toContainText("carry its pinned blocks as a graph");
    await expect(summary).toContainText("Definition schema 1");

    // Nothing has been written: the summary is shown before the decision.
    expect(editor.store.listCases(editor.workspaceId)).toHaveLength(0);

    await page.getByRole("button", { name: "Cancel import", exact: true }).last().click();
    expect(editor.store.listCases(editor.workspaceId)).toHaveLength(0);

    await page.getByLabel("Import case ZIP").setInputFiles(zip);
    await page.getByRole("button", { name: "Confirm import" }).click();
    await expect(page.getByText("Case package imported: LOGIN-001 added.")).toBeVisible();
    expect(editor.store.readActive(definition.uuid)).toEqual(definition);
  } finally {
    await editor.stop();
  }
});

test("a current package needs no migration and says so (OPS-03)", async ({ page }) => {
  const editor = await startEditor({ prefillUrl: `${VITE_URL}/login` });
  try {
    const definition = simple(randomUUID());
    const graph = graphFor([{ kind: "case", revisionId: definition.revisionId }], sourcesFor(definition));
    const zip = await zipAt("case-v2.zip", await writeGraphPackage(graph, { readAsset: () => null }));

    await page.goto(editor.url);
    await page.getByRole("button", { name: "Library", exact: true }).click();
    await page.getByLabel("Import case ZIP").setInputFiles(zip);

    const summary = page.getByRole("list", { name: "Versions and migration" });
    await expect(summary).toContainText("Package format 2 is current");
    await expect(summary).not.toContainText("carry its pinned blocks as a graph");

    await page.getByRole("button", { name: "Confirm import" }).click();
    await expect(page.getByText("Case package imported: LOGIN-001 added.")).toBeVisible();
    expect(editor.store.readActive(definition.uuid)).toEqual(definition);
  } finally {
    await editor.stop();
  }
});

test("a package that escapes staging or names an unknown version is refused (AT-20)", async ({ page }) => {
  const editor = await startEditor({ prefillUrl: `${VITE_URL}/login` });
  try {
    const definition = simple(randomUUID());
    const graph = graphFor([{ kind: "case", revisionId: definition.revisionId }], sourcesFor(definition));
    const sound = await writeGraphPackage(graph, { readAsset: () => null });

    // A path that would land outside the staging folder, declared by the manifest.
    const escaping = await JSZip.loadAsync(sound);
    const payload = Buffer.from("kind: case\n");
    escaping.file("../escape.yaml", payload, { createFolders: false });
    const manifest = JSON.parse(await escaping.file("manifest.json")!.async("string")) as {
      files: { path: string; sha256: string; bytes: number }[];
    };
    manifest.files.push({
      path: "../escape.yaml",
      sha256: createHash("sha256").update(payload).digest("hex"),
      bytes: payload.length,
    });
    escaping.file("manifest.json", JSON.stringify(manifest), { createFolders: false });

    // A format this build has no migration for.
    const future = await JSZip.loadAsync(sound);
    const ahead = JSON.parse(await future.file("manifest.json")!.async("string")) as {
      formatVersion: number;
    };
    ahead.formatVersion = 99;
    future.file("manifest.json", JSON.stringify(ahead), { createFolders: false });

    await page.goto(editor.url);
    await page.getByRole("button", { name: "Library", exact: true }).click();

    for (const [name, bytes, because] of [
      ["escape.zip", await escaping.generateAsync({ type: "nodebuffer" }), /escape|Unexpected|ZIP path/i],
      ["future.zip", await future.generateAsync({ type: "nodebuffer" }), /newer build/i],
    ] as const) {
      await page.getByLabel("Import case ZIP").setInputFiles(await zipAt(name, bytes));

      // Refused before commit: an actionable diagnostic, no review to confirm, no writes.
      await expect(page.getByRole("alert").first()).toContainText(because);
      await expect(page.getByRole("list", { name: "Versions and migration" })).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Confirm import" })).toHaveCount(0);
      expect(editor.store.listCases(editor.workspaceId)).toHaveLength(0);
    }

    // The same door still accepts a sound package, so the refusals were specific.
    await page.getByLabel("Import case ZIP").setInputFiles(await zipAt("sound.zip", sound));
    await page.getByRole("button", { name: "Confirm import" }).click();
    await expect(page.getByText("Case package imported: LOGIN-001 added.")).toBeVisible();
    expect(editor.store.listCases(editor.workspaceId)).toHaveLength(1);
  } finally {
    await editor.stop();
  }
});
