import ExcelJS from "exceljs";
import JSZip from "jszip";
import { readFileSync } from "node:fs";

export interface RunWorkbook {
  readonly sheets: readonly string[];
  readonly headers: readonly string[];
  readonly summary: readonly string[];
  readonly details: readonly (readonly string[])[];
  readonly steps: readonly (readonly string[])[];
  readonly pictures: number;
  readonly everything: string;
}

function rowText(row: ExcelJS.Row, columns: number): string[] {
  return Array.from({ length: columns }, (_, index) => row.getCell(index + 1).text);
}

export async function readRunWorkbook(source: string | Buffer): Promise<RunWorkbook> {
  const bytes = typeof source === "string" ? readFileSync(source) : source;
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(bytes as unknown as ArrayBuffer);
  const summary = workbook.getWorksheet("Summary")!;
  const sheet = workbook.getWorksheet("Run details")!;
  const details = Array.from({ length: sheet.rowCount }, (_, index) => rowText(sheet.getRow(index + 1), 9));
  const zip = await JSZip.loadAsync(bytes);
  const parts = await Promise.all(
    Object.values(zip.files).map(async (file) => `${file.name}\n${(await file.async("nodebuffer")).toString("latin1")}`),
  );
  return {
    sheets: workbook.worksheets.map(({ name }) => name),
    headers: rowText(summary.getRow(1), 9),
    summary: rowText(summary.getRow(2), 8),
    details,
    steps: details.filter((row) => row[2] !== "" && row[2] !== "Action or check"),
    pictures: sheet.getImages().length,
    everything: parts.join("\n"),
  };
}
