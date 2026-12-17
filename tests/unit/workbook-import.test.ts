import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { commitImport, planImport, readWorkbook, WorkspaceStore } from "@atomy/backend";
import { PRACTICE_SHEETS, writeWorkbook, type SheetSpec } from "../support/workbooks.js";

let root: string;
let store: WorkspaceStore;
let workspace: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "atomy-import-"));
  store = new WorkspaceStore(join(root, "workspace.sqlite"));
  workspace = store.createWorkspace("Practice").id;
});

afterEach(() => {
  store.close();
  rmSync(root, { recursive: true, force: true });
});

async function reading(sheets: readonly SheetSpec[], name: string) {
  return await readWorkbook(await writeWorkbook(join(root, name), sheets));
}

async function importAll(sheets: readonly SheetSpec[], name: string) {
  const read = await reading(sheets, name);
  const preview = planImport(store, workspace, read);
  const receipt = commitImport(
    store,
    workspace,
    read,
    preview,
    preview.rows.filter((row) => row.decision === "new").map((row) => row.tcid),
  );
  return { read, preview, receipt };
}

describe("import preview (ST-10.3)", () => {
  it("counts tabs, rows and new cases before anything is written", async () => {
    const read = await reading(PRACTICE_SHEETS, "book.xlsx");
    const preview = planImport(store, workspace, read);

    expect(preview.sheets.map((sheet) => [sheet.name, sheet.rowCount])).toEqual([
      ["E2E", 2],
      ["Login", 1],
    ]);
    expect(preview.newCases).toBe(3);
    expect(preview.unchanged).toBe(0);
    expect(preview.conflicts).toBe(0);
    expect(preview.committable).toBe(true);
    // The preview wrote nothing.
    expect(store.listCases(workspace)).toEqual([]);
  });

  it("refuses to commit a workbook that still has problems", async () => {
    const broken: SheetSpec[] = [
      { name: "Login", rows: [["LOGIN-001", "DRS-1", "Login", "", "", "Sign in.", "", ""]] },
    ];
    const read = await reading(broken, "broken.xlsx");
    const preview = planImport(store, workspace, read);

    expect(preview.committable).toBe(false);
    expect(() => commitImport(store, workspace, read, preview, ["LOGIN-001"])).toThrow(
      /cannot be imported/,
    );
    expect(store.listCases(workspace)).toEqual([]);
  });
});

