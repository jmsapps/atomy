import {
  manualRows,
  stepsIn,
  type BlockDefinition,
  type BlockResolver,
  type CaseDefinition,
  type DatasetDefinition,
  type HistoryRecord,
  type Instruction,
  type Step,
  type VersionedDefinition,
} from "@atomy/core";
import { DEFINITION_HEADERS, type WorkspaceStore } from "@atomy/backend";
import ExcelJS from "exceljs";
import { stringify } from "yaml";

const FORMAT = 2;
const MAX_CELL = 32_767;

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

function assetsOf(definitions: readonly VersionedDefinition[]): Asset[] {
  const found = new Map<string, Asset>();
  for (const definition of definitions) {
    for (const step of stepsIn(definition)) {
      const baseline = step.screenshot?.baseline;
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

interface WorkbookCase {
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

export async function writeLegacyWorkbook(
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

async function writeCaseWorkbook(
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
