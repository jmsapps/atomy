import ExcelJS from "exceljs";
import JSZip from "jszip";
import { readFileSync } from "node:fs";

export interface BatchWorkbook {
  readonly sheets: readonly string[];
  readonly details: readonly (readonly string[])[];
  readonly pictures: number;
  readonly everything: string;
  headers(sheet: string): readonly string[];
  cases(sheet: string): readonly (readonly string[])[];
}

function table(sheet: ExcelJS.Worksheet, columns: number): string[][] {
  return Array.from({ length: sheet.rowCount }, (_, row) =>
    Array.from({ length: columns }, (_unused, column) => sheet.getRow(row + 1).getCell(column + 1).text),
  );
}

export async function readBatchWorkbook(source: string | Buffer): Promise<BatchWorkbook> {
  const bytes = typeof source === "string" ? readFileSync(source) : source;
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(bytes as unknown as ArrayBuffer);
  const zip = await JSZip.loadAsync(bytes);
  const parts = await Promise.all(
    Object.values(zip.files).map(async (file) => `${file.name}\n${(await file.async("nodebuffer")).toString("latin1")}`),
  );
  const details = workbook.getWorksheet("Run details")!;
  return {
    sheets: workbook.worksheets.map(({ name }) => name),
    details: table(details, 9),
    pictures: workbook.worksheets.flatMap((sheet) => sheet.getImages()).length,
    everything: parts.join("\n"),
    headers: (sheet) => table(workbook.getWorksheet(sheet)!, 9)[0]!,
    cases: (sheet) => table(workbook.getWorksheet(sheet)!, 8).slice(1),
  };
}
