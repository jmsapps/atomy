import { bindBlockSteps, withCurrentBlockName, type BlockDefinition, type BlockResolver } from "./blocks.js";
import { definitionToDraft, instructionText, numberedSteps, type CaseDraft, type Step } from "./case-draft.js";
import { applyRow, selectedRows, type DatasetDefinition, type DatasetRow } from "./datasets.js";
import type { CaseDefinition } from "./definition.js";
import { resolveInstructions, type Instruction } from "./instructions.js";
import { screenshotCaption } from "./screenshots.js";

export interface ManualStep {
  readonly stepId: string;
  readonly number: string;
  readonly section: string;
  readonly instruction: string;
  readonly expected: readonly string[];
  readonly evidence: readonly string[];
  readonly enabled: boolean;
}

export interface ManualRow {
  readonly rowId: string | null;
  readonly steps: readonly ManualStep[];
}

const MAX_DEPTH = 16;

function expectedText(step: Step): string {
  if (step.kind === "manual") return step.expected ?? "";
  if (step.kind !== "assert") return "";
  switch (step.operator) {
    case "visible":
      return "The element is visible.";
    case "hidden":
      return "The element is hidden.";
    case "equals":
      return `The value is “${step.expected ?? ""}”.`;
    case "contains":
      return `The value contains “${step.expected ?? ""}”.`;
    case "enabled":
      return "The element is enabled.";
    case "disabled":
      return "The element is disabled.";
    case "checked":
      return "The element is ticked.";
    default:
      return step.expected === undefined ? "" : `The result is “${step.expected}”.`;
  }
}

interface Numbered {
  readonly instruction: Instruction;
  readonly operations: readonly Step[];
  readonly number: string;
  readonly section: string;
  readonly sectionEnabled: boolean;
}

interface Context {
  readonly resolve: BlockResolver | undefined;
  readonly row: DatasetRow | null;
}

function named(step: Step, { resolve }: Context): Step {
  return withCurrentBlockName(step, () => resolve?.(step.blockRef!)?.name);
}

function describe(entry: Numbered, context: Context): ManualStep[] {
  const operations = context.row === null ? entry.operations : entry.operations.map((step) => applyRow(step, context.row!));
  const enabled =
    entry.sectionEnabled && entry.instruction.enabled !== false && operations.some((step) => step.enabled !== false);
  const included = enabled ? operations.filter((step) => step.enabled !== false) : operations;
  const live = included.map((step) => named(step, context));

  const expected = live.map(expectedText).filter((text) => text !== "");
  const evidence = live.flatMap((step) => (step.screenshot === undefined ? [] : [screenshotCaption(step)]));
  const nested: ManualStep[] = [];
  let adopted: string | null = null;

  live.forEach((step) => {
    if (step.kind !== "block" || step.blockRef === undefined || context.resolve === undefined) return;
    const block = context.resolve(step.blockRef);
    if (block === null) return;
    const label = entry.operations.length === 1 ? entry.number : `${entry.number}.${entry.operations.findIndex((item) => item.id === step.id) + 1}`;
    const children = blockSteps(block, step, label, entry, context, 1).map((child) => ({ ...child, enabled: child.enabled && enabled }));
    const direct = children.filter((child) => child.number.split(".").length === label.split(".").length + 1);
    if (direct.length === 1) {
      const [only] = direct;
      expected.push(...only!.expected);
      evidence.push(...only!.evidence);
      if (live.length === 1) adopted = only!.instruction;
    } else nested.push(...children);
  });

  const written = entry.instruction.text ?? "";
  const resolved = written !== "" && context.row !== null
    ? (applyRow({ id: "", kind: "manual", enabled: true, description: written }, context.row).description ?? written)
    : written;
  const wanted = entry.instruction.expectedResult ?? "";
  return [
    {
      stepId: live[0]?.id ?? entry.instruction.id,
      number: entry.number,
      section: entry.section,
      instruction: resolved !== "" ? resolved : (adopted ?? instructionText({ ...entry.instruction, text: "" }, live)),
      expected: wanted !== "" ? [wanted] : expected,
      evidence,
      enabled,
    },
    ...nested,
  ];
}

