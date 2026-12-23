import { randomUUID } from "node:crypto";
import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import { compareCaseFields, readCasePackage, writeCasePackage } from "../../packages/backend/src/case-package.js";
import type { BlockDefinition } from "@atomy/core";

const definition = {
  schemaVersion: 1,
  kind: "case",
  uuid: randomUUID(),
  revisionId: randomUUID(),
  id: "LOGIN-001",
  name: "Login",
  sections: [{ id: "login", name: "Login", steps: [] }],
} as const;

describe("standalone case package", () => {
  it("round-trips the exact case and revision identity", async () => {
    expect(await readCasePackage(await writeCasePackage(definition))).toEqual({
      definition,
      blocks: [],
    });
  });

  it.each(["../outside", "/absolute", "undeclared.txt"])("rejects unexpected path %s", async (path) => {
    const zip = new JSZip();
    zip.file(path, "unexpected", { createFolders: false });
    await expect(readCasePackage(await zip.generateAsync({ type: "nodebuffer" }))).rejects.toThrow();
  });

  it("rejects a modified payload", async () => {
    const zip = await JSZip.loadAsync(await writeCasePackage(definition));
    const source = await zip.file("case.yaml")!.async("string");
    zip.file("case.yaml", source.replace("name: Login", "name: Altered"));
    await expect(readCasePackage(await zip.generateAsync({ type: "nodebuffer" }))).rejects.toThrow(/checksum/);
  });

  it("rejects an unsupported manifest version", async () => {
    const zip = await JSZip.loadAsync(await writeCasePackage(definition));
    zip.file("manifest.json", JSON.stringify({ formatVersion: 99 }));
    await expect(readCasePackage(await zip.generateAsync({ type: "nodebuffer" }))).rejects.toThrow(/version/);
  });
});

it("rejects reuse of a revision UUID for different content", async () => {
  const zip = await writeCasePackage(definition);
  await expect(readCasePackage(zip, () => ({ ...definition, name: "Different" }))).rejects.toThrow(/revision UUID/);
});

it("rejects symbolic links", async () => {
  const zip = new JSZip();
  zip.file("case.yaml", "/tmp/file", { unixPermissions: 0o120777 });
  await expect(readCasePackage(await zip.generateAsync({ type: "nodebuffer", platform: "UNIX" })))
    .rejects.toThrow(/regular files/);
});

it("rejects duplicate central directory names", async () => {
  const zip = new JSZip();
  zip.file("case.yaml", "first");
  zip.file("fake.yaml", "second");
  const buffer = await zip.generateAsync({ type: "nodebuffer" });
  const first = buffer.indexOf("fake.yaml");
  buffer.write("case.yaml", first);
  buffer.write("case.yaml", buffer.indexOf("fake.yaml", first + 9));
  await expect(readCasePackage(buffer)).rejects.toThrow(/duplicate/);
});