describe("committing an import (AT-01)", () => {
  it("creates one case per confirmed row, with its imported prose and tab position", async () => {
    const { receipt } = await importAll(PRACTICE_SHEETS, "book.xlsx");

    expect(receipt.added).toEqual(["0007", "0008", "LOGIN-001"]);
    const cases = store.listCases(workspace);
    expect(cases.map((row) => row.tcid)).toEqual(["0007", "0008", "LOGIN-001"]);

    const login = store.findByTcid(workspace, "LOGIN-001")!;
    const definition = store.readActive(login.uuid)!;
    expect(definition.reqId).toBe("DRS-2001");
    expect(definition.preconditions).toEqual(["An active test account is available."]);
    const manual = definition.sections[0]!.steps[0]!;
    expect(manual.kind).toBe("manual");
    expect(manual.description).toContain("1. Open the sign-in page.");
    expect(manual.expected).toBe("The dashboard is shown.");

    // The source snapshot records where it came from.
    const snapshot = JSON.parse(login.sourceSnapshot!) as { sheet: string; sheetIndex: number };
    expect(snapshot.sheet).toBe("Login");
    expect(snapshot.sheetIndex).toBe(1);
    expect(
      JSON.parse(store.findByTcid(workspace, "0007")!.sourceSnapshot!).sheetIndex,
    ).toBe(0);
  });

  it("only commits the rows that were confirmed", async () => {
    const read = await reading(PRACTICE_SHEETS, "book.xlsx");
    const preview = planImport(store, workspace, read);
    const receipt = commitImport(store, workspace, read, preview, ["LOGIN-001"]);

    expect(receipt.added).toEqual(["LOGIN-001"]);
    expect(receipt.skipped).toEqual(["0007", "0008"]);
    expect(store.listCases(workspace).map((row) => row.tcid)).toEqual(["LOGIN-001"]);
  });

  it("reimporting the same workbook creates no revision (AT-01)", async () => {
    await importAll(PRACTICE_SHEETS, "first.xlsx");
    const login = store.findByTcid(workspace, "LOGIN-001")!;
    const before = store.history(login.uuid);
    expect(before).toHaveLength(1);

    const again = await reading(PRACTICE_SHEETS, "second.xlsx");
    const preview = planImport(store, workspace, again);

    expect(preview.newCases).toBe(0);
    expect(preview.unchanged).toBe(3);
    expect(preview.committable).toBe(false);
    expect(store.history(login.uuid)).toEqual(before);
  });

  it("a changed Actual Result alone is still unchanged, even after local automation", async () => {
    await importAll(PRACTICE_SHEETS, "first.xlsx");
    const login = store.findByTcid(workspace, "LOGIN-001")!;

    // Local automation: another revision on top of the imported one.
    const automated = store.readActive(login.uuid)!;
    store.saveSnapshot(
      login.uuid,
      {
        ...automated,
        sections: [
          ...automated.sections,
          {
            id: "automated",
            name: "Automated",
            steps: [{ id: "open", kind: "action", enabled: true, action: "goto", value: "/login" }],
          },
        ],
      },
      { expectedActiveRevisionId: login.activeRevisionId },
    );
    const afterAutomation = store.history(login.uuid);
    expect(afterAutomation).toHaveLength(2);

    // Only Actual Result changes in the workbook.
    const withResults = PRACTICE_SHEETS.map((sheet) => ({
      ...sheet,
      rows: sheet.rows.map((row) => [...row.slice(0, 7), "Passed on this build"]),
    }));
    const again = await reading(withResults, "second.xlsx");
    const preview = planImport(store, workspace, again);

    expect(preview.unchanged).toBe(3);
    expect(preview.conflicts).toBe(0);
    // Zero new revisions, and the automation survives.
    expect(store.history(login.uuid)).toEqual(afterAutomation);
    expect(store.readActive(login.uuid)!.sections).toHaveLength(2);
  });

  it("changed business wording is a conflict that writes nothing", async () => {
    await importAll(PRACTICE_SHEETS, "first.xlsx");
    const login = store.findByTcid(workspace, "LOGIN-001")!;
    const before = store.history(login.uuid);

    const edited = PRACTICE_SHEETS.map((sheet) => ({
      ...sheet,
      rows: sheet.rows.map((row) => [...row.slice(0, 6), `${row[6]} Amended.`, ""]),
    }));
    const again = await reading(edited, "second.xlsx");
    const preview = planImport(store, workspace, again);

    expect(preview.conflicts).toBe(3);
    expect(preview.rows[0]?.reason).toContain("has changed in the workbook");
    expect(preview.committable).toBe(false);
    expect(store.history(login.uuid)).toEqual(before);
    expect(store.readActive(login.uuid)!.sections[0]!.steps[0]!.expected).toBe(
      "The dashboard is shown.",
    );
  });

  it("a case created locally under the same TCID is a conflict, not an overwrite", async () => {
    const local = store.createCase(workspace, "LOGIN-001", "Hand-written login");
    store.saveSnapshot(
      local,
      {
        schemaVersion: 1,
        kind: "case",
        uuid: local,
        id: "LOGIN-001",
        name: "Hand-written login",
        revisionId: "00000000-0000-4000-8000-000000000001",
        sections: [{ id: "only", name: "Only", steps: [] }],
      },
      { expectedActiveRevisionId: null },
    );

    const read = await reading(PRACTICE_SHEETS, "book.xlsx");
    const preview = planImport(store, workspace, read);
    const clash = preview.rows.find((row) => row.tcid === "LOGIN-001")!;

    expect(clash.decision).toBe("conflict");
    expect(clash.reason).toContain("not imported from a workbook");

    const receipt = commitImport(store, workspace, read, preview, ["0007", "0008", "LOGIN-001"]);
    expect(receipt.added).toEqual(["0007", "0008"]);
    expect(receipt.skipped).toEqual(["LOGIN-001"]);
    expect(store.readActive(local)!.name).toBe("Hand-written login");
  });

  it("cancelling writes nothing at all", async () => {
    const read = await reading(PRACTICE_SHEETS, "book.xlsx");
    const preview = planImport(store, workspace, read);

    // Confirming no rows is how the editor cancels.
    const receipt = commitImport(store, workspace, read, preview, []);
    expect(receipt.added).toEqual([]);
    expect(store.listCases(workspace)).toEqual([]);
  });
});
