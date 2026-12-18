import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ExcelJS from "exceljs";
import { exportRunFolder, type ExportSelection, type StoredRun } from "@atomy/backend";
import type { CaseDefinition } from "@atomy/core";

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "atomy-export-"));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function definition(id: string, over: Partial<CaseDefinition> = {}): CaseDefinition {
  return {
    schemaVersion: 1,
    kind: "case",
    uuid: `uuid-${id}`,
    id,
    name: `Case ${id}`,
    revisionId: `rev-${id}`,
    reqId: `DRS-${id}`,
    sections: [
      {
        id: "only",
        name: "Only",
        steps: [
          { id: "open", kind: "action", enabled: true, action: "goto", value: "/login" },
          {
            id: "heading",
            kind: "assert",
            enabled: true,
            target: { role: "heading", name: "Dashboard" },
            property: "visibility",
            operator: "visible",
          },
        ],
      },
    ],
    ...over,
  };
}

function run(id: string, over: Partial<StoredRun> = {}): StoredRun {
  return {
    runId: `run-${id}`,
    caseUuid: `uuid-${id}`,
    revisionId: `rev-${id}`,
    tcid: id,
    caseName: `Case ${id}`,
    environmentLabel: "Practice",
    baseUrl: "http://127.0.0.1:5174",
    startedAt: "2026-12-17T10:00:00.000Z",
    durationMs: 500,
    outcome: "passed",
    reason: null,
    stale: false,
    steps: [
      { occurrence: "a", stepId: "open", instruction: "Open /login.", status: "passed", durationMs: 10 },
      {
        occurrence: "b",
        stepId: "heading",
        instruction: "Check the heading.",
        status: "passed",
        expected: "visible",
        observed: "visible",
        durationMs: 20,
      },
    ],
    ...over,
  };
}

function anImage(name: string): string {
  const directory = join(root, "artifacts");
  mkdirSync(directory, { recursive: true });
  const path = join(directory, name);
  // A tiny valid PNG header is enough: the exporter copies bytes, it does not decode.
  writeFileSync(path, Buffer.from("89504e470d0a1a0a0000000d49484452", "hex"));
  return path;
}