function blockSteps(
  block: BlockDefinition,
  reference: Step,
  prefix: string,
  parent: Numbered,
  context: Context,
  depth: number,
): ManualStep[] {
  if (depth > MAX_DEPTH) return [];
  const steps = bindBlockSteps(block, reference);
  const byId = new Map(steps.map((step) => [step.id, named(step, context)]));
  return resolveInstructions(block).flatMap((instruction, index) => {
    const number = `${prefix}.${index + 1}`;
    const operations = instruction.operationIds.flatMap((id) => byId.get(id) ?? []);
    if (!operations.some((step) => step.enabled !== false)) return [];
    const inner = operations.length === 1 && operations[0]!.kind === "block" ? operations[0]! : null;
    const nestedBlock = inner?.blockRef === undefined ? null : (context.resolve?.(inner.blockRef) ?? null);
    const own = describe(
      { instruction, operations, number, section: parent.section, sectionEnabled: true },
      { ...context, resolve: undefined },
    );
    return nestedBlock === null ? own : [...own, ...blockSteps(nestedBlock, inner!, number, parent, context, depth + 1)];
  });
}

export function manualSteps(draft: CaseDraft, resolve?: BlockResolver, row: DatasetRow | null = null): readonly ManualStep[] {
  const context = { resolve, row };
  return numberedSteps(draft).flatMap((entry) => {
    const section = draft.sections.find((candidate) => candidate.id === entry.sectionId)!;
    return describe(
      { ...entry, number: `${entry.number}`, section: section.name, sectionEnabled: section.enabled !== false },
      context,
    );
  });
}

export function manualRows(
  definition: CaseDefinition,
  resolve?: BlockResolver,
  dataset: DatasetDefinition | null = null,
): readonly ManualRow[] {
  const draft = definitionToDraft(definition);
  const rows = selectedRows(definition.dataset, dataset);
  return rows.length === 0
    ? [{ rowId: null, steps: manualSteps(draft, resolve) }]
    : rows.map((row) => ({ rowId: row.id, steps: manualSteps(draft, resolve, row) }));
}


export function operationNumbers(definition: CaseDefinition, resolve: BlockResolver): ReadonlyMap<string, string> {
  const numbers = new Map<string, string>();
  const blockOf = (step: Step): BlockDefinition | null =>
    step.kind === "block" && step.blockRef !== undefined ? resolve(step.blockRef) : null;

  const assign = (step: Step, path: string, number: string, depth: number): void => {
    const block = blockOf(step);
    if (block === null || depth > MAX_DEPTH) {
      numbers.set(`${path}/${step.id}`, number);
      return;
    }
    const within = `${path}/${step.occurrenceId ?? step.id}`;
    for (const child of block.steps) assign(child, within, number, depth + 1);
  };

  const liveSteps = (block: BlockDefinition) => {
    const byId = new Map(block.steps.map((step) => [step.id, step]));
    return resolveInstructions(block)
      .map(({ operationIds }, index) => ({ index, operations: operationIds.flatMap((id) => byId.get(id) ?? []) }))
      .filter(({ operations }) => operations.some((step) => step.enabled !== false));
  };

  const nest = (step: Step, path: string, prefix: string, depth: number): void => {
    const block = blockOf(step);
    if (block === null || depth > MAX_DEPTH) return assign(step, path, prefix, depth);
    const within = `${path}/${step.occurrenceId ?? step.id}`;
    for (const { index, operations } of liveSteps(block)) {
      const number = `${prefix}.${index + 1}`;
      const [first, ...others] = operations;
      if (others.length === 0) nest(first!, within, number, depth + 1);
      else for (const operation of operations) assign(operation, within, number, depth + 1);
    }
  };

  for (const { sectionId, number, operations } of numberedSteps(definitionToDraft(definition))) {
    const path = `${definition.uuid}/${sectionId}`;
    operations.forEach((step, index) => {
      const block = blockOf(step);
      if (block === null || liveSteps(block).length === 1) assign(step, path, `${number}`, 1);
      else nest(step, path, operations.length === 1 ? `${number}` : `${number}.${index + 1}`, 1);
    });
  }
  return numbers;
}
