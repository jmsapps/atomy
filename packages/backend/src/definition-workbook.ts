import {
  blockReferences,
  canonicalJson,
  followsLatest,
  manualRows,
  stepsIn,
  SUPPORTED_SCHEMA_VERSIONS,
  validateRevisionBundle,
  type BlockDefinition,
  type BlockResolver,
  type CaseDefinition,
  type DatasetDefinition,
  type HistoryRecord,
  type Instruction,
  type Step,
  type VersionedDefinition,
} from "@atomy/core";
import ExcelJS from "exceljs";
import yauzl from "yauzl";
import { stringify } from "yaml";
import { parseBlockYaml, parseCaseYaml, parseDatasetYaml, readDocument, toCaseYaml } from "./definition-io.js";
import type { GraphPackage } from "./graph-package.js";
import { TEMPLATE_HEADERS } from "./workbook.js";
import type { WorkspaceStore } from "./workspace-store.js";

export const DEFINITION_HEADERS = [...TEMPLATE_HEADERS, "YAML"] as const;
export const UNGROUPED = "Ungrouped";

const FORMAT = 2;
const MAX_CELL = 32_767;
const MAX_FILE = 50_000_000;
const MAX_EXPANDED = 200_000_000;
const MAX_ENTRIES = 2_000;
const MAX_ROWS = 5_000;

interface Resolution {
  readonly occurrence: string;
  readonly uuid: string;
  readonly revisionId: string;
}

interface Asset {
  readonly assetId: string;
  readonly sha256: string;
  readonly mediaType: string;
}

type Dependency = BlockDefinition | DatasetDefinition;

type Raw = Record<string, unknown>;

function nest(steps: readonly Step[], instructions: readonly Instruction[] | undefined): unknown[] {
  const owners = new Map((instructions ?? []).flatMap((entry) => entry.operationIds.map((id) => [id, entry] as const)));
  const out: unknown[] = [];
  let open = null as { owner: Instruction; operations: Step[] } | null;
  for (const step of steps) {
    const owner = owners.get(step.id);
    if (owner === undefined) {
      out.push(step);
      open = null;
    } else if (open?.owner === owner) open.operations.push(step);
    else {
      open = { owner, operations: [step] };
      const { id, text, expectedResult, operationIds: _operations, ...rest } = owner;
      out.push({
        id,
        ...rest,
        ...(text === undefined ? {} : { instruction: text }),
        ...(expectedResult === undefined ? {} : { expected: expectedResult }),
        operations: open.operations,
      });
    }
  }
  return out;
}

function flatten(entries: unknown): { steps: unknown; instructions?: unknown[] } {
  if (!Array.isArray(entries)) return { steps: entries };
  const steps: unknown[] = [];
  const instructions: unknown[] = [];
  for (const entry of entries as Raw[]) {
    if (!isRecord(entry) || !Array.isArray(entry["operations"])) {
      steps.push(entry);
      continue;
    }
    const { operations, instruction, expected, ...rest } = entry;
    steps.push(...operations);
    instructions.push({
      ...rest,
      ...(instruction === undefined ? {} : { text: instruction }),
      ...(expected === undefined ? {} : { expectedResult: expected }),
      operationIds: operations.map((operation) => (operation as Raw)?.["id"]),
    });
  }
  return instructions.length === 0 ? { steps } : { steps, instructions };
}

function toPortable(definition: VersionedDefinition): unknown {
  if (definition.kind === "dataset") return definition;
  if (definition.kind === "block") {
    const { instructions, steps, ...rest } = definition;
    return { ...rest, steps: nest(steps, instructions) };
  }
  return {
    ...definition,
    sections: definition.sections.map(({ instructions, steps, ...section }) => ({ ...section, steps: nest(steps, instructions) })),
  };
}

