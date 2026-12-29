import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import ExcelJS from "exceljs";
import { writeRunWorkbook, type RunSource, type StoredRun, type StoredRunStep } from "@atomy/backend";
import type { CaseDefinition } from "@atomy/core";
import { readRunWorkbook } from "../support/run-workbook.js";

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
    datasetRowId: null,
    steps: [
      { occurrence: `uuid-${id}/only/open`, stepId: "open", instruction: "Open /login.", status: "passed", durationMs: 10 },
      {
        occurrence: `uuid-${id}/only/heading`,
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

const source = (runs: readonly StoredRun[], over: Partial<CaseDefinition> = {}): RunSource => ({
  definition: definition("LOGIN-001", over),
  groupName: "Login",
  revisionNumber: 2,
  runs,
  resolveBlock: () => null,
  dataset: null,
});

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

function picture(bytes = PNG): string {
  const path = join(root, "shot-1.png");
  writeFileSync(path, bytes);
  return path;
}

function shot(over: Partial<StoredRunStep>): StoredRunStep {
  return {
    occurrence: "uuid-LOGIN-001/only/heading",
    stepId: "heading",
    instruction: "Check that the dashboard is visible.",
    screenshotRequested: true,
    status: "passed",
    observed: "visible",
    durationMs: 30,
    ...over,
  };
}

const exported = async (value: RunSource, secrets: readonly string[] = []) =>
  readRunWorkbook(await writeRunWorkbook(value, secrets));

describe("one downloaded run (REPORT-02, ST-27.2)", () => {
  it("carries its pictures inside the workbook, so nothing else is needed to read it", async () => {
    const path = picture();
    const file = await writeRunWorkbook(source([run("LOGIN-001", { steps: [shot({ evidencePath: path }), shot({ evidencePath: path })] })]));
    rmSync(path);
    const workbook = await readRunWorkbook(file);

    expect(workbook.pictures).toBe(2);
    expect(workbook.steps.map(([number]) => number)).toEqual(["2", "2"]);
    expect(workbook.everything).toContain("xl/media/");
    expect(workbook.everything).not.toContain(root);
    expect(workbook.everything).not.toMatch(/TargetMode="External"|<hyperlink/);
  });

  it.each([
    { state: "was never taken", step: { status: "failed" as const, errorCategory: "capture" as const, reason: "a saved value shown on this page could not be hidden from the picture." }, note: "a saved value shown on this page could not be hidden from the picture." },
    { state: "has expired", step: { evidencePath: "/nowhere/shot.png" }, note: "The screenshot has expired or was removed." },
  ])("explains a picture that $state", async ({ step, note }) => {
    const workbook = await exported(source([run("LOGIN-001", { steps: [shot(step)] })]));
    expect(workbook.pictures).toBe(0);
    expect(workbook.steps[0]![8]).toBe(note);
  });

  it("explains a picture that cannot be read", async () => {
    const workbook = await exported(source([run("LOGIN-001", { steps: [shot({ evidencePath: picture(Buffer.from("not a picture")) })] })]));
    expect(workbook.steps[0]![8]).toBe("The screenshot could not be read.");
  });

  it("says where, when and which version ran", async () => {
    const { details } = await exported(source([run("LOGIN-001")]));
    const fact = (label: string) => details.find(([name]) => name === label)?.[1];
    expect([fact("Case ID"), fact("Group"), fact("Case version"), fact("Environment"), fact("Site"), fact("Duration"), fact("Result")])
      .toEqual(["LOGIN-001", "Login", "v2", "Practice", "http://127.0.0.1:5174", "500 ms", "Passed"]);
  });

  it("refuses to write a saved value", async () => {
    await expect(exported(source([run("LOGIN-001")], { description: "Sign in as practice-password" }), ["practice-password"]))
      .rejects.toThrow(/its text contains a saved value/);
  });

  it("replaces credential references, local paths and internal ids with plain words", async () => {
    const reason = `The picture at ${join(homedir(), "private", "shot.png")} of run-LOGIN-001 needs {credential: qa.username}`;
    const { summary, everything } = await exported(source([run("LOGIN-001", { outcome: "blocked", reason, steps: [] })]));
    expect(summary[7]).toBe("Blocked — The picture at a local file of this run needs a saved value");
    for (const hidden of [homedir(), "qa.username", "run-LOGIN-001", "rev-LOGIN-001"]) expect(everything).not.toContain(hidden);
  });

  it("keeps text too long for one cell in full", async () => {
    const long = `${"word ".repeat(8_000)}end`;
    const file = await writeRunWorkbook(source([run("LOGIN-001")], { description: long }));
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(file as unknown as ArrayBuffer);
    const sheet = workbook.getWorksheet("Continued text")!;
    const text = Array.from({ length: sheet.rowCount - 1 }, (_, index) => sheet.getRow(index + 2).getCell(2).text).join("");
    expect(text).toBe(long);
    expect(workbook.getWorksheet("Summary")!.getRow(2).getCell(4).text).toContain("Continued in the “Continued text” sheet.");
  });
});
