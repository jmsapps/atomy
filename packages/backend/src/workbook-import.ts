import { newUuid, type CaseDefinition } from "@atomy/core";
import {
  sameSource,
  snapshotOf,
  type SourceSnapshot,
  type WorkbookProblem,
  type WorkbookReading,
  type WorkbookRow,
} from "./workbook.js";
import type { WorkspaceStore } from "./workspace-store.js";

export type ImportDecision = "new" | "unchanged" | "conflict";

export interface ImportRow {
  readonly tcid: string;
  readonly name: string;
  readonly sheet: string;
  readonly row: number;
  readonly decision: ImportDecision;
  readonly reason: string | null;
}

export interface ImportSheetSummary {
  readonly name: string;
  readonly index: number;
  readonly rowCount: number;
  readonly included: boolean;
  readonly reason: string | null;
}

export interface ImportPreview {
  readonly sheets: readonly ImportSheetSummary[];
  readonly rows: readonly ImportRow[];
  readonly problems: readonly WorkbookProblem[];
  readonly newCases: number;
  readonly unchanged: number;
  readonly conflicts: number;
  /** LIB-03: nothing may be written while the workbook has problems. */
  readonly committable: boolean;
}

function storedSnapshot(raw: string | null): SourceSnapshot | null {
  if (raw === null) return null;
  try {
    return JSON.parse(raw) as SourceSnapshot;
  } catch {
    return null;
  }
}

/**
 * LIB-03 / LIB-04: decide what each row would do, without writing anything.
 *
 * A row whose source matches the last imported snapshot is unchanged, even after
 * local automation. A row whose business wording or tab has moved is a conflict and
 * is skipped, leaving local work intact.
 */
export function planImport(
  store: WorkspaceStore,
  workspaceId: string,
  reading: WorkbookReading,
): ImportPreview {
  const rows: ImportRow[] = reading.rows.map((row) => {
    const existing = store.findByTcid(workspaceId, row.tcid);
    if (existing === null) {
      return { tcid: row.tcid, name: row.name, sheet: row.sheet, row: row.row, decision: "new", reason: null };
    }

    const previous = storedSnapshot(existing.sourceSnapshot);
    if (previous !== null && sameSource(previous, snapshotOf(row))) {
      return {
        tcid: row.tcid,
        name: row.name,
        sheet: row.sheet,
        row: row.row,
        decision: "unchanged",
        reason: "already imported, unchanged",
      };
    }

    return {
      tcid: row.tcid,
      name: row.name,
      sheet: row.sheet,
      row: row.row,
      decision: "conflict",
      reason:
        previous === null
          ? `${row.tcid} already exists locally and was not imported from a workbook`
          : `${row.tcid} has changed in the workbook since it was imported`,
    };
  });

  return {
    sheets: reading.sheets.map((sheet) => ({ ...sheet })),
    rows,
    problems: reading.problems,
    newCases: rows.filter((row) => row.decision === "new").length,
    unchanged: rows.filter((row) => row.decision === "unchanged").length,
    conflicts: rows.filter((row) => row.decision === "conflict").length,
    committable: reading.problems.length === 0 && rows.some((row) => row.decision === "new"),
  };
}

/** LIB-04: the imported prose becomes one manual step, kept alongside any automation. */
export function definitionForRow(row: WorkbookRow, uuid: string): CaseDefinition {
  return {
    schemaVersion: 1,
    kind: "case",
    uuid,
    id: row.tcid,
    name: row.name,
    revisionId: newUuid(),
    ...(row.reqId === "" ? {} : { reqId: row.reqId }),
    ...(row.description === "" ? {} : { description: row.description }),
    ...(row.precondition === "" ? {} : { preconditions: [row.precondition] }),
    sections: [
      {
        id: "imported",
        name: "Imported steps",
        steps: [
          {
            id: "manual-1",
            kind: "manual",
            enabled: true,
            description: row.steps,
            expected: row.expected,
          },
        ],
      },
    ],
  };
}

export interface ImportReceipt {
  readonly added: readonly string[];
  readonly skipped: readonly string[];
  readonly unchanged: readonly string[];
}

/**
 * LIB-04 / STORE-03: commit only the confirmed new cases, each with its source
 * snapshot. A conflict or an unchanged row writes nothing at all.
 */
export function commitImport(
  store: WorkspaceStore,
  workspaceId: string,
  reading: WorkbookReading,
  preview: ImportPreview,
  confirmed: readonly string[],
): ImportReceipt {
  if (!preview.committable) {
    throw new Error("This workbook cannot be imported until its problems are resolved.");
  }

  const added: string[] = [];
  const skipped: string[] = [];
  const unchanged: string[] = [];

  for (const decision of preview.rows) {
    if (decision.decision === "unchanged") {
      unchanged.push(decision.tcid);
      continue;
    }
    if (decision.decision === "conflict" || !confirmed.includes(decision.tcid)) {
      skipped.push(decision.tcid);
      continue;
    }

    const row = reading.rows.find((entry) => entry.tcid === decision.tcid);
    if (row === undefined) {
      skipped.push(decision.tcid);
      continue;
    }

    const uuid = store.createCase(workspaceId, row.tcid, row.name);
    store.saveSnapshot(uuid, definitionForRow(row, uuid), {
      expectedActiveRevisionId: null,
      note: `Imported from ${row.sheet} row ${row.row}`,
    });
    store.setSourceSnapshot(uuid, JSON.stringify(snapshotOf(row)));
    added.push(row.tcid);
  }

  return { added, skipped, unchanged };
}