function fromPortable(raw: Raw): Raw {
  if (raw["kind"] === "block") return { ...raw, ...flatten(raw["steps"]) };
  if (raw["kind"] !== "case" || !Array.isArray(raw["sections"])) return raw;
  return {
    ...raw,
    sections: (raw["sections"] as unknown[]).map((section) =>
      isRecord(section) ? { ...section, ...flatten(section["steps"]) } : section,
    ),
  };
}

function assetsOf(definitions: readonly VersionedDefinition[]): Asset[] {
  const found = new Map<string, Asset>();
  for (const definition of definitions) {
    for (const step of stepsIn(definition)) {
      const baseline = step.checkpoint?.baseline;
      if (baseline !== undefined) {
        found.set(baseline.assetId, { assetId: baseline.assetId, sha256: baseline.sha256, mediaType: "image/png" });
      }
    }
  }
  return [...found.values()].sort((left, right) => left.assetId.localeCompare(right.assetId));
}

function walkDependencies(
  definition: CaseDefinition,
  resolve: (binding: { uuid: string; revisionId: string; follow?: "latest" | "pinned" }) => BlockDefinition | null,
  dataset: DatasetDefinition | null,
): { dependencies: Dependency[]; resolutions: Resolution[]; problems: string[] } {
  const dependencies = new Map<string, Dependency>();
  const resolutions: Resolution[] = [];
  const problems: string[] = [];

  const walk = (source: VersionedDefinition, chain: readonly string[], open: readonly string[]): void => {
    for (const step of stepsIn(source)) {
      if (step.kind !== "block" || step.blockRef === undefined) continue;
      const occurrence = [...chain, step.occurrenceId ?? step.id];
      const block = resolve(step.blockRef);
      if (block === null) {
        problems.push(`block ${step.blockRef.id ?? step.blockRef.uuid} used at ${occurrence.join("/")} is not available`);
        continue;
      }
      if (open.includes(block.uuid)) {
        problems.push(`block ${block.id} refers back to itself`);
        continue;
      }
      resolutions.push({ occurrence: occurrence.join("/"), uuid: block.uuid, revisionId: block.revisionId });
      walk(block, occurrence, [...open, block.uuid]);
      dependencies.set(block.revisionId, block);
    }
  };
  walk(definition, [], []);

  if (definition.dataset !== undefined) {
    if (dataset === null || dataset.revisionId !== definition.dataset.revisionId) {
      problems.push("the pinned table revision is not available");
    } else {
      dependencies.set(dataset.revisionId, dataset);
      resolutions.push({ occurrence: "dataset", uuid: dataset.uuid, revisionId: dataset.revisionId });
    }
  }
  return { dependencies: [...dependencies.values()], resolutions, problems };
}

function sheetName(wanted: string, taken: ReadonlySet<string>): string {
  const clean = wanted.replace(/[[\]:*?/\\]/g, " ").replace(/^'+|'+$/g, "").trim().slice(0, 31) || "Group";
  let candidate = clean;
  for (let suffix = 2; taken.has(candidate.toLowerCase()) || candidate.toLowerCase() === "history"; suffix += 1) {
    candidate = `${clean.slice(0, 31 - `${suffix}`.length - 1)} ${suffix}`;
  }
  return candidate;
}

export interface WorkbookCase {
  readonly definition: CaseDefinition;
  readonly groupName: string;
  readonly resolveBlock: BlockResolver;
  readonly dataset: DatasetDefinition | null;
  readonly history: readonly HistoryRecord[];
  readonly actualResult: string;
}

function cellsFor({ definition, resolveBlock, dataset }: WorkbookCase): { steps: string; expected: string } {
  const rows = manualRows(definition, resolveBlock, dataset);
  const lines = (render: (step: (typeof rows)[number]["steps"][number]) => readonly string[]): string =>
    rows
      .flatMap((row) => {
        const body = row.steps.filter((step) => step.enabled).flatMap(render);
        return row.rowId === null || body.length === 0 ? body : [`Row ${row.rowId}`, ...body];
      })
      .join("\n");
  return {
    steps: lines((step) => [`${step.number}. ${step.instruction}`]),
    expected: lines((step) => step.expected.map((expected) => `${step.number}. ${expected}`)),
  };
}

