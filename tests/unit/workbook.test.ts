import ExcelJS from "exceljs";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  commitPackageImport,
  openImport,
  readDefinitionWorkbook,
  readWorkbook,
  reviewImport,
  sameSource,
  snapshotOf,
  TEMPLATE_HEADERS,
  WorkspaceStore,
  writeDefinitionWorkbook,
  type PackageDecisions,
} from "@atomy/backend";
import { MULTILINE_STEPS, PRACTICE_SHEETS, writeWorkbook, type SheetSpec } from "../support/workbooks.js";

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "atomy-workbook-"));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

async function read(sheets: readonly SheetSpec[], name = "book.xlsx") {
  const file = await writeWorkbook(join(root, name), sheets);
  return await readWorkbook(file);
}

describe("reading the fixed template (ST-10.1)", () => {
  it("reads both tabs in order with their rows", async () => {
    const reading = await read(PRACTICE_SHEETS);

    expect(reading.ok, JSON.stringify(reading.problems)).toBe(true);
    expect(reading.sheets.map((sheet) => sheet.name)).toEqual(["E2E", "Login"]);
    expect(reading.sheets.map((sheet) => sheet.index)).toEqual([0, 1]);
    expect(reading.sheets.map((sheet) => sheet.rowCount)).toEqual([2, 1]);
    expect(reading.rows.map((row) => row.tcid)).toEqual(["0007", "0008", "LOGIN-001"]);
  });

  it("preserves a displayed identifier with its leading zeros", async () => {
    const reading = await read(PRACTICE_SHEETS);
    const first = reading.rows[0]!;
    expect(first.tcid).toBe("0007");
    expect(first.reqId).toBe("DRS-1041");
  });

  it("preserves multiline prose exactly", async () => {
    const reading = await read(PRACTICE_SHEETS);
    const login = reading.rows.find((row) => row.tcid === "LOGIN-001")!;
    expect(login.steps).toBe(MULTILINE_STEPS);
    expect(login.steps.split("\n")).toHaveLength(3);
    expect(login.expected).toBe("The dashboard is shown.");
  });

  it("accepts a blank Actual Result and ignores any prior observation", async () => {
    const withOldResult: SheetSpec[] = [
      {
        name: "Login",
        rows: [
          [
            "LOGIN-001",
            "DRS-2001",
            "Successful login",
            "",
            "",
            MULTILINE_STEPS,
            "The dashboard is shown.",
            "Passed on 3 March",
          ],
        ],
      },
    ];
    const reading = await read(withOldResult);
    expect(reading.ok).toBe(true);
    expect(reading.rows[0]?.actualResult).toBe("");
  });

  it("ignores empty rows rather than counting them", async () => {
    const sparse: SheetSpec[] = [
      {
        name: "Login",
        rows: [
          ["LOGIN-001", "DRS-2001", "Successful login", "", "", "Sign in.", "The dashboard.", ""],
          ["", "", "", "", "", "", "", ""],
          ["LOGIN-002", "DRS-2002", "Rejected login", "", "", "Use a bad password.", "It is refused.", ""],
        ],
      },
    ];
    const reading = await read(sparse);
    expect(reading.ok).toBe(true);
    expect(reading.sheets[0]?.rowCount).toBe(2);
    expect(reading.rows).toHaveLength(2);
  });

  it("excludes a sheet whose headers do not match, naming the column", async () => {
    const wrong: SheetSpec[] = [
      {
        name: "Notes",
        headers: ["TCID", "Requirement", ...TEMPLATE_HEADERS.slice(2)],
        rows: [["0001", "DRS-1", "A case", "", "", "Do it.", "It works.", ""]],
      },
      PRACTICE_SHEETS[1]!,
    ];
    const reading = await read(wrong);

    const excluded = reading.sheets.find((sheet) => sheet.name === "Notes")!;
    expect(excluded.included).toBe(false);
    expect(excluded.reason).toContain("Req ID");
    expect(reading.problems[0]?.sheet).toBe("Notes");
    expect(reading.problems[0]?.row).toBe(1);
    // The valid sheet still reads.
    expect(reading.rows.map((row) => row.tcid)).toEqual(["LOGIN-001"]);
  });

  it("reports when no sheet matches the template at all", async () => {
    const reading = await read([
      { name: "Nothing", headers: ["A", "B"], rows: [["x", "y"]] },
    ]);
    expect(reading.ok).toBe(false);
    expect(reading.problems.some((problem) => problem.reason.includes("no worksheet"))).toBe(true);
    expect(reading.rows).toEqual([]);
  });

  it("rejects a duplicate TCID across tabs, naming both places", async () => {
    const clashing: SheetSpec[] = [
      PRACTICE_SHEETS[1]!,
      {
        name: "Regression",
        rows: [["LOGIN-001", "DRS-9", "A clash", "", "", "Do it.", "It works.", ""]],
      },
    ];
    const reading = await read(clashing);

    expect(reading.ok).toBe(false);
    const clash = reading.problems.find((problem) => problem.column === "TCID")!;
    expect(clash.sheet).toBe("Regression");
    expect(clash.row).toBe(2);
    expect(clash.reason).toContain("Login row 2");
    // Only the first occurrence is kept.
    expect(reading.rows.filter((row) => row.tcid === "LOGIN-001")).toHaveLength(1);
  });

  it("rejects a formula rather than evaluating it", async () => {
    const withFormula: SheetSpec[] = [
      {
        name: "Login",
        rows: [["LOGIN-001", "DRS-2001", "Successful login", "", "", "Sign in.", "The dashboard.", ""]],
        formulaAt: [0, 6, "CONCATENATE(\"The \",\"dashboard\")"],
      },
    ];
    const reading = await read(withFormula);

    expect(reading.ok).toBe(false);
    const problem = reading.problems[0]!;
    expect(problem.column).toBe("Expected");
    expect(problem.row).toBe(2);
    expect(problem.reason).toContain("formula");
    expect(reading.rows).toEqual([]);
  });

  it("reports a missing required value by sheet, row and column", async () => {
    const missing: SheetSpec[] = [
      {
        name: "Login",
        rows: [["LOGIN-001", "DRS-2001", "Successful login", "", "", "Sign in.", "", ""]],
      },
    ];
    const reading = await read(missing);

    expect(reading.ok).toBe(false);
    expect(reading.problems).toEqual([
      { sheet: "Login", row: 2, column: "Expected", reason: "Expected is required" },
    ]);
    expect(reading.rows).toEqual([]);
  });

  it("reports every missing required column on one row", async () => {
    const bare: SheetSpec[] = [
      { name: "Login", rows: [["", "", "", "something", "", "", "", ""]] },
    ];
    const reading = await read(bare);
    expect(reading.problems.map((problem) => problem.column)).toEqual([
      "TCID",
      "Req ID",
      "Test case name",
      "Test steps",
      "Expected",
    ]);
  });
});

