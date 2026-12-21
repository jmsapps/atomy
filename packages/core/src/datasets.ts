import type { Step } from "./case-draft.js";
import type { CaseDefinition, ValidationError } from "./definition.js";
import { CREDENTIAL_ALIASES, SUPPORTED_SCHEMA_VERSIONS } from "./definition.js";

export const DATASET_COLUMN_TYPES = ["text", "number", "boolean", "credential"] as const;
export type DatasetColumnType = (typeof DATASET_COLUMN_TYPES)[number];

export interface DatasetColumn {
  readonly name: string;
  readonly type: DatasetColumnType;
  readonly required?: boolean;
  /** STORE-02: a sensitive column may only ever carry an alias. */
  readonly sensitive?: boolean;
}

/** BLK-04: one row, keyed by an ID that stays stable as the table is edited. */
export interface DatasetRow {
  readonly id: string;
  readonly values: Readonly<Record<string, string>>;
}

export interface DatasetDefinition {
  readonly schemaVersion: number;
  readonly kind: "dataset";
  readonly uuid: string;
  readonly id: string;
  readonly name: string;
  readonly revisionId: string;
  readonly description?: string;
  readonly columns: readonly DatasetColumn[];
  readonly rows: readonly DatasetRow[];
}

/** RUN-01: the exact table revision and rows a case was frozen against. */
export interface DatasetBinding {
  readonly uuid: string;
  readonly revisionId: string;
  readonly id?: string;
  readonly name?: string;
  /** The row IDs selected for independent runs, in the order they will run. */
  readonly rows: readonly string[];
}

const DATASET_REFERENCE = /\{dataset:\s*([^}]+)\}/g;
const CREDENTIAL_LITERAL = /^\{credential:\s*([^}]+)\}$/;

export function datasetReferences(value: string | undefined): readonly string[] {
  const found = new Set<string>();
  for (const match of (value ?? "").matchAll(DATASET_REFERENCE)) {
    const name = match[1]?.trim();
    if (name !== undefined && name !== "") found.add(name);
  }
  return [...found];
}

export function datasetColumnsUsedBy(step: Step): readonly string[] {
  return [
    ...datasetReferences(step.value),
    ...datasetReferences(step.expected),
    ...datasetReferences(step.target?.name),
    ...datasetReferences(step.description),
    ...Object.values(step.bindings ?? {}).flatMap(datasetReferences),
  ];
}

function isCredentialAlias(value: string): boolean {
  const match = CREDENTIAL_LITERAL.exec(value);
  if (match === null) return false;
  return (CREDENTIAL_ALIASES as readonly string[]).includes(match[1]?.trim() ?? "");
}