describe("exporting a run folder (REPORT-02, ST-11.4)", () => {
  it("includes every selected case, even one that never ran", async () => {
    const selections: ExportSelection[] = [
      {
        definition: definition("LOGIN-001"),
        source: { sheet: "Login", sheetIndex: 1, row: 2, values: ["LOGIN-001", "DRS-2", "L", "", "", "s", "e"] },
        run: run("LOGIN-001"),
        revisionNumber: 2,
      },
      {
        definition: definition("0007"),
        source: { sheet: "E2E", sheetIndex: 0, row: 2, values: ["0007", "DRS-1", "E", "", "", "s", "e"] },
        run: null,
        revisionNumber: 1,
      },
    ];

    const result = await exportRunFolder(selections, { destination: root, runId: "r1" });

    expect(result.cases.map((entry) => entry.folder)).toEqual(["login/login-001", "e2e/0007"]);
    for (const entry of result.cases) {
      expect(existsSync(join(result.folder, entry.folder, "Instructions.md"))).toBe(true);
      expect(existsSync(join(result.folder, entry.folder, "Results.md"))).toBe(true);
    }
    expect(existsSync(result.workbook)).toBe(true);

    // The case that never ran says so, rather than being omitted.
    const notRun = readFileSync(join(result.folder, "e2e/0007/Results.md"), "utf8");
    expect(notRun).toContain("Not executed");
  });

  it("copies images beside their case and links them relatively", async () => {
    const image = anImage("shot-1.png");
    const selections: ExportSelection[] = [
      {
        definition: definition("LOGIN-001"),
        source: null,
        run: run("LOGIN-001", {
          steps: [
            ...run("LOGIN-001").steps,
            {
              occurrence: "c",
              stepId: "shot",
              instruction: "Capture the dashboard.",
              status: "passed",
              observed: "4 of 4 in frame",
              evidencePath: image,
              durationMs: 30,
            },
          ],
        }),
        revisionNumber: 1,
      },
    ];

    const result = await exportRunFolder(selections, { destination: root, runId: "r1" });
    const folder = join(result.folder, result.cases[0]!.folder);

    expect(result.cases[0]?.images).toBe(1);
    expect(existsSync(join(folder, "Screenshots/01-shot-1.png"))).toBe(true);

    const results = readFileSync(join(folder, "Results.md"), "utf8");
    expect(results).toContain("[image](Screenshots/01-shot-1.png)");
    // Relative only: the folder survives being moved.
    const links = [...results.matchAll(/\]\(([^)]+)\)/g)].map((match) => match[1]!);
    expect(links.every((link) => !/^[a-z]+:\/\//.test(link) && !link.startsWith("/"))).toBe(true);
  });

  it("explains a missing image rather than leaving a dead link", async () => {
    const selections: ExportSelection[] = [
      {
        definition: definition("LOGIN-001"),
        source: null,
        run: run("LOGIN-001", {
          outcome: "failed",
          reason: "the capture was suppressed",
          steps: [
            {
              occurrence: "c",
              stepId: "shot",
              instruction: "Capture the dashboard.",
              status: "failed",
              reason: "Capture suppressed: a mask could not be applied",
              errorCategory: "capture",
              durationMs: 10,
            },
          ],
        }),
        revisionNumber: 1,
      },
    ];

    const result = await exportRunFolder(selections, { destination: root, runId: "r1" });
    const results = readFileSync(join(result.folder, result.cases[0]!.folder, "Results.md"), "utf8");

    expect(results).toContain("no image: Capture suppressed");
    expect(results).toContain("## Missing evidence");
    expect(results).not.toContain("Screenshots/");
  });

  it("writes the workbook with the relative case path in Actual Result", async () => {
    const selections: ExportSelection[] = [
      {
        definition: definition("LOGIN-001"),
        source: { sheet: "Login", sheetIndex: 1, row: 2, values: ["LOGIN-001", "DRS-2", "L", "", "", "s", "e"] },
        run: run("LOGIN-001"),
        revisionNumber: 2,
      },
    ];

    const result = await exportRunFolder(selections, { destination: root, runId: "r1" });
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.readFile(result.workbook);

    const cell = workbook.getWorksheet("Login")!.getRow(2).getCell(8).text;
    expect(cell).toContain("Passed");
    expect(cell).toContain("login/login-001/Results.md");
  });

  it("gives similar identifiers their own folders", async () => {
    const selections: ExportSelection[] = [
      { definition: definition("LOGIN 001"), source: null, run: null, revisionNumber: 1 },
      { definition: definition("login-001"), source: null, run: null, revisionNumber: 1 },
    ];
    const result = await exportRunFolder(selections, { destination: root, runId: "r1" });

    expect(new Set(result.cases.map((entry) => entry.folder)).size).toBe(2);
    expect(result.cases[1]?.folder).toBe("cases/login-001-2");
  });

  it("aborts rather than writing a folder containing a session value", async () => {
    const selections: ExportSelection[] = [
      {
        definition: definition("LOGIN-001", { description: "Sign in as practice-password" }),
        source: null,
        run: run("LOGIN-001"),
        revisionNumber: 1,
      },
    ];

    await expect(
      exportRunFolder(selections, {
        destination: root,
        runId: "r1",
        secrets: ["practice-password"],
      }),
    ).rejects.toThrow(/contains a session value/);
  });

  it("confirms the redaction check ran when secrets were supplied", async () => {
    const selections: ExportSelection[] = [
      { definition: definition("LOGIN-001"), source: null, run: run("LOGIN-001"), revisionNumber: 1 },
    ];
    const result = await exportRunFolder(selections, {
      destination: root,
      runId: "r1",
      secrets: ["practice-password", "qa@example.test"],
    });
    expect(result.redactionChecked).toBe(true);
  });

  it("reports progress for every case", async () => {
    const seen: string[] = [];
    const selections: ExportSelection[] = [
      { definition: definition("A"), source: null, run: null, revisionNumber: 1 },
      { definition: definition("B"), source: null, run: null, revisionNumber: 1 },
    ];
    await exportRunFolder(selections, {
      destination: root,
      runId: "r1",
      onProgress: (done, total, tcid) => seen.push(`${done}/${total} ${tcid}`),
    });
    expect(seen).toEqual(["1/2 A", "2/2 B"]);
  });
});
