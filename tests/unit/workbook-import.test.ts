import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  commitPackageImport,
  openImport,
  readDefinitionWorkbook,
  reviewImport,
  WorkspaceStore,
  type DefinitionWorkbook,
} from "@atomy/backend";
import { SPEC_YAML, workbookBytes, type SheetRows } from "../support/executable-workbook.js";

let store: WorkspaceStore;
let workspaceId: string;

beforeEach(() => {
  store = new WorkspaceStore(":memory:");
  workspaceId = store.createWorkspace("Practice").id;
});

afterEach(() => store.close());

async function read(sheets: readonly SheetRows[]): Promise<DefinitionWorkbook> {
  return readDefinitionWorkbook(await workbookBytes(sheets));
}

const sheet = (...yaml: string[]): SheetRows => ({ name: "Login", rows: yaml.map((value) => [value]) });

async function reasons(sheets: readonly SheetRows[]): Promise<string> {
  const reading = await read(sheets);
  expect(reading.ok).toBe(false);
  expect(store.listCases(workspaceId)).toEqual([]);
  return reading.ok ? "" : reading.problems.map((problem) => `${problem.sheet} ${problem.row} ${problem.column} ${problem.path} ${problem.reason}`).join("\n");
}

describe("reading executable rows (XLSX-02, ST-17.2)", () => {
  it("opens the specification example from YAML alone and imports it once", async () => {
    const reading = await read([sheet(SPEC_YAML)]);
    if (!reading.ok) throw new Error(JSON.stringify(reading.problems));
    const session = openImport(store, workspaceId, reading.graph, reading.placement);
    expect(store.listCases(workspaceId)).toEqual([]);

    commitPackageImport(store, workspaceId, session, {}, reviewImport(store, workspaceId, session).basis);
    const [row] = store.listCases(workspaceId);
    expect(row!.tcid).toBe("0007");
    expect(store.listGroups(workspaceId).map((group) => group.name)).toEqual(["Login"]);
    expect(store.readActive(row!.uuid)!.sections[0]!.instructions).toEqual([{
      id: "verify-login", enabled: true, text: "Open the login page.",
      expectedResult: "The Sign in heading is visible.", operationIds: ["open", "heading"],
    }]);

    const again = openImport(store, workspaceId, reading.graph, reading.placement);
    expect(reviewImport(store, workspaceId, again).items[0]).toMatchObject({ outcome: "unchanged", choice: "skip" });
  });

  it.each([
    ["an unknown schema", SPEC_YAML.replace("schemaVersion: 2", "schemaVersion: 9"), "case.schemaVersion unsupported schema version"],
    ["an unknown format", SPEC_YAML.replace("formatVersion: 2", "formatVersion: 3"), "formatVersion unsupported version"],
    ["a dangling resolution", SPEC_YAML.replace("resolutions: []", "resolutions: [{occurrence: gone, uuid: x, revisionId: y}]"), "resolutions.gone this resolution matches no reference"],
    ["a contradictory parent", SPEC_YAML.replace("parentRevisionIds: []", "parentRevisionIds: [b8605fad-e6f3-4f82-a379-03c3a0dc880d]"), "history"],
    ["a YAML alias", SPEC_YAML.replace("name: Login\n  order", "name: &a Login\n  order"), "anchors and aliases"],
  ])("rejects %s without writing", async (_name, yaml, expected) => {
    expect(await reasons([sheet(yaml)])).toContain(expected);
  });

  it("rejects formulas, a reused revision, a repeated TCID and a missing cell by sheet and row", async () => {
    expect(await reasons([sheet(SPEC_YAML, SPEC_YAML.replace("Sign-in page is available", "Other"))]))
      .toContain("Login 3 YAML revisionId revision b8605fad-e6f3-4f82-a379-03c3a0dc880d has contradictory content");
    expect(await reasons([sheet(SPEC_YAML, SPEC_YAML)])).toContain("0007 already appears on Login row 2");
    expect(await reasons([{ name: "Login", headers: ["TCID", "YAML"], rows: [["0007", { formula: "A1" }]] }]))
      .toContain("Login 2 YAML null a formula is not allowed");
    expect(await reasons([{ name: "Login", headers: ["TCID", "YAML"], rows: [["0007", ""]] }])).toContain("the YAML is missing");
    expect(await reasons([{ name: "Login", headers: ["TCID", "Test steps"], rows: [["0007", "Sign in."]] }]))
      .toContain("Prose-only files cannot be imported");
  });

  it("separates a missing baseline image from a malformed definition and names the ZIP", async () => {
    const sha = "a".repeat(64);
    const withBaseline = SPEC_YAML
      .replace("              operator: visible\n", `              operator: visible
            - id: shot
              kind: screenshot
              enabled: true
              caption: Sign in
              checkpoint:
                id: shot
                caption: Sign in
                purpose: visual
                framing: automatic
                scope: viewport
                profile: desktop
                viewport: {width: 1280, height: 720}
                landmarks: []
                required: []
                masks: []
                onFailure: fail
                mustAlreadyBeInFrame: false
                timeoutMs: 1000
                recordedScroll: {x: 0, y: 0}
                baseline: {assetId: baseline-1, sha256: ${sha}, approved: false}
`)
      .replace("assets: []", `assets: [{assetId: baseline-1, sha256: ${sha}, mediaType: image/png}]`);

    const reading = await read([sheet(withBaseline)]);
    if (!reading.ok) throw new Error(JSON.stringify(reading.problems));
    expect(reading.notes.join()).toContain("0007: 1 baseline image(s) are not here. Import the full ZIP");
  });
});