it("rejects oversized declared output before expanding it", async () => {
  const zip = new JSZip();
  zip.file("manifest.json", "x".repeat(2_000_001));
  await expect(readCasePackage(await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" })))
    .rejects.toThrow(/size limit/);
});

it("requires local navigation to be edited before packaging", async () => {
  await expect(writeCasePackage({ ...definition, sections: [{
    id: "login", name: "Login", steps: [{
      id: "open", kind: "action", action: "goto", value: "http://127.0.0.1:5174/login", enabled: true,
    }],
  }] })).rejects.toThrow(/profile-relative/);
});

it("retains history and rejects stale review or mismatched identity atomically", async () => {
  const { WorkspaceStore } = await import("../../packages/backend/src/workspace-store.js");
  const store = new WorkspaceStore(":memory:");
  try {
    const { id } = store.createWorkspace("Alice");
    expect(store.importCase(id, definition, null)).toBe("added");
    const reviewed = { uuid: definition.uuid, revisionId: definition.revisionId };
    const incoming = { ...definition, revisionId: randomUUID(), name: "Bob's edit" };
    expect(store.importCase(id, incoming, reviewed)).toBe("replaced");
    expect(store.readRevision(definition.revisionId)).toEqual(definition);
    expect(() => store.importCase(id, { ...incoming, revisionId: randomUUID() }, reviewed)).toThrow(/changed/);
    const latest = { uuid: definition.uuid, revisionId: incoming.revisionId };
    const unrelated = { ...definition, uuid: randomUUID(), revisionId: randomUUID() };
    expect(() => store.importCase(id, unrelated, latest)).toThrow(/another case/);
    expect(store.importCase(id, unrelated, latest, "LOGIN-002")).toBe("copied");
    expect(store.findByTcid(id, "LOGIN-002")?.activeNumber).toBe(1);
    expect(store.readActive(definition.uuid)).toEqual(incoming);
    expect(store.history(definition.uuid)).toHaveLength(2);
  } finally { store.close(); }
});

it("compares changed values without counting section moves or revision IDs as field edits", () => {
  const local = {
    ...definition,
    sections: [
      ...definition.sections,
      { id: "verification", name: "Verification", steps: [{
        id: "check", kind: "assert", enabled: true, property: "text", operator: "equals", expected: "Dashboard",
      }] },
    ],
  } as const;
  const incoming = {
    ...local,
    revisionId: randomUUID(),
    sections: [
      { ...local.sections[1], steps: [{ ...local.sections[1].steps[0], expected: "Home" }] },
      local.sections[0],
    ],
  };
  expect(compareCaseFields(local, incoming)).toEqual([
    { field: "Section[verification].Step[check].expected", before: '"Dashboard"', after: '"Home"' },
  ]);
});

describe("a package carries the blocks its case pins (PKG-02)", () => {
  const blockUuid = randomUUID();
  const blockRevision = randomUUID();

  const block: BlockDefinition = {
    schemaVersion: 1,
    kind: "block",
    uuid: blockUuid,
    id: "BLK-LOGIN",
    name: "Sign in",
    revisionId: blockRevision,
    inputs: [{ name: "username", type: "credential", required: true }],
    steps: [
      { id: "open", kind: "action", enabled: true, action: "goto", value: "/login" },
      {
        id: "user",
        kind: "action",
        enabled: true,
        action: "fill",
        target: { role: "textbox", name: "Email" },
        value: "{input: username}",
      },
    ],
  };

  const referencing = {
    ...definition,
    uuid: randomUUID(),
    revisionId: randomUUID(),
    sections: [
      {
        id: "login",
        name: "Login",
        steps: [
          {
            id: "login-1",
            kind: "block" as const,
            enabled: true,
            occurrenceId: "login-1",
            blockRef: { uuid: blockUuid, revisionId: blockRevision, id: "BLK-LOGIN", name: "Sign in" },
            bindings: { username: "{credential: qa.username}" },
          },
        ],
      },
    ],
  };

  const resolve = (binding: { uuid: string; revisionId: string }): BlockDefinition | null =>
    binding.uuid === blockUuid && binding.revisionId === blockRevision ? block : null;

  it("round-trips the case and the exact revision it pinned", async () => {
    const read = await readCasePackage(await writeCasePackage(referencing, resolve));
    expect(read.definition).toEqual(referencing);
    expect(read.blocks).toEqual([block]);
  });

  it("carries the credentials the block needs, not only the case's own", async () => {
    const archive = await writeCasePackage(referencing, resolve);
    const manifest = JSON.parse(
      await (await JSZip.loadAsync(archive)).file("manifest.json")!.async("string"),
    ) as { requirements: { credentials: string[]; blocks: unknown[] } };
    expect(manifest.requirements.credentials).toEqual(["qa.username"]);
    expect(manifest.requirements.blocks).toEqual([
      { uuid: blockUuid, revisionId: blockRevision },
    ]);
  });

  it("carries the published revision a following use resolves to (ST-12.2)", async () => {
    const following = {
      ...referencing,
      sections: referencing.sections.map((section) => ({
        ...section,
        steps: section.steps.map((step) => ({ ...step, blockRef: { ...step.blockRef, follow: "latest" as const } })),
      })),
    };
    const published = { ...block, revisionId: randomUUID() };
    const read = await readCasePackage(await writeCasePackage(following, () => published));
    expect(read.definition).toEqual(following);
    expect(read.blocks).toEqual([published]);
  });

  it("refuses to export a pin it cannot read", async () => {
    await expect(writeCasePackage(referencing, () => null)).rejects.toThrow(
      /pins block BLK-LOGIN revision .* which is not available/,
    );
    await expect(writeCasePackage(referencing)).rejects.toThrow(/not available to export/);
  });

  it("refuses a package whose pinned block was removed from it", async () => {
    const archive = await JSZip.loadAsync(await writeCasePackage(referencing, resolve));
    archive.remove(`blocks/${blockRevision}.yaml`);
    await expect(
      readCasePackage(await archive.generateAsync({ type: "nodebuffer" })),
    ).rejects.toThrow(/missing block BLK-LOGIN/);
  });

  it("refuses a package carrying a block the case does not pin", async () => {
    const archive = await JSZip.loadAsync(await writeCasePackage(definition));
    archive.file(`blocks/${blockRevision}.yaml`, "kind: block\n", { createFolders: false });
    await expect(
      readCasePackage(await archive.generateAsync({ type: "nodebuffer" })),
    ).rejects.toThrow(/does not pin/);
  });

  it("refuses a packaged block that is not the revision the case pins", async () => {
    const archive = await JSZip.loadAsync(await writeCasePackage(referencing, resolve));
    archive.file(
      `blocks/${blockRevision}.yaml`,
      (await archive.file(`blocks/${blockRevision}.yaml`)!.async("string")).replace(
        blockUuid,
        randomUUID(),
      ),
      { createFolders: false },
    );
    await expect(
      readCasePackage(await archive.generateAsync({ type: "nodebuffer" })),
    ).rejects.toThrow(/does not match the revision the case pins|checksum/);
  });
});