/** DATA-01 / DATA-03: a table is only usable if every row fits its own columns. */
export function validateDataset(dataset: DatasetDefinition): readonly ValidationError[] {
  const errors: ValidationError[] = [];
  const entity = `dataset ${dataset.id}`;
  const columns = new Map<string, DatasetColumn>();

  if (!SUPPORTED_SCHEMA_VERSIONS.includes(dataset.schemaVersion)) {
    errors.push({
      entity,
      path: "schemaVersion",
      field: "schemaVersion",
      reason: `unsupported schema version ${String(dataset.schemaVersion)}`,
    });
  }

  for (const [index, column] of dataset.columns.entries()) {
    const path = `columns[${index}]`;
    if (column.name.trim() === "") {
      errors.push({ entity, path, field: "name", reason: "a column needs a name" });
    }
    if (columns.has(column.name)) {
      errors.push({ entity, path, field: "name", reason: `duplicate column ${column.name}` });
    }
    if (!(DATASET_COLUMN_TYPES as readonly string[]).includes(column.type)) {
      errors.push({ entity, path, field: "type", reason: `unknown column type ${String(column.type)}` });
    }
    columns.set(column.name, column);
  }

  if (dataset.rows.length === 0) {
    errors.push({ entity, path: "rows", field: "rows", reason: "a dataset needs at least one row" });
  }

  const rowIds = new Set<string>();
  for (const [index, row] of dataset.rows.entries()) {
    const path = `rows[${index}]`;
    if (row.id.trim() === "") {
      errors.push({ entity, path, field: "id", reason: "a row needs an id" });
    }
    // BLK-04: a row ID is an identity, so two rows cannot share one.
    if (rowIds.has(row.id)) {
      errors.push({ entity, path, field: "id", reason: `duplicate row id ${row.id}` });
    }
    rowIds.add(row.id);

    for (const name of Object.keys(row.values)) {
      if (!columns.has(name)) {
        errors.push({ entity, path, field: name, reason: `unknown column ${name}` });
      }
    }

    for (const column of dataset.columns) {
      const value = row.values[column.name];
      if (value === undefined || value === "") {
        if (column.required === true) {
          errors.push({ entity, path, field: column.name, reason: `${column.name} is required` });
        }
        continue;
      }
      if (column.type === "number" && Number.isNaN(Number(value))) {
        errors.push({ entity, path, field: column.name, reason: `${value} is not a number` });
      }
      if (column.type === "boolean" && value !== "true" && value !== "false") {
        errors.push({ entity, path, field: column.name, reason: `${value} is not true or false` });
      }
      // DATA-03 / STORE-02: a secret never travels as a literal, at any width.
      if ((column.type === "credential" || column.sensitive === true) && !isCredentialAlias(value)) {
        errors.push({
          entity,
          path,
          field: column.name,
          reason: `${column.name} must hold a session credential alias, not a value`,
        });
      }
    }
  }

  return errors;
}

/** DATA-03: every `{dataset: column}` a case uses must exist in the table it pinned. */
export function validateDatasetUse(
  definition: CaseDefinition,
  dataset: DatasetDefinition | null,
): readonly ValidationError[] {
  const errors: ValidationError[] = [];
  const entity = `case ${definition.id}`;
  const columns = new Set((dataset?.columns ?? []).map((column) => column.name));

  for (const [sectionIndex, section] of definition.sections.entries()) {
    for (const [stepIndex, step] of section.steps.entries()) {
      const used = datasetColumnsUsedBy(step);
      if (used.length === 0) continue;
      const path = `sections[${sectionIndex}].steps[${stepIndex}]`;
      if (dataset === null) {
        errors.push({ entity, path, field: "value", reason: "this case uses dataset values but has no table" });
        continue;
      }
      for (const name of used) {
        if (!columns.has(name)) {
          errors.push({ entity, path, field: "value", reason: `unknown dataset column ${name}` });
        }
      }
    }
  }

  const known = new Set((dataset?.rows ?? []).map((row) => row.id));
  for (const id of definition.dataset?.rows ?? []) {
    if (!known.has(id)) {
      errors.push({ entity, path: "dataset.rows", field: "rows", reason: `unknown row ${id}` });
    }
  }

  return errors;
}

function substitute(
  value: string | undefined,
  row: DatasetRow,
): string | undefined {
  if (value === undefined) return undefined;
  return value.replace(DATASET_REFERENCE, (whole, raw: string) => row.values[raw.trim()] ?? whole);
}

/** RUN-01: the values of one row, folded into a step before the run begins. */
export function applyRow(step: Step, row: DatasetRow): Step {
  const value = substitute(step.value, row);
  const expected = substitute(step.expected, row);
  const description = substitute(step.description, row);
  const name = substitute(step.target?.name, row);
  return {
    ...step,
    ...(value === undefined ? {} : { value }),
    ...(expected === undefined ? {} : { expected }),
    ...(description === undefined ? {} : { description }),
    ...(step.target === undefined || name === undefined ? {} : { target: { ...step.target, name } }),
  };
}

/** The rows a case selected, in the table's own order, skipping any that went away. */
export function selectedRows(
  binding: DatasetBinding | undefined,
  dataset: DatasetDefinition | null,
): readonly DatasetRow[] {
  if (binding === undefined || dataset === null) return [];
  const wanted = new Set(binding.rows);
  return dataset.rows.filter((row) => wanted.has(row.id));
}
