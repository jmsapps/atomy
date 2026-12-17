import { randomUUID } from "node:crypto";
import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import { compareCaseFields, readCasePackage, writeCasePackage } from "../../packages/backend/src/case-package.js";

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
    expect(await readCasePackage(await writeCasePackage(definition))).toEqual(definition);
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
  zip.file("manifest.json", "x".repeat(65_537));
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
