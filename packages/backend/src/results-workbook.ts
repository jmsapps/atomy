import {
  explainOutcome,
  manualRows,
  operationNumbers,
  stepStatusWording,
  verdictWording,
  type ManualRow,
} from "@atomy/core";
import ExcelJS from "exceljs";
import { readFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { actualResultForRows, stepNumber, type StepNumbers } from "./report-text.js";
import type { BatchSource, RunSource } from "./report-selection.js";
import { TEMPLATE_HEADERS } from "./workbook.js";
import type { StoredRunStep } from "./workspace-store.js";

export const SUMMARY_SHEET = "Summary";
export const DETAILS_SHEET = "Run details";
export const CONTINUED_SHEET = "Continued text";
export const DETAIL_HEADERS = [
  "Step",
  "Instruction",
  "Action or check",
  "Result",
  "Expected",
  "Observed",
  "Reason",
  "Duration",
  "Screenshot",
] as const;

const SUMMARY_WIDTHS = [16, 16, 32, 36, 36, 64, 56, 56];
const DETAIL_WIDTHS = [20, 44, 44, 14, 32, 32, 40, 12, 82];
const MAX_CELL = 32_000;
const MAX_SHEET_NAME = 31;
const LINES_PER_ROW = 24;
const LINE_HEIGHT = 15.75;
const MAX_ROW_HEIGHT = 409;
const PICTURE = { width: 560, height: 520 };
const PNG_SIGNATURE = "89504e470d0a1a0a";
const FONT = { name: "Calibri", size: 11, family: 2 } as const;
const HEADER_FILL: ExcelJS.Fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFE4F4EF" } };

interface Picture {
  readonly bytes: Buffer;
  readonly width: number;
  readonly height: number;
}

type Evidence = { readonly picture: Picture } | { readonly note: string };
type EvidenceReader = (step: StoredRunStep) => Promise<Evidence | null>;

const FAILED_PICTURES_ONLY =
  "Only failed steps show their screenshots here. For the rest, open the case’s result in Atomy and choose Export this run.";

function safeName(text: string, fallback: string): string {
  return text.replace(/[^\p{L}\p{N}._-]+/gu, "-").replace(/^[-.]+|[-.]+$/g, "").slice(0, 60) || fallback;
}

function timeStamp(iso: string): string {
  const at = new Date(iso);
  const two = (value: number): string => `${value}`.padStart(2, "0");
  const day = [at.getFullYear(), two(at.getMonth() + 1), two(at.getDate())].join("-");
  return `${day}-${two(at.getHours())}${two(at.getMinutes())}${two(at.getSeconds())}`;
}

export function runWorkbookName({ definition, runs }: RunSource): string {
  return `${safeName(definition.id, "case")}-run-${timeStamp(runs[0]!.startedAt)}.xlsx`;
}

export function batchWorkbookName({ projectName, startedAt }: BatchSource): string {
  return `${safeName(projectName, "project")}-results-${timeStamp(startedAt)}.xlsx`;
}

function fitSheetName(text: string, length: number): string {
  return text.slice(0, length).replace(/[\uD800-\uDBFF]$/, "").replace(/['\s]+$/, "");
}

export function sheetNames(groups: readonly string[]): readonly string[] {
  const taken = new Set([DETAILS_SHEET, CONTINUED_SHEET, "History"].map((name) => name.toLowerCase()));
  return groups.map((group) => {
    const allowed = group.replace(/[*?:\\/[\]\p{Cc}]/gu, "-").replace(/^['\s]+/, "");
    const base = fitSheetName(allowed, MAX_SHEET_NAME) || "Group";
    let name = base;
    for (let copy = 2; taken.has(name.toLowerCase()); copy += 1) {
      const suffix = ` (${copy})`;
      name = `${fitSheetName(base, MAX_SHEET_NAME - suffix.length)}${suffix}`;
    }
    taken.add(name.toLowerCase());
    return name;
  });
}

function cleaner(source: RunSource): (text: string) => string {
  const folders = [...new Set([process.cwd(), homedir(), tmpdir()])].filter((folder) => folder.length > 1);
  const identities = source.runs.flatMap((run) => [run.runId, run.caseUuid, run.revisionId]);
  return (text) => {
    let clean = text.replace(/\{credential:[^}]*\}/g, "a saved value");
    for (const folder of folders) {
      const path = new RegExp(`${folder.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[^\\s"'“”’)]*`, "g");
      clean = clean.replace(path, "a local file");
    }
    for (const identity of identities) clean = clean.split(identity).join("this run");
    return clean;
  };
}

async function evidenceFor(step: StoredRunStep): Promise<Evidence | null> {
  if (step.evidencePath === undefined || step.evidencePath === "") {
    return step.screenshotRequested === true ? { note: step.reason ?? "No screenshot was taken." } : null;
  }
  let bytes: Buffer;
  try {
    bytes = await readFile(step.evidencePath);
  } catch {
    return { note: "The screenshot has expired or was removed." };
  }
  if (bytes.length < 24 || bytes.subarray(0, 8).toString("hex") !== PNG_SIGNATURE) {
    return { note: "The screenshot could not be read." };
  }
  return { picture: { bytes, width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) } };
}

function estimatedLines(text: string, width: number): number {
  return text.split("\n").reduce((total, line) => total + Math.max(1, Math.ceil(line.length / (width * 0.95))), 0);
}

function pieces(text: string, width: number): readonly string[] {
  if (estimatedLines(text, width) <= LINES_PER_ROW) return [text];
  const found: string[] = [];
  let open: string[] = [];
  const longest = width * (LINES_PER_ROW - 1) * 0.95;
  const lines = text.split("\n").flatMap((line) => line.match(new RegExp(`.{1,${Math.floor(longest)}}`, "gsu")) ?? [""]);
  for (const line of lines) {
    if (open.length > 0 && estimatedLines([...open, line].join("\n"), width) > LINES_PER_ROW) {
      found.push(open.join("\n"));
      open = [];
    }
    open.push(line);
  }
  return [...found, open.join("\n")];
}

function manualFor({ definition, runs, resolveBlock, dataset }: RunSource): readonly ManualRow[] {
  const ran = new Set(runs.map((run) => run.datasetRowId));
  const rows = manualRows(definition, resolveBlock, dataset);
  return rows.some((row) => ran.has(row.rowId)) ? rows.filter((row) => ran.has(row.rowId)) : rows;
}

function numberedLines(
  rows: readonly ManualRow[],
  render: (step: ManualRow["steps"][number]) => readonly string[],
): string {
  return rows
    .flatMap((row) => {
      const body = row.steps
        .filter((step) => step.enabled)
        .flatMap((step) => render(step).map((line) => `${step.number}. ${line}`));
      return row.rowId === null || body.length === 0 ? body : [`Row ${row.rowId}`, ...body];
    })
    .join("\n");
}

function duration(milliseconds: number): string {
  return milliseconds < 1000 ? `${milliseconds} ms` : `${(milliseconds / 1000).toFixed(1)} s`;
}

function moment(iso: string): string {
  return new Intl.DateTimeFormat("en-GB", { dateStyle: "long", timeStyle: "long" }).format(new Date(iso));
}

function reasonOf(step: StoredRunStep): string {
  const restated = `expected ${step.expected}, observed ${step.observed}`;
  return step.reason === undefined || step.reason === restated ? "" : step.reason;
}

interface CaseReport {
  readonly source: RunSource;
  readonly manual: readonly ManualRow[];
  readonly numbers: StepNumbers;
  readonly clean: (text: string) => string;
}

interface Continuation {
  readonly label: string;
  readonly text: string;
  readonly clean: (text: string) => string;
}

function reportFor(source: RunSource): CaseReport {
  return {
    source,
    manual: manualFor(source),
    numbers: operationNumbers(source.definition, source.resolveBlock),
    clean: cleaner(source),
  };
}

function actualResult({ source, numbers }: CaseReport): string {
  const removed = source.removedResults ?? 0;
  if (removed === 0) return actualResultForRows(source.runs, numbers);
  if (source.runs.length === 0) return "This result is no longer kept.";
  const notice = removed === 1 ? "1 row’s result is no longer kept." : `${removed} rows’ results are no longer kept.`;
  return `${actualResultForRows(source.runs, numbers)}\n${notice}`;
}

class ResultsBook {
  readonly #workbook = new ExcelJS.Workbook();
  readonly #secrets: readonly string[];

  constructor(secrets: readonly string[]) {
    this.#secrets = secrets.filter((secret) => secret !== "");
    this.#workbook.creator = "Atomy";
  }

  sheet(name: string, widths: readonly number[]): ExcelJS.Worksheet {
    const sheet = this.#workbook.addWorksheet(name, {
      pageSetup: { orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0 },
    });
    sheet.columns = widths.map((width) => ({ width }));
    return sheet;
  }

  write(sheet: ExcelJS.Worksheet, values: readonly string[], bold = false): ExcelJS.Row {
    const row = sheet.addRow([]);
    values.forEach((text, column) => {
      if (this.#secrets.some((secret) => text.includes(secret))) {
        throw new Error("This run can’t be exported because its text contains a saved value. Change the case so it uses the saved value instead.");
      }
      const cell = row.getCell(column + 1);
      cell.value = text;
      cell.numFmt = "@";
      cell.alignment = { wrapText: true, vertical: "top" };
      cell.font = { ...FONT, bold };
    });
    return row;
  }

  headings(sheet: ExcelJS.Worksheet, names: readonly string[]): void {
    this.write(sheet, names, true).eachCell((cell) => {
      cell.fill = HEADER_FILL;
    });
  }

  summary(name: string): ExcelJS.Worksheet {
    const sheet = this.sheet(name, SUMMARY_WIDTHS);
    sheet.views = [{ state: "frozen", ySplit: 1 }];
    this.headings(sheet, TEMPLATE_HEADERS);
    return sheet;
  }

  summarize(sheet: ExcelJS.Worksheet, report: CaseReport): readonly Continuation[] {
    const { source: { definition }, manual, clean } = report;
    const cells = [
      definition.id,
      definition.reqId ?? "",
      definition.name,
      definition.description ?? "",
      (definition.preconditions ?? []).join("\n"),
      numberedLines(manual, (step) => [step.instruction]),
      numberedLines(manual, (step) => step.expected),
      actualResult(report),
    ];
    this.write(
      sheet,
      cells.map((text) =>
        clean(text.length > MAX_CELL ? `${text.slice(0, MAX_CELL)}\n\nContinued in the “${CONTINUED_SHEET}” sheet.` : text),
      ),
    );
    return cells.flatMap((text, column) =>
      text.length > MAX_CELL ? [{ label: TEMPLATE_HEADERS[column]!, text, clean }] : [],
    );
  }

  facts(sheet: ExcelJS.Worksheet, clean: CaseReport["clean"], entries: readonly (readonly [string, string])[]): void {
    for (const [label, value] of entries) {
      if (value === "") continue;
      pieces(clean(value), DETAIL_WIDTHS[1]!).forEach((piece, index) => {
        this.write(sheet, [index === 0 ? label : "", piece]).getCell(1).font = { ...FONT, bold: true };
      });
    }
  }

  async details(sheet: ExcelJS.Worksheet, report: CaseReport, evidenceOf: EvidenceReader): Promise<void> {
    const { source: { runs, groupName, revisionNumber, removedResults = 0 }, manual, numbers, clean } = report;
    const [first] = runs;
    this.facts(sheet, clean, [
      ["Group", groupName],
      ["Case version", revisionNumber === null ? "" : `v${revisionNumber}`],
      ["Environment", first?.environmentLabel ?? ""],
      ["Site", first?.baseUrl ?? ""],
      ["Browser", runs.find((run) => run.browser != null)?.browser ?? ""],
      ["Result", first === undefined ? actualResult(report) : ""],
    ]);
    const numbered = (step: StoredRunStep): StoredRunStep & { readonly number?: string } => {
      const number = stepNumber(step.occurrence, numbers);
      return number === undefined ? step : { ...step, number };
    };
    for (const run of runs) {
      sheet.addRow([]);
      const several = runs.length + removedResults > 1;
      if (several) this.write(sheet, [clean(`Row ${run.datasetRowId}`)], true);
      this.facts(sheet, clean, [
        ["Data row", several ? "" : (run.datasetRowId ?? "")],
        ["Run date", moment(run.startedAt)],
        ["Duration", duration(run.durationMs)],
        ["Result", verdictWording(run.outcome)],
        ["Reason", explainOutcome({ ...run, steps: run.steps.map(numbered) }) ?? run.reason ?? ""],
      ]);
      if (run.steps.length === 0) continue;
      this.headings(sheet, DETAIL_HEADERS);
      const instructions = new Map(
        (manual.find((row) => row.rowId === run.datasetRowId) ?? manual[0])?.steps.map((step) => [step.number, step.instruction]),
      );
      for (const step of run.steps) {
        const number = stepNumber(step.occurrence, numbers) ?? "";
        await this.#step(sheet, step, [number, instructions.get(number) ?? ""], clean, await evidenceOf(step));
      }
    }
  }

  async #step(
    sheet: ExcelJS.Worksheet,
    step: StoredRunStep,
    position: readonly [string, string],
    clean: CaseReport["clean"],
    evidence: Evidence | null,
  ): Promise<void> {
    const columns = [
      ...position,
      step.instruction,
      stepStatusWording(step.status),
      step.expected ?? "",
      step.observed ?? "",
      reasonOf(step),
      duration(step.durationMs),
      evidence !== null && "note" in evidence ? evidence.note : "",
    ].map((text, column) => pieces(clean(text), DETAIL_WIDTHS[column]!));
    const rows = Math.max(...columns.map((column) => column.length));
    for (let index = 0; index < rows; index += 1) {
      const values = columns.map((column) => column[index] ?? "");
      const row = this.write(sheet, values);
      if (step.status === "failed") row.getCell(4).font = { ...FONT, bold: true, color: { argb: "FFA12830" } };
      if (index > 0 || evidence === null || !("picture" in evidence)) continue;
      const { bytes, width, height } = evidence.picture;
      const scale = Math.min(1, PICTURE.width / width, PICTURE.height / height);
      const size = { width: Math.round(width * scale), height: Math.round(height * scale) };
      const image = this.#workbook.addImage({ buffer: bytes as unknown as ExcelJS.Buffer, extension: "png" });
      sheet.addImage(image, {
        tl: { col: DETAIL_HEADERS.length - 1 + 0.02, row: row.number - 1 + 0.02 },
        ext: size,
        editAs: "oneCell",
      });
      const lines = Math.max(...values.map((value, column) => estimatedLines(value, DETAIL_WIDTHS[column]!)));
      row.height = Math.min(MAX_ROW_HEIGHT, Math.max(size.height * 0.75 + 8, lines * LINE_HEIGHT));
    }
  }

  continued(entries: readonly Continuation[]): void {
    if (entries.length === 0) return;
    const sheet = this.sheet(CONTINUED_SHEET, [24, 120]);
    this.headings(sheet, ["Column", "Full text"]);
    for (const { label, text, clean } of entries) {
      pieces(clean(text), 120).forEach((piece) => this.write(sheet, [label, piece]));
    }
  }

  async bytes(): Promise<Buffer> {
    return Buffer.from(await this.#workbook.xlsx.writeBuffer());
  }
}

export async function writeRunWorkbook(source: RunSource, secrets: readonly string[] = []): Promise<Buffer> {
  const book = new ResultsBook(secrets);
  const report = reportFor(source);
  const continued = book.summarize(book.summary(SUMMARY_SHEET), report);
  const details = book.sheet(DETAILS_SHEET, DETAIL_WIDTHS);
  book.facts(details, report.clean, [["Case ID", source.definition.id], ["Test case name", source.definition.name]]);
  await book.details(details, report, evidenceFor);
  book.continued(continued);
  return book.bytes();
}

export async function writeBatchWorkbook(source: BatchSource, secrets: readonly string[] = []): Promise<Buffer> {
  const book = new ResultsBook(secrets);
  const names = sheetNames(source.groups.map((group) => group.name));
  const reports = source.groups.map((group) => group.cases.map(reportFor));
  const continued = reports.flatMap((cases, index) => {
    const sheet = book.summary(names[index]!);
    return cases.flatMap((report) =>
      book.summarize(sheet, report).map((entry) => ({ ...entry, label: `${report.source.definition.id} · ${entry.label}` })),
    );
  });

  const details = book.sheet(DETAILS_SHEET, DETAIL_WIDTHS);
  book.write(details, ["Screenshots", FAILED_PICTURES_ONLY]).getCell(1).font = { ...FONT, bold: true };
  const failedOnly: EvidenceReader = async (step) => (step.status === "failed" ? evidenceFor(step) : null);
  for (const report of reports.flat()) {
    const { id, name } = report.source.definition;
    details.addRow([]);
    book.headings(details, [report.clean(id), report.clean(name), ...Array<string>(DETAIL_HEADERS.length - 2).fill("")]);
    await book.details(details, report, failedOnly);
  }
  book.continued(continued);
  return book.bytes();
}