export function dependenciesFor(definition: CaseDefinition, resolveBlock: BlockResolver, dataset: DatasetDefinition | null) {
  return walkDependencies(definition, resolveBlock, dataset);
}

export async function writeDefinitionWorkbook(
  store: WorkspaceStore,
  workspaceId: string,
  options: { readonly caseUuids?: readonly string[]; readonly secrets?: readonly string[] } = {},
): Promise<Buffer> {
  const wanted = options.caseUuids === undefined ? null : new Set(options.caseUuids);
  const cases = store
    .collectionCases(workspaceId)
    .filter((member) => !member.archived && member.activeRevisionId !== null && (wanted?.has(member.uuid) ?? true))
    .map((member): WorkbookCase => {
      const definition = store.readRevision(member.activeRevisionId!)!;
      const resolveBlock = store.blockResolver();
      const dataset = store.datasetFor(definition);
      const { dependencies } = walkDependencies(definition, resolveBlock, dataset);
      return {
        definition,
        groupName: member.groupName,
        resolveBlock,
        dataset,
        history: store.exportHistory([definition.revisionId, ...dependencies.map((entry) => entry.revisionId)]),
        actualResult: "Not executed",
      };
    });
  if (cases.length === 0) throw new Error("There is no saved case to export.");
  return writeCaseWorkbook(cases, options.secrets);
}

