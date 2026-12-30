import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import JSZip from "jszip";
import { expect, test } from "@playwright/test";
import { startEditor } from "../support/editor.js";
import { chooseBundle, confirmImport, openBundle, reviewChanges } from "../support/manager.js";
import { VITE_URL } from "../support/practice.js";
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

async function madeWithFormat(bytes: Buffer, formatVersion: number): Promise<Buffer> {
  const archive = await JSZip.loadAsync(bytes);
  const manifest = JSON.parse(await archive.file("manifest.json")!.async("string")) as Record<string, unknown>;
  archive.file("manifest.json", JSON.stringify({ ...manifest, formatVersion }), { createFolders: false });
  return archive.generateAsync({ type: "nodebuffer" });
}

test("a current package opens and changes nothing until it is confirmed (PKG-01)", async ({ page }) => {
  const editor = await startEditor({ baseUrl: VITE_URL });
  try {
    const definition = simple(randomUUID());
    const graph = graphFor([{ kind: "case", revisionId: definition.revisionId }], sourcesFor(definition));
    const zip = await zipAt("case-v2.zip", await writeGraphPackage(graph, { readAsset: () => null }));

    await openBundle(page, editor, zip);
    await expect(page.getByRole("region", { name: "Bundle summary" })).toBeVisible();
    await reviewChanges(page);
    expect(editor.store.listCases(editor.workspaceId)).toHaveLength(0);
    await confirmImport(page, "1 added.");
    expect(editor.store.readActive(definition.uuid)).toEqual(definition);
  } finally {
    await editor.stop();
  }
});

test("a package that escapes staging or has another version is refused (AT-20, ST-28.2)", async ({ page }) => {
  const editor = await startEditor({ baseUrl: VITE_URL });
  try {
    const definition = simple(randomUUID());
    const graph = graphFor([{ kind: "case", revisionId: definition.revisionId }], sourcesFor(definition));
    const sound = await writeGraphPackage(graph, { readAsset: () => null });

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

    await openBundle(page, editor, await zipAt("sound.zip", sound));
    await page.getByRole("button", { name: "Cancel", exact: true }).click();

    for (const [name, bytes, because] of [
      ["escape.zip", await escaping.generateAsync({ type: "nodebuffer" }), /escape|Unexpected|ZIP path/i],
      ["earlier.zip", await madeWithFormat(sound, 3), /made by an earlier Atomy.*Ask for a new export/],
      ["future.zip", await madeWithFormat(sound, 99), /made by a newer Atomy/],
    ] as const) {
      await openBundle(page, editor, await zipAt(name, bytes));

      await expect(page.getByRole("alert").first()).toContainText(because);
      await expect(page.getByRole("button", { name: "Review changes" })).toHaveCount(0);
      expect(editor.store.listCases(editor.workspaceId)).toHaveLength(0);
    }

    await chooseBundle(page, await zipAt("sound.zip", sound));
    await reviewChanges(page);
    await confirmImport(page, "1 added.");
    expect(editor.store.listCases(editor.workspaceId)).toHaveLength(1);
  } finally {
    await editor.stop();
  }
});
