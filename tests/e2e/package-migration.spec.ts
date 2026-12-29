import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import JSZip from "jszip";
import { expect, test } from "@playwright/test";
import { startEditor } from "../support/editor.js";
import { chooseBundle, confirmImport, openBundle, reviewChanges } from "../support/manager.js";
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
  };
}

async function zipAt(name: string, bytes: Buffer): Promise<string> {
  const path = join(mkdtempSync(join(tmpdir(), "atomy-migration-")), name);
  writeFileSync(path, bytes);
  return path;
}

test("an older package says it was converted before anything is imported (OPS-03)", async ({ page }) => {
  const editor = await startEditor({ prefillUrl: `${VITE_URL}/login` });
  try {
    const definition = simple(randomUUID());
    const zip = await zipAt("case-v1.zip", await writeCasePackage(definition));

    await openBundle(page, editor, zip);
    await expect(page.getByText("This file was made by an earlier version of Atomy. It was converted when it was opened.")).toBeVisible();
    await reviewChanges(page);
    expect(editor.store.listCases(editor.workspaceId)).toHaveLength(0);
    await confirmImport(page, "1 added.");
    expect(editor.store.readActive(definition.uuid)).toEqual(definition);
  } finally {
    await editor.stop();
  }
});

test("a current package is opened without conversion (OPS-03)", async ({ page }) => {
  const editor = await startEditor({ prefillUrl: `${VITE_URL}/login` });
  try {
    const definition = simple(randomUUID());
    const graph = graphFor([{ kind: "case", revisionId: definition.revisionId }], sourcesFor(definition));
    const zip = await zipAt("case-v2.zip", await writeGraphPackage(graph, { readAsset: () => null }));

    await openBundle(page, editor, zip);
    await expect(page.getByRole("region", { name: "Bundle summary" })).toBeVisible();
    await expect(page.getByText("made by an earlier version")).toHaveCount(0);
    await reviewChanges(page);
    await confirmImport(page, "1 added.");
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

    await openBundle(page, editor, await zipAt("sound.zip", sound));
    await page.getByRole("button", { name: "Cancel", exact: true }).click();

    for (const [name, bytes, because] of [
      ["escape.zip", await escaping.generateAsync({ type: "nodebuffer" }), /escape|Unexpected|ZIP path/i],
      ["future.zip", await future.generateAsync({ type: "nodebuffer" }), /newer build/i],
    ] as const) {
      await openBundle(page, editor, await zipAt(name, bytes));

      await expect(page.getByRole("alert").first()).toContainText(because);
      await expect(page.getByRole("button", { name: "Review changes" })).toHaveCount(0);
      expect(editor.store.listCases(editor.workspaceId)).toHaveLength(0);
    }

    // The same door still accepts a sound package, so the refusals were specific.
    await chooseBundle(page, await zipAt("sound.zip", sound));
    await reviewChanges(page);
    await confirmImport(page, "1 added.");
    expect(editor.store.listCases(editor.workspaceId)).toHaveLength(1);
  } finally {
    await editor.stop();
  }
});
