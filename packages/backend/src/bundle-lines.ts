import {
  canonicalJson,
  contentStep,
  describeField,
  describeTarget,
  fieldWords,
  instructionFor,
  instructionText,
  resolveInstructions,
  type BlockDefinition,
  type BundleLine,
  type CaseDefinition,
  type DatasetDefinition,
  type Instruction,
  type Step,
  type StepTarget,
  type VersionedDefinition,
} from "@atomy/core";

interface SourceLine {
  readonly key: string;
  readonly number: number | null;
  readonly text: string;
  readonly signature: string;
  readonly fields: Readonly<Record<string, unknown>>;
}

const CONTEXT = 2;
const LONG = 9;
const CREDENTIAL = /\{credential:[^}]*\}/g;

const signatureOf = (value: unknown): string => canonicalJson(value ?? null);

function readable(field: string, value: unknown): string {
  if (field === "target") return value === undefined ? "Not set" : describeTarget(value as StepTarget);
  if (field === "enabled") return value === false ? "Turned off" : "Turned on";
  if (field === "blockRef") {
    return (value as { follow?: string } | undefined)?.follow === "latest" ? "Follows the latest version" : "Pinned to a saved version";
  }
  const shown = describeField(field, value);
  return /^[[{]/.test(shown) ? "Changed" : shown.replace(CREDENTIAL, "a saved value");
}

function operationFields(step: Step): Record<string, unknown> {
  const { id: _id, bindings, descriptionBasis: _basis, ...rest } = contentStep(step) as Step;
  return {
    ...rest,
    ...Object.fromEntries(Object.entries(bindings ?? {}).map(([name, value]) => [`bindings.${name}`, value])),
  };
}

function instructionLines(steps: readonly Step[], instructions: readonly Instruction[] | undefined, start: number): SourceLine[] {
  const byId = new Map(steps.map((step) => [step.id, step]));
  return resolveInstructions({ steps, ...(instructions === undefined ? {} : { instructions }) }).map((instruction, index) => {
    const operations = instruction.operationIds.flatMap((id) => byId.get(id) ?? []);
    const written = instructionText(instruction, operations).replace(CREDENTIAL, "a saved value");
    const checks = instruction.text === undefined || instruction.text === ""
      ? []
      : operations.filter((step) => step.kind === "assert").map(instructionFor).filter((check) => !written.includes(check));
    const expected = [...(instruction.expectedResult === undefined ? [] : [instruction.expectedResult]), ...checks];
    return {
      key: operations[0]?.id ?? instruction.id,
      number: start + index + 1,
      text: [written, ...expected].join("\n"),
      signature: signatureOf([
        operations.map((step) => [step.id, operationFields(step)]),
        instruction.text ?? "",
        instruction.expectedResult ?? "",
        instruction.enabled ?? true,
      ]),
      fields: Object.assign({}, ...operations.map(operationFields)) as Record<string, unknown>,
    };
  });
}

function heading(key: string, label: string, value: unknown): SourceLine {
  const shown = Array.isArray(value) ? value.join(", ") : String(value ?? "");
  return { key: `field:${key}`, number: null, text: `${label}: ${shown === "" ? "none" : shown}`, signature: signatureOf(value), fields: {} };
}

function caseLines(definition: CaseDefinition): SourceLine[] {
  const lines = [
    heading("name", "Title", definition.name),
    heading("reqId", "Requirement", definition.reqId),
    heading("description", "Description", definition.description),
    heading("preconditions", "Before you start", definition.preconditions),
    heading("rows", "Table rows", definition.dataset?.rows),
    { ...heading("dataset", "Table", definition.dataset?.name ?? definition.dataset?.id), signature: signatureOf(definition.dataset?.revisionId) },
  ];
  let count = 0;
  for (const section of definition.sections) {
    const steps = instructionLines(section.steps, section.instructions, count);
    count += steps.length;
    lines.push(...steps);
  }
  return lines;
}

function blockLines(definition: BlockDefinition): SourceLine[] {
  const inputs = definition.inputs.map((input) => `${input.name}${input.required ? "" : " (optional)"}`);
  return [
    heading("name", "Title", definition.name),
    { ...heading("inputs", "Needs", inputs), signature: signatureOf(definition.inputs) },
    ...instructionLines(definition.steps, definition.instructions, 0),
  ];
}

function datasetLines(definition: DatasetDefinition): SourceLine[] {
  return [
    heading("name", "Title", definition.name),
    { ...heading("columns", "Columns", definition.columns.map((column) => column.name)), signature: signatureOf(definition.columns) },
    ...definition.rows.map((row, index): SourceLine => ({
      key: `row:${row.id}`,
      number: index + 1,
      text: definition.columns.map((column) => row.values[column.name] ?? "").join(" · "),
      signature: signatureOf(row),
      fields: Object.fromEntries(Object.entries(row.values).map(([name, value]) => [`values.${name}`, value])),
    })),
  ];
}

function linesOf(definition: VersionedDefinition): SourceLine[] {
  if (definition.kind === "case") return caseLines(definition);
  return definition.kind === "block" ? blockLines(definition) : datasetLines(definition);
}

function sharedLines(left: readonly SourceLine[], right: readonly SourceLine[]): ReadonlySet<string> {
  const lengths = Array.from({ length: left.length + 1 }, () => new Array<number>(right.length + 1).fill(0));
  const alike = (i: number, j: number): boolean =>
    left[i]!.key === right[j]!.key && left[i]!.signature === right[j]!.signature;
  for (let i = left.length - 1; i >= 0; i -= 1) {
    for (let j = right.length - 1; j >= 0; j -= 1) {
      lengths[i]![j] = alike(i, j) ? lengths[i + 1]![j + 1]! + 1 : Math.max(lengths[i + 1]![j]!, lengths[i]![j + 1]!);
    }
  }
  const shared = new Set<string>();
  for (let i = 0, j = 0; i < left.length && j < right.length; ) {
    if (alike(i, j)) {
      shared.add(left[i]!.key);
      i += 1;
      j += 1;
    } else if (lengths[i + 1]![j]! >= lengths[i]![j + 1]!) i += 1;
    else j += 1;
  }
  return shared;
}

function differencesFrom(line: SourceLine, other: SourceLine): readonly string[] {
  return [...new Set([...Object.keys(line.fields), ...Object.keys(other.fields)])]
    .filter((field) => signatureOf(line.fields[field]) !== signatureOf(other.fields[field]))
    .map((field) => `${fieldWords(field)}: ${readable(field, line.fields[field])}`)
    .map((words) => words.charAt(0).toUpperCase() + words.slice(1));
}

function condensed(lines: readonly BundleLine[]): readonly BundleLine[] {
  if (lines.length <= LONG) return lines;
  const near = (index: number): boolean =>
    lines.slice(Math.max(0, index - CONTEXT), index + CONTEXT + 1).some((line) => line.changed);
  const shown: BundleLine[] = [];
  let hidden = 0;
  const flush = (): void => {
    if (hidden > 0) shown.push({ number: null, text: `${hidden} more ${hidden === 1 ? "step is" : "steps are"} the same`, changed: false });
    hidden = 0;
  };
  for (const [index, line] of lines.entries()) {
    if (!near(index)) hidden += 1;
    else {
      flush();
      shown.push(line);
    }
  }
  flush();
  return shown;
}

function marked(side: readonly SourceLine[], other: readonly SourceLine[], shared: ReadonlySet<string>): readonly BundleLine[] {
  const elsewhere = new Map(other.map((line) => [line.key, line]));
  const own = new Set(side.map((line) => line.key));
  const lines: { readonly line: BundleLine; readonly key: string }[] = side.flatMap((line) => {
    const changed = !shared.has(line.key);
    if (line.number === null && !changed) return [];
    const opposite = elsewhere.get(line.key);
    const details = changed && opposite !== undefined && opposite.text === line.text ? differencesFrom(line, opposite) : [];
    return [{ key: line.key, line: { number: line.number, text: [line.text, ...details].join("\n"), changed } }];
  });
  let after = -1;
  for (const missing of other) {
    if (own.has(missing.key)) {
      after = lines.findIndex((entry) => entry.key === missing.key);
      continue;
    }
    after += 1;
    lines.splice(after, 0, { key: missing.key, line: { number: null, text: `Not here: ${missing.text}`, changed: true } });
  }
  return condensed(lines.map((entry) => entry.line));
}

export function compareLines(current: VersionedDefinition, incoming: VersionedDefinition): {
  readonly current: readonly BundleLine[];
  readonly incoming: readonly BundleLine[];
} {
  const [left, right] = [linesOf(current), linesOf(incoming)];
  const shared = sharedLines(left, right);
  return { current: marked(left, right, shared), incoming: marked(right, left, shared) };
}

export function plainLines(definition: VersionedDefinition): readonly BundleLine[] {
  return linesOf(definition).filter((line) => line.number !== null).map(({ number, text }) => ({ number, text, changed: false }));
}