/** XLSX-01: one sheet per group in the order given, one literal row per case. */
export async function writeCaseWorkbook(
  cases: readonly WorkbookCase[],
  secrets: readonly string[] = [],
): Promise<Buffer> {
  const groups = new Map<string, { name: string; sheet: string; cases: WorkbookCase[] }>();
  const taken = new Set<string>();
  for (const entry of cases) {
    let group = groups.get(entry.groupName);
    if (group === undefined) {
      const sheet = sheetName(entry.groupName, taken);
      taken.add(sheet.toLowerCase());
      group = { name: entry.groupName, sheet, cases: [] };
      groups.set(entry.groupName, group);
    }
    group.cases.push(entry);
  }

  const problems: string[] = [];
  const sheets = [...groups.values()].map((group, groupIndex) => ({
    name: group.sheet,
    rows: group.cases.map((entry, caseIndex) => {
      const { definition } = entry;
      const found = walkDependencies(definition, entry.resolveBlock, entry.dataset);
      problems.push(...found.problems.map((problem) => `${definition.id}: ${problem}`));
      const manual = found.problems.length === 0 ? cellsFor(entry) : { steps: "", expected: "" };
      const values = [
        definition.id,
        definition.reqId ?? "",
        definition.name,
        definition.description ?? "",
        (definition.preconditions ?? []).join("\n"),
        manual.steps,
        manual.expected,
        entry.actualResult,
        stringify(
          {
            formatVersion: FORMAT,
            group: { name: group.name, order: groupIndex + 1, sheet: group.sheet },
            caseOrder: caseIndex + 1,
            case: toPortable(definition),
            dependencies: found.dependencies.map(toPortable),
            resolutions: found.resolutions,
            assets: assetsOf([definition, ...found.dependencies]),
            history: entry.history,
          },
          { aliasDuplicateObjects: false, lineWidth: 0 },
        ),
      ];
      values.forEach((value, column) => {
        const where = `sheet ${group.sheet}, case ${definition.id}, column ${DEFINITION_HEADERS[column]}`;
        if (value.length > MAX_CELL) {
          problems.push(`${where} is too large for a workbook cell; export a ZIP and Instructions.md instead`);
        }
        if (secrets.some((secret) => secret !== "" && value.includes(secret))) {
          problems.push(`${where} contains a session credential`);
        }
      });
      return values;
    }),
  }));
  if (problems.length > 0) throw new Error(problems.join("; "));

  const workbook = new ExcelJS.Workbook();
  for (const planned of sheets) {
    const sheet = workbook.addWorksheet(planned.name);
    for (const values of [[...DEFINITION_HEADERS], ...planned.rows]) {
      const row = sheet.addRow([]);
      values.forEach((value, column) => {
        const cell = row.getCell(column + 1);
        cell.value = value;
        cell.numFmt = "@";
        cell.alignment = { wrapText: true, vertical: "top" };
      });
    }
  }
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

export interface WorkbookIssue {
  readonly sheet: string;
  readonly row: number | null;
  readonly column: string | null;
  readonly path: string | null;
  readonly reason: string;
}

export interface Placement {
  readonly sheet: string;
  readonly row: number | null;
  readonly group: string;
}

export type DefinitionWorkbook =
  | { readonly ok: false; readonly problems: readonly WorkbookIssue[] }
  | {
      readonly ok: true;
      readonly graph: GraphPackage;
      readonly placement: ReadonlyMap<string, Placement>;
      readonly notes: readonly string[];
    };

function checkArchive(bytes: Buffer): Promise<void> {
  if (bytes.length > MAX_FILE) return Promise.reject(new Error("The workbook exceeds the size limit."));
  return new Promise((resolve, reject) => {
    yauzl.fromBuffer(bytes, { lazyEntries: true }, (error, zip) => {
      if (error || !zip) return reject(new Error("The file is not a workbook."));
      let entries = 0;
      let expanded = 0;
      zip.on("entry", (entry: yauzl.Entry) => {
        entries += 1;
        expanded += entry.uncompressedSize;
        if (entries > MAX_ENTRIES || expanded > MAX_EXPANDED) {
          zip.close();
          reject(new Error("The workbook expands beyond the size limit."));
        } else zip.readEntry();
      });
      zip.once("end", () => resolve());
      zip.once("error", reject);
      zip.readEntry();
    });
  });
}

interface Envelope {
  readonly definition: CaseDefinition;
  readonly dependencies: readonly Dependency[];
  readonly history: readonly HistoryRecord[];
  readonly assets: readonly Asset[];
  readonly groupName: string;
  readonly groupSheet: string;
}

interface Issue {
  readonly path: string;
  readonly reason: string;
}

const KEYS = ["formatVersion", "group", "caseOrder", "case", "dependencies", "resolutions", "assets", "history"];

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isPosition = (value: unknown): boolean => Number.isInteger(value) && (value as number) >= 1;

function readEnvelope(source: string): { envelope: Envelope } | { issues: Issue[] } {
  const document = readDocument(source);
  if (!document.ok) return { issues: document.errors.map(({ path, reason }) => ({ path, reason })) };
  const value = document.value as Record<string, unknown>;
  const issues: Issue[] = [];
  const issue = (path: string, reason: string): void => void issues.push({ path, reason });

  if (value["formatVersion"] !== FORMAT) return { issues: [{ path: "formatVersion", reason: "unsupported version" }] };
  for (const key of Object.keys(value)) if (!KEYS.includes(key)) issue(key, "unknown field");
  for (const key of ["dependencies", "resolutions", "assets", "history"]) {
    if (!Array.isArray(value[key])) issue(key, "a list is required");
  }
  const group = value["group"];
  if (!isRecord(group) || typeof group["name"] !== "string" || group["name"].trim() === "" ||
      typeof group["sheet"] !== "string" || !isPosition(group["order"])) {
    issue("group", "a name, one-based order and sheet are required");
  }
  if (!isPosition(value["caseOrder"])) issue("caseOrder", "a one-based position is required");
  if (issues.length > 0) return { issues };

  const parse = (raw: unknown, path: string): VersionedDefinition | null => {
    if (!isRecord(raw) || !SUPPORTED_SCHEMA_VERSIONS.includes(raw["schemaVersion"] as number)) {
      issue(`${path}.schemaVersion`, "unsupported schema version");
      return null;
    }
    const text = toCaseYaml(fromPortable(raw) as unknown as CaseDefinition);
    const result = raw["kind"] === "case" ? parseCaseYaml(text) : raw["kind"] === "block" ? parseBlockYaml(text) : raw["kind"] === "dataset" ? parseDatasetYaml(text) : null;
    if (result === null) {
      issue(`${path}.kind`, "a case, block or dataset is required");
      return null;
    }
    if (!result.ok) {
      for (const error of result.errors) issue(`${path}.${error.path}`, error.reason);
      return null;
    }
    return "definition" in result ? result.definition : "block" in result ? result.block : result.dataset;
  };

  const definition = parse(value["case"], "case");
  const dependencies = (value["dependencies"] as unknown[]).map((raw, index) => parse(raw, `dependencies[${index}]`));
  if (definition !== null && definition.kind !== "case") issue("case.kind", "a case is required");
  if (dependencies.some((entry) => entry?.kind === "case")) issue("dependencies", "a dependency cannot be a case");
  if (issues.length > 0) return { issues };

  const carried = dependencies as Dependency[];
  const byRevision = new Map(carried.map((entry) => [entry.revisionId, entry]));
  if (byRevision.size !== carried.length) issue("dependencies", "a dependency revision is listed twice");
  const listed = new Map(
    (value["resolutions"] as unknown[]).flatMap((raw) =>
      isRecord(raw) && typeof raw["occurrence"] === "string" ? [[raw["occurrence"], raw as unknown as Resolution] as const] : [],
    ),
  );
  if (listed.size !== (value["resolutions"] as unknown[]).length) issue("resolutions", "each occurrence needs one resolution");

  const used = new Set<string>();
  const resolved = new Set<string>();
  const walk = (source: VersionedDefinition, chain: readonly string[], open: readonly string[]): void => {
    for (const step of stepsIn(source)) {
      if (step.kind !== "block" || step.blockRef === undefined) continue;
      const occurrence = [...chain, step.occurrenceId ?? step.id].join("/");
      const resolution = listed.get(occurrence);
      const block = resolution === undefined ? undefined : byRevision.get(resolution.revisionId);
      if (block?.kind !== "block" || block.uuid !== step.blockRef.uuid || resolution!.uuid !== block.uuid) {
        issue(`resolutions.${occurrence}`, "no carried block revision resolves this occurrence");
        continue;
      }
      resolved.add(occurrence);
      used.add(block.revisionId);
      if (!followsLatest(step.blockRef) && step.blockRef.revisionId !== block.revisionId) {
        issue(`resolutions.${occurrence}`, "the resolution disagrees with the pinned revision");
      }
      if (open.includes(block.uuid)) issue(`resolutions.${occurrence}`, "a block refers back to itself");
      else walk(block, occurrence.split("/"), [...open, block.uuid]);
    }
  };
  walk(definition!, [], []);
  const binding = (definition as CaseDefinition).dataset;
  if (binding !== undefined) {
    const table = byRevision.get(binding.revisionId);
    if (table?.kind !== "dataset" || table.uuid !== binding.uuid || listed.get("dataset")?.revisionId !== binding.revisionId) {
      issue("resolutions.dataset", "the pinned table revision is not carried");
    } else {
      resolved.add("dataset");
      used.add(table.revisionId);
    }
  }
  for (const occurrence of listed.keys()) {
    if (!resolved.has(occurrence)) issue(`resolutions.${occurrence}`, "this resolution matches no reference");
  }
  for (const entry of carried) {
    if (!used.has(entry.revisionId)) issue("dependencies", `${entry.id} is not used by this case`);
  }

  const expected = assetsOf([definition!, ...carried]);
  if (canonicalJson(value["assets"]) !== canonicalJson(expected)) {
    issue("assets", "the list does not match the baselines the definitions name");
  }
  if (issues.length > 0) return { issues };

  const { name, sheet } = group as { name: string; sheet: string };
  return {
    envelope: {
      definition: definition as CaseDefinition,
      dependencies: carried,
      history: value["history"] as HistoryRecord[],
      assets: expected,
      groupName: name,
      groupSheet: sheet,
    },
  };
}

function text(cell: ExcelJS.Cell): string {
  const value = cell.value;
  if (value === null || value === undefined) return "";
  if (typeof value === "object" && "richText" in value) return value.richText.map((part) => part.text).join("");
  return String(cell.text ?? "").replace(/\r\n/g, "\n");
}

export async function readDefinitionWorkbook(
  bytes: Buffer,
  hasAsset: (assetId: string, sha256: string) => boolean = () => false,
): Promise<DefinitionWorkbook> {
  const problems: WorkbookIssue[] = [];
  const report = (sheet: string, row: number | null, column: string | null, path: string | null, reason: string): void =>
    void problems.push({ sheet, row, column, path, reason });

  const workbook = new ExcelJS.Workbook();
  try {
    await checkArchive(bytes);
    await workbook.xlsx.load(bytes as unknown as ArrayBuffer);
  } catch (cause) {
    report("(workbook)", null, null, null, cause instanceof Error ? cause.message : String(cause));
    return { ok: false, problems };
  }

  const cases: (Envelope & { placement: Placement })[] = [];
  const notes: string[] = [];
  const tcids = new Map<string, string>();
  let count = 0;

  for (const sheet of workbook.worksheets) {
    if (sheet.actualRowCount === 0) continue;
    const columns = new Map<string, number>();
    sheet.getRow(1).eachCell((cell, column) => {
      const header = text(cell).trim();
      if (!(DEFINITION_HEADERS as readonly string[]).includes(header)) return;
      if (columns.has(header)) report(sheet.name, 1, header, null, "this header appears twice");
      columns.set(header, column);
    });
    const yamlColumn = columns.get("YAML");
    if (yamlColumn === undefined) {
      report(sheet.name, 1, "YAML", null,
        "there is no YAML column. Prose-only files cannot be imported; record or author the case in Atomy first");
      continue;
    }

    for (let number = 2; number <= sheet.rowCount; number += 1) {
      const row = sheet.getRow(number);
      const cell = (header: string): string => {
        const column = columns.get(header);
        return column === undefined ? "" : text(row.getCell(column));
      };
      if (DEFINITION_HEADERS.every((header) => cell(header).trim() === "")) continue;
      if ((count += 1) > MAX_ROWS) {
        report(sheet.name, number, null, null, "the workbook holds too many rows");
        return { ok: false, problems };
      }
      let formula = false;
      for (const [header, column] of columns) {
        const value = row.getCell(column).value as { formula?: unknown; sharedFormula?: unknown } | null;
        if (value !== null && typeof value === "object" && (value.formula !== undefined || value.sharedFormula !== undefined)) {
          report(sheet.name, number, header, null, "a formula is not allowed");
          formula = true;
        }
      }
      if (formula) continue;
      if (cell("YAML").trim() === "") {
        report(sheet.name, number, "YAML", null, "the YAML is missing");
        continue;
      }
      const read = readEnvelope(cell("YAML"));
      if ("issues" in read) {
        for (const issue of read.issues) report(sheet.name, number, "YAML", issue.path, issue.reason);
        continue;
      }
      const { definition } = read.envelope;
      if (columns.has("TCID") && cell("TCID") !== "" && cell("TCID") !== definition.id) {
        report(sheet.name, number, "TCID", "case.id", `the column says ${cell("TCID")} but the YAML says ${definition.id}`);
      }
      const earlier = tcids.get(definition.id);
      if (earlier !== undefined) report(sheet.name, number, "TCID", "case.id", `${definition.id} already appears on ${earlier}`);
      tcids.set(definition.id, `${sheet.name} row ${number}`);
      for (const [header, expected] of [["Req ID", definition.reqId ?? ""], ["Test case name", definition.name],
        ["Description", definition.description ?? ""], ["Pre-condition", (definition.preconditions ?? []).join("\n")]] as const) {
        if (cell(header) !== "" && cell(header) !== expected) {
          notes.push(`${sheet.name} row ${number}: ${header} differs from the YAML, which is used`);
        }
      }
      const group = sheet.name === read.envelope.groupSheet ? read.envelope.groupName : sheet.name;
      if (sheet.name !== read.envelope.groupSheet) {
        notes.push(`${sheet.name} row ${number}: the tab was renamed, so it is read as group ${sheet.name}`);
      }
      cases.push({ ...read.envelope, placement: { sheet: sheet.name, row: number, group } });
    }
  }

  const snapshots = new Map<string, VersionedDefinition>();
  const identities = new Map<string, string>();
  const history = new Map<string, HistoryRecord>();
  for (const entry of cases) {
    const { sheet, row } = entry.placement;
    for (const definition of [entry.definition, ...entry.dependencies]) {
      const known = snapshots.get(definition.revisionId);
      if (known !== undefined && canonicalJson(known) !== canonicalJson(definition)) {
        report(sheet, row, "YAML", "revisionId", `revision ${definition.revisionId} has contradictory content`);
      }
      snapshots.set(definition.revisionId, definition);
      for (const [key, value] of [[`uuid:${definition.uuid}`, `${definition.kind}:${definition.id}`],
        [`id:${definition.kind}:${definition.id}`, definition.uuid]] as const) {
        const earlier = identities.get(key);
        if (earlier !== undefined && earlier !== value) {
          report(sheet, row, "YAML", "uuid", `${definition.id} reuses an identity that means something else in this file`);
        }
        identities.set(key, value);
      }
    }
    for (const record of entry.history) {
      const known = history.get(record?.revisionId);
      if (known !== undefined && canonicalJson(known) !== canonicalJson(record)) {
        report(sheet, row, "YAML", "history", `revision ${record.revisionId} has contradictory history`);
      }
      history.set(record?.revisionId, record);
    }
  }

  if (problems.length === 0) {
    const validation = validateRevisionBundle(
      { snapshots: [...snapshots.values()], history: [...history.values()] },
      { lineage: () => null, content: () => null },
    );
    for (const reason of validation.problems) report("(workbook)", null, "YAML", "history", reason);
    if (cases.length === 0) report("(workbook)", null, null, null, "the workbook holds no case rows");
  }
  if (problems.length > 0) return { ok: false, problems };

  const followed = new Set(
    cases.flatMap((entry) => {
      const followers = new Set(
        [entry.definition, ...entry.dependencies.filter((item) => item.kind === "block")]
          .flatMap((item) => blockReferences(item))
          .filter(followsLatest)
          .map((reference) => reference.uuid),
      );
      return entry.dependencies.flatMap((item) => (followers.has(item.uuid) ? [item.revisionId] : []));
    }),
  );
  const rank = (definition: VersionedDefinition): number =>
    definition.kind === "dataset" ? 0 : definition.kind === "block" ? (followed.has(definition.revisionId) ? 2 : 1) : 3;
  for (const entry of cases) {
    const missing = entry.assets.filter((asset) => !hasAsset(asset.assetId, asset.sha256));
    if (missing.length > 0) {
      notes.push(`${entry.definition.id}: ${missing.length} baseline image(s) are not here. Import the full ZIP to bring them`);
    }
  }

  return {
    ok: true,
    graph: {
      roots: cases.map((entry) => ({ kind: "case", revisionId: entry.definition.revisionId })),
      entities: [...snapshots.values()]
        .sort((left, right) => rank(left) - rank(right))
        .map((definition) => ({ kind: definition.kind, definition })),
      assets: [],
      history: [...history.values()],
    },
    placement: new Map(cases.map((entry) => [entry.definition.revisionId, entry.placement])),
    notes,
  };
}