describe("source snapshots (LIB-04)", () => {
  it("captures the first seven values and the tab", async () => {
    const reading = await read(PRACTICE_SHEETS);
    const snapshot = snapshotOf(reading.rows[0]!);
    expect(snapshot.sheet).toBe("E2E");
    expect(snapshot.sheetIndex).toBe(0);
    expect(snapshot.values).toHaveLength(7);
    expect(snapshot.values[0]).toBe("0007");
  });

  it("treats a changed Actual Result as the same source", async () => {
    const first = await read(PRACTICE_SHEETS, "one.xlsx");
    const withResult = PRACTICE_SHEETS.map((sheet) => ({
      ...sheet,
      rows: sheet.rows.map((row) => [...row.slice(0, 7), "Passed"]),
    }));
    const second = await read(withResult, "two.xlsx");

    expect(sameSource(snapshotOf(first.rows[0]!), snapshotOf(second.rows[0]!))).toBe(true);
  });

  it("treats changed business wording as a different source", async () => {
    const first = await read(PRACTICE_SHEETS, "one.xlsx");
    const edited = PRACTICE_SHEETS.map((sheet) => ({
      ...sheet,
      rows: sheet.rows.map((row) => [...row.slice(0, 6), `${row[6]} Amended.`, ""]),
    }));
    const second = await read(edited, "two.xlsx");

    expect(sameSource(snapshotOf(first.rows[0]!), snapshotOf(second.rows[0]!))).toBe(false);
  });

  it("treats a move to another tab as a different source", async () => {
    const first = await read(PRACTICE_SHEETS, "one.xlsx");
    const moved = await read(
      [{ ...PRACTICE_SHEETS[0]!, name: "Renamed" }, PRACTICE_SHEETS[1]!],
      "two.xlsx",
    );
    expect(sameSource(snapshotOf(first.rows[0]!), snapshotOf(moved.rows[0]!))).toBe(false);
  });
});

describe("exchanging executable workbooks (XLSX-03, ST-17.3)", () => {
  let alice: WorkspaceStore;
  let bob: WorkspaceStore;
  let aliceWorkspace: string;
  let bobWorkspace: string;

  beforeEach(() => {
    alice = new WorkspaceStore(":memory:");
    bob = new WorkspaceStore(":memory:");
    aliceWorkspace = alice.createWorkspace("Alice").id;
    bobWorkspace = bob.createWorkspace("Bob").id;
  });

  afterEach(() => {
    alice.close();
    bob.close();
  });

  function create(tcid: string, group: string): string {
    const uuid = alice.createCase(aliceWorkspace, tcid, tcid);
    const groupId = alice.listGroups(aliceWorkspace).find((entry) => entry.name === group)?.id ?? alice.createGroup(aliceWorkspace, group);
    alice.moveCase(aliceWorkspace, uuid, groupId);
    alice.saveSnapshot(uuid, {
      schemaVersion: 2, kind: "case", uuid, id: tcid, name: tcid, revisionId: randomUUID(),
      sections: [{ id: "main", name: "Main", steps: [{ id: "open", kind: "action", action: "goto", enabled: true, value: "/login" }] }],
    });
    return uuid;
  }

  async function send(
    from: WorkspaceStore, fromWorkspace: string, to: WorkspaceStore, toWorkspace: string, bytes?: Buffer,
  ) {
    const file = bytes ?? (await writeDefinitionWorkbook(from, fromWorkspace));
    const reading = await readDefinitionWorkbook(file);
    if (!reading.ok) throw new Error(JSON.stringify(reading.problems));
    const session = openImport(to, toWorkspace, reading.graph, reading.placement);
    const commit = (decisions: PackageDecisions = {}) =>
      commitPackageImport(to, toWorkspace, session, decisions, reviewImport(to, toWorkspace, session, decisions).basis);
    return { view: reviewImport(to, toWorkspace, session), commit };
  }

  const groupNames = (store: WorkspaceStore, workspaceId: string) => store.listGroups(workspaceId).map((group) => group.name);

  it("reproduces group order, updates forward and never rolls back to an older file", async () => {
    const login = create("LOGIN-001", "Zebra");
    create("CUST-001", "Alpha");
    const original = await writeDefinitionWorkbook(alice, aliceWorkspace);

    (await send(alice, aliceWorkspace, bob, bobWorkspace, original)).commit();
    expect(groupNames(bob, bobWorkspace)).toEqual(["Zebra", "Alpha"]);

    bob.saveSnapshot(login, { ...bob.readActive(login)!, name: "Reviewed" });
    const back = await send(bob, bobWorkspace, alice, aliceWorkspace);
    expect(back.view.items.find((item) => item.id === "LOGIN-001")).toMatchObject({ outcome: "update" });
    back.commit();
    expect(alice.readActive(login)!.name).toBe("Reviewed");

    const stale = await send(alice, aliceWorkspace, alice, aliceWorkspace, original);
    expect(stale.view.items.find((item) => item.id === "LOGIN-001")).toMatchObject({ outcome: "older", choice: "keep-mine" });
    stale.commit();
    expect(alice.readActive(login)!.name).toBe("Reviewed");
    expect(alice.history(login)).toHaveLength(2);
  });

  it("offers an existing case's move separately and creates no revision for it", async () => {
    const login = create("LOGIN-001", "Login");
    (await send(alice, aliceWorkspace, bob, bobWorkspace)).commit();
    alice.moveCase(aliceWorkspace, login, alice.createGroup(aliceWorkspace, "Smoke"));

    const incoming = await send(alice, aliceWorkspace, bob, bobWorkspace);
    expect(incoming.view.items[0]!.placement).toMatchObject({ from: "Login", group: "Smoke", move: false });
    incoming.commit();
    expect(groupNames(bob, bobWorkspace)).toEqual(["Login"]);

    const accepted = await send(alice, aliceWorkspace, bob, bobWorkspace);
    const [item] = accepted.view.items;
    expect(accepted.commit({ [item!.revisionId]: { move: true } }).moved).toEqual(["LOGIN-001"]);
    expect(groupNames(bob, bobWorkspace)).toEqual(["Login", "Smoke"]);
    expect(bob.groupOf(login)).not.toBeNull();
    expect(bob.history(login)).toHaveLength(1);
  });

  it("reads a renamed tab as its group", async () => {
    create("LOGIN-001", "Login");
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load((await writeDefinitionWorkbook(alice, aliceWorkspace)) as unknown as ArrayBuffer);
    workbook.worksheets[0]!.name = "Renamed";

    (await send(alice, aliceWorkspace, bob, bobWorkspace, Buffer.from(await workbook.xlsx.writeBuffer()))).commit();
    expect(groupNames(bob, bobWorkspace)).toEqual(["Renamed"]);
  });
});
