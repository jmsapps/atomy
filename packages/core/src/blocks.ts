import { instructionFor, type Step } from "./case-draft.js";
import {
  replaceOperations,
  resolveInstructions,
  validateInstructionBoundaries,
  type Instruction,
} from "./instructions.js";
import {
  validateCredentialReferences,
  type CaseDefinition,
  type SectionDefinition,
  type ValidationError,
} from "./definition.js";
import {
  canonicalCredentialId,
  credentialIdsIn,
  credentialReferenceId,
  credentialValue,
  isCredentialId,
  isLegacyAlias,
  lockedCredentialId,
  type CredentialReference,
} from "./credentials.js";
import { SCHEMA_VERSION, SUPPORTED_SCHEMA_VERSIONS } from "./definition.js";

export const BLOCK_INPUT_TYPES = ["text", "number", "choice", "credential"] as const;
export type BlockInputType = (typeof BLOCK_INPUT_TYPES)[number];

/** BLK-01: one typed, documented input a case supplies when it binds the block. */
export interface BlockInput {
  readonly name: string;
  readonly label?: string;
  readonly type: BlockInputType;
  readonly required: boolean;
  /** Permitted values for a choice input. */
  readonly allowed?: readonly string[];
  /** DATA-03: a default is convenience, never a secret. */
  readonly default?: string;
}

/** BLK-01: a named, revisioned sequence of steps shared by many cases. */
export interface BlockDefinition {
  readonly schemaVersion: number;
  readonly kind: "block";
  readonly uuid: string;
  readonly id: string;
  readonly name: string;
  readonly revisionId: string;
  readonly description?: string;
  readonly tags?: readonly string[];
  readonly credentials?: readonly CredentialReference[];
  readonly inputs: readonly BlockInput[];
  readonly steps: readonly Step[];
  readonly instructions?: readonly Instruction[];
}

/** BLK-02: how one case insertion points at one exact block revision. */
export interface BlockBinding {
  readonly uuid: string;
  readonly revisionId: string;
  readonly id?: string;
  readonly name?: string;
  /**
   * PROJ-05: Follow latest is the default for a new reference, so it resolves the
   * project's active revision. §8.2 keeps an existing POC reference pinned, which
   * is what the absence of this field means.
   */
  readonly follow?: "latest" | "pinned";
}

/** PROJ-05: whether this reference takes the block's newest published revision. */
export function followsLatest(binding: BlockBinding): boolean {
  return binding.follow === "latest";
}

export type BlockResolver = (binding: BlockBinding) => BlockDefinition | null;

export function withNewBlocks(resolve: BlockResolver, blocks: readonly BlockDefinition[]): BlockResolver {
  return (binding) => resolve(binding) ?? blocks.find((block) => block.uuid === binding.uuid) ?? null;
}

export function usedNewBlocks(
  steps: readonly Step[],
  blocks: readonly BlockDefinition[],
): readonly BlockDefinition[] {
  const referenced = new Set(steps.map((step) => step.blockRef?.uuid));
  const used = [...blocks].reverse().filter((block) => {
    if (!referenced.has(block.uuid)) return false;
    block.steps.forEach((step) => referenced.add(step.blockRef?.uuid));
    return true;
  });
  return used.reverse();
}

function visitBlocks(
  steps: readonly Step[],
  resolve: BlockResolver,
  visit: (blockUuid: string, block: BlockDefinition | null) => void,
): void {
  const opened = new Set<string>();
  const open = (step: Step): void => {
    if (step.kind !== "block" || step.blockRef === undefined) return;
    const block = resolve(step.blockRef);
    visit(step.blockRef.uuid, block);
    if (block === null || opened.has(block.revisionId)) return;
    opened.add(block.revisionId);
    block.steps.forEach(open);
  };
  steps.forEach(open);
}

export function reachedBlocks(steps: readonly Step[], resolve: BlockResolver): ReadonlySet<string> {
  const reached = new Set<string>();
  visitBlocks(steps, resolve, (blockUuid) => reached.add(blockUuid));
  return reached;
}

export function credentialsInBlocks(steps: readonly Step[], resolve: BlockResolver): readonly CredentialReference[] {
  const found = new Map<string, CredentialReference>();
  visitBlocks(steps, resolve, (_blockUuid, block) => {
    for (const reference of block?.credentials ?? []) {
      if (!found.has(reference.id)) found.set(reference.id, reference);
    }
  });
  return [...found.values()];
}

export function credentialsFilledBy(steps: readonly Step[]): readonly string[] {
  const ids = steps.flatMap(({ value, bindings }) => [value, ...Object.values(bindings ?? {})].flatMap(credentialIdsIn));
  return [...new Set(ids)].filter((id) => isCredentialId(id) && !isLegacyAlias(id));
}

export function withCurrentBlockName(step: Step, nameOf: (blockUuid: string) => string | undefined): Step {
  if (step.blockRef === undefined) return step;
  const name = nameOf(step.blockRef.uuid);
  return name === undefined || name === step.blockRef.name ? step : { ...step, blockRef: { ...step.blockRef, name } };
}

const INPUT_REFERENCE = /\{input:\s*([^}]+)\}/g;
const SENSITIVE_INPUT = /pass|secret|token|otp/i;

export function inputReferences(value: string | undefined): readonly string[] {
  const found = new Set<string>();
  for (const match of (value ?? "").matchAll(INPUT_REFERENCE)) {
    const name = match[1]?.trim();
    if (name !== undefined && name !== "") found.add(name);
  }
  return [...found];
}

function referencedBy(step: Step): readonly string[] {
  return [
    ...inputReferences(step.value),
    ...inputReferences(step.expected),
    ...inputReferences(step.target?.name),
    ...inputReferences(step.description),
  ];
}

/** BLK-01 / DATA-03: a block is only usable if its inputs are well formed. */
export function validateBlock(block: BlockDefinition): readonly ValidationError[] {
  const errors: ValidationError[] = [];
  const entity = `block ${block.id}`;
  const names = new Set<string>();
  errors.push(...validateCredentialReferences(entity, block.credentials ?? []));

  if (!SUPPORTED_SCHEMA_VERSIONS.includes(block.schemaVersion)) {
    errors.push({
      entity,
      path: "schemaVersion",
      field: "schemaVersion",
      reason: `unsupported schema version ${String(block.schemaVersion)}`,
    });
  }

  if (block.steps.length === 0) {
    errors.push({ entity, path: "steps", field: "steps", reason: "a block needs at least one step" });
  }

  for (const [index, input] of block.inputs.entries()) {
    const path = `inputs[${index}]`;
    if (input.name.trim() === "") {
      errors.push({ entity, path, field: "name", reason: "an input needs a name" });
    }
    if (names.has(input.name)) {
      errors.push({ entity, path, field: "name", reason: `duplicate input ${input.name}` });
    }
    names.add(input.name);

    if (!(BLOCK_INPUT_TYPES as readonly string[]).includes(input.type)) {
      errors.push({ entity, path, field: "type", reason: `unknown input type ${String(input.type)}` });
    }
    if (input.type === "choice" && (input.allowed ?? []).length === 0) {
      errors.push({ entity, path, field: "allowed", reason: "a choice input needs allowed values" });
    }
    if (input.default !== undefined && SENSITIVE_INPUT.test(input.name)) {
      errors.push({
        entity,
        path,
        field: "default",
        reason: "a credential input must not carry a default value",
      });
    }
    if (
      input.default !== undefined &&
      input.type === "choice" &&
      !(input.allowed ?? []).includes(input.default)
    ) {
      errors.push({ entity, path, field: "default", reason: `default ${input.default} is not allowed` });
    }
  }

  const stepIds = new Set<string>();
  const occurrenceIds = new Set<string>();

  errors.push(
    ...validateInstructionBoundaries(entity, `block ${block.id}`, "", block, new Set<string>()),
  );

  for (const [index, step] of block.steps.entries()) {
    const path = `steps[${index}]`;
    // DATA-04: an expanded step is keyed by its leaf ID, so two cannot share one.
    if (stepIds.has(step.id)) {
      errors.push({ entity, path, field: "id", reason: `duplicate step id ${step.id}` });
    }
    stepIds.add(step.id);

    if (step.kind === "block") {
      if (step.blockRef === undefined || step.blockRef.revisionId === "") {
        errors.push({ entity, path, field: "blockRef", reason: "a block step must pin a revision" });
      }
      const occurrenceId = step.occurrenceId ?? step.id;
      if (occurrenceIds.has(occurrenceId)) {
        errors.push({ entity, path, field: "occurrenceId", reason: `duplicate occurrence ${occurrenceId}` });
      }
      occurrenceIds.add(occurrenceId);
    }

    for (const name of [...referencedBy(step), ...Object.values(step.bindings ?? {}).flatMap(inputReferences)]) {
      if (!names.has(name)) {
        errors.push({ entity, path, field: "value", reason: `unknown input ${name}` });
      }
    }
  }

  return errors;
}

export interface BindingProblem {
  readonly occurrenceId: string;
  readonly input: string;
  readonly reason: string;
}

function boundValue(input: BlockInput, bindings: Readonly<Record<string, string>>): string | undefined {
  const bound = bindings[input.name] ?? input.default;
  if (input.type !== "credential") return bound;
  const id = credentialReferenceId(bound);
  if (id !== null) return credentialValue(canonicalCredentialId(id));
  const locked = bound === undefined || bound === "" ? lockedCredentialId(input.name) : null;
  return locked === null ? bound : credentialValue(locked);
}

/** BLK-03: every required input bound, every bound value one the block accepts. */
export function validateBinding(
  block: BlockDefinition,
  step: Step,
): readonly BindingProblem[] {
  const problems: BindingProblem[] = [];
  const occurrenceId = step.occurrenceId ?? step.id;
  const bindings = step.bindings ?? {};
  const declared = new Map(block.inputs.map((input) => [input.name, input]));

  for (const input of block.inputs) {
    const bound = boundValue(input, bindings);
    if (bound === undefined || bound === "") {
      if (input.required) {
        problems.push({ occurrenceId, input: input.name, reason: `${input.name} is required` });
      }
      continue;
    }
    if (input.type === "choice" && !(input.allowed ?? []).includes(bound)) {
      problems.push({
        occurrenceId,
        input: input.name,
        reason: `${bound} is not one of ${(input.allowed ?? []).join(", ")}`,
      });
    }
    if (input.type === "number" && Number.isNaN(Number(bound))) {
      problems.push({ occurrenceId, input: input.name, reason: `${bound} is not a number` });
    }
    if (input.type === "credential" && !isCredentialAlias(bound)) {
      problems.push({
        occurrenceId,
        input: input.name,
        reason: `${input.name} must bind a session credential, not a value`,
      });
    }
  }

  for (const name of Object.keys(bindings)) {
    if (!declared.has(name)) {
      problems.push({ occurrenceId, input: name, reason: `${name} is not an input of this block` });
    }
  }

  return problems;
}

function isCredentialAlias(value: string): boolean {
  const match = /^\{credential:\s*([^}]+)\}$/.exec(value);
  if (match === null) return false;
  return isCredentialId(match[1]?.trim() ?? "");
}

function substitute(value: string | undefined, values: ReadonlyMap<string, string>): string | undefined {
  if (value === undefined) return undefined;
  return value.replace(INPUT_REFERENCE, (whole, raw: string) => values.get(raw.trim()) ?? whole);
}

/** Fills every `{input: name}` reference a step carries, leaving the rest untouched. */
function applyValues(step: Step, values: ReadonlyMap<string, string>): Step {
  const value = substitute(step.value, values);
  const expected = substitute(step.expected, values);
  const description = substitute(step.description, values);
  const name = substitute(step.target?.name, values);
  return {
    ...step,
    ...(value === undefined ? {} : { value }),
    ...(expected === undefined ? {} : { expected }),
    ...(description === undefined ? {} : { description }),
    ...(step.target === undefined || name === undefined
      ? {}
      : { target: { ...step.target, name } }),
  };
}

function boundValues(block: BlockDefinition, step: Step): ReadonlyMap<string, string> {
  const bindings = step.bindings ?? {};
  const values = new Map<string, string>();
  for (const input of block.inputs) {
    const bound = boundValue(input, bindings);
    // An empty binding is not a binding: the reference stays visible rather than
    // quietly becoming an empty value.
    if (bound !== undefined && bound !== "") values.set(input.name, bound);
  }
  return values;
}

export interface ExpandedStep {
  readonly step: Step;
  readonly sectionId: string;
  readonly instructionId: string | null;
  /** DATA-04: case UUID, section, the chain of occurrence IDs, then the leaf step. */
  readonly occurrence: string;
  /** The occurrence this step came from, or null for a step written in the case. */
  readonly occurrenceId: string | null;
  readonly blockUuid: string | null;
  readonly blockRevisionId: string | null;
  readonly blockRevisionIds: readonly string[];
  /** BLK-02: an expanded reference is read-only inside the case. */
  readonly readOnly: boolean;
}

export class ExpansionError extends Error {
  readonly path: string;

  constructor(message: string, path: string) {
    super(message);
    this.name = "ExpansionError";
    this.path = path;
  }
}

export const MAX_EXPANDED_STEPS = 10_000;
export const MAX_BLOCK_DEPTH = 16;

interface ExpansionContext {
  readonly definition: CaseDefinition;
  readonly resolve: BlockResolver;
  readonly sectionId: string;
  readonly owners: ReadonlyMap<string, string>;
  readonly instructionId: string | null;
  /** DATA-04: the chain of occurrence IDs this step sits under. */
  readonly chain: readonly string[];
  /** The block UUIDs already open above this point, for cycle detection. */
  readonly ancestors: readonly string[];
  /** The block revisions already open, named so a failure reads like a path. */
  readonly trail: readonly string[];
  readonly values: ReadonlyMap<string, string>;
  readonly insideBlock: boolean;
  readonly blockUuid: string | null;
  readonly blockRevisionId: string | null;
  readonly blockRevisionIds: readonly string[];
  readonly counter: { total: number };
}

function sourcePath(context: ExpansionContext, leaf?: string): string {
  return [context.definition.id, context.sectionId, ...context.trail, leaf]
    .filter((part) => part !== undefined && part !== "")
    .join(" → ");
}

/**
 * DATA-04: resolve every reference recursively in declared order into the flat
 * sequence a run executes. Each expanded step keeps a key naming exactly where it
 * came from, so the same block used twice — at any depth — stays two things.
 */
export function expandCase(definition: CaseDefinition, resolve: BlockResolver): readonly ExpandedStep[] {
  const out: ExpandedStep[] = [];
  const counter = { total: 0 };

  for (const section of definition.sections) {
    const owners = new Map<string, string>();
    for (const instruction of resolveInstructions(section)) {
      for (const operationId of instruction.operationIds) owners.set(operationId, instruction.id);
    }
    out.push(
      ...expandSteps(section.steps, {
        definition,
        resolve,
        sectionId: section.id,
        owners,
        instructionId: null,
        chain: [],
        ancestors: [],
        trail: [],
        values: new Map(),
        insideBlock: false,
        blockUuid: null,
        blockRevisionId: null,
        blockRevisionIds: [],
        counter,
      }),
    );
  }

  return out;
}

function instructionUnder(step: Step, context: ExpansionContext): string | null {
  return context.insideBlock ? context.instructionId : (context.owners.get(step.id) ?? null);
}

function expandSteps(steps: readonly Step[], context: ExpansionContext): ExpandedStep[] {
  const out: ExpandedStep[] = [];

  for (const step of steps) {
    if (step.kind === "block") {
      // DATA-04: a disabled link takes its whole subtree with it.
      if (step.enabled === false) continue;
      out.push(...expandReference(step, { ...context, instructionId: instructionUnder(step, context) }));
      continue;
    }
    // A step the case itself disabled is dropped by the plan, not here; a step the
    // block disabled never reaches the case at all.
    if (context.insideBlock && step.enabled === false) continue;

    context.counter.total += 1;
    if (context.counter.total > MAX_EXPANDED_STEPS) {
      throw new ExpansionError(
        `${context.definition.id} expands to more than ${MAX_EXPANDED_STEPS} steps`,
        sourcePath(context, step.id),
      );
    }

    out.push({
      step: context.insideBlock ? applyValues(step, context.values) : step,
      sectionId: context.sectionId,
      instructionId: instructionUnder(step, context),
      occurrence: [
        context.definition.uuid,
        context.sectionId,
        ...context.chain,
        step.id,
      ].join("/"),
      occurrenceId: context.chain.at(-1) ?? null,
      blockUuid: context.blockUuid,
      blockRevisionId: context.blockRevisionId,
      blockRevisionIds: context.blockRevisionIds,
      readOnly: context.insideBlock,
    });
  }

  return out;
}

function expandReference(step: Step, context: ExpansionContext): ExpandedStep[] {
  const occurrenceId = step.occurrenceId ?? step.id;
  const label = step.blockRef?.id ?? step.blockRef?.uuid ?? "block";
  const path = sourcePath({ ...context, trail: [...context.trail, `${label}[${occurrenceId}]`] });

  const binding = step.blockRef;
  if (binding === undefined) throw new ExpansionError("a block step has no block to resolve", path);

  if (context.chain.length + 1 > MAX_BLOCK_DEPTH) {
    throw new ExpansionError(
      `references nest deeper than ${MAX_BLOCK_DEPTH} blocks`,
      path,
    );
  }

  const block = context.resolve(binding);
  if (block === null) {
    throw new ExpansionError(
      `block ${binding.id ?? binding.uuid} revision ${binding.revisionId} is not available`,
      path,
    );
  }

  if (context.ancestors.includes(block.uuid)) {
    throw new ExpansionError(`block ${block.id} refers back to itself`, path);
  }

  // An inner binding may be written in terms of the inputs of the block around it.
  const resolved: Step = {
    ...step,
    bindings: Object.fromEntries(
      Object.entries(step.bindings ?? {}).map(([name, value]) => [
        name,
        substitute(value, context.values) ?? value,
      ]),
    ),
  };

  const problems = validateBinding(block, resolved);
  if (problems.length > 0) {
    throw new ExpansionError(problems.map((problem) => problem.reason).join("; "), path);
  }

  return expandSteps(block.steps, {
    ...context,
    chain: [...context.chain, occurrenceId],
    ancestors: [...context.ancestors, block.uuid],
    trail: [...context.trail, `${block.id}[${occurrenceId}]`],
    values: boundValues(block, resolved),
    insideBlock: true,
    blockUuid: block.uuid,
    blockRevisionId: block.revisionId,
    blockRevisionIds: [...context.blockRevisionIds, block.revisionId],
  });
}

export interface BlockUse {
  readonly occurrenceId: string;
  readonly path: string;
  readonly direct: boolean;
  readonly pinnedRevisionId: string;
  readonly follows: boolean;
}

export function blockUses(
  definition: CaseDefinition,
  blockUuid: string,
  resolve: BlockResolver,
): readonly BlockUse[] {
  const uses: BlockUse[] = [];
  let visited = 0;

  const walk = (steps: readonly Step[], chain: readonly string[], open: readonly string[]): void => {
    for (const step of steps) {
      const binding = step.blockRef;
      if (step.kind !== "block" || step.enabled === false || binding === undefined) continue;
      visited += 1;
      if (visited > MAX_EXPANDED_STEPS) return;

      const occurrenceId = step.occurrenceId ?? step.id;
      const path = [...chain, occurrenceId];
      const block = resolve(binding);
      if (binding.uuid === blockUuid) {
        uses.push({
          occurrenceId,
          path: path.join(" → "),
          direct: chain.length === 0,
          pinnedRevisionId: block?.revisionId ?? binding.revisionId,
          follows: followsLatest(binding),
        });
      }
      if (block === null || open.includes(block.uuid) || path.length >= MAX_BLOCK_DEPTH) continue;
      walk(block.steps, path, [...open, block.uuid]);
    }
  };

  for (const section of definition.sections) walk(section.steps, [], []);
  return uses;
}

export function setBlockPolicy(
  definition: CaseDefinition,
  occurrenceId: string,
  block: BlockDefinition,
  follow: "latest" | "pinned",
): { readonly definition: CaseDefinition; readonly problems: readonly BindingProblem[] } {
  let found = false;
  const problems: BindingProblem[] = [];

  const sections = definition.sections.map((section) => ({
    ...section,
    steps: section.steps.map((step) => {
      if (step.kind !== "block" || (step.occurrenceId ?? step.id) !== occurrenceId) return step;
      if (step.blockRef?.uuid !== block.uuid) return step;
      found = true;
      problems.push(...validateBinding(block, step));
      return { ...step, blockRef: { ...step.blockRef, revisionId: block.revisionId, name: block.name, follow } };
    }),
  }));

  if (!found) {
    problems.push({ occurrenceId, input: "", reason: `no use of ${block.id} at ${occurrenceId}` });
  }
  return { definition: problems.length > 0 ? definition : { ...definition, sections }, problems };
}

/** PROJ-05: one expanded step and the nested number it reads under in the case. */
export interface OutlineEntry {
  readonly occurrence: string;
  /** The number the list shows, such as 2.1 or 2.1.1. */
  readonly number: string;
  /** How deep below the reference this step sits; a direct child is 1. */
  readonly depth: number;
}

/**
 * PROJ-05: number the expansion of one reference in place. Children of the step
 * numbered 2 read as 2.1 and 2.2, and a nested block carries on from its own
 * parent, so 2.2.1 belongs to the block 2.2 stands for.
 */
export function occurrenceOutline(
  occurrences: readonly string[],
  stepNumber: number | string,
): readonly OutlineEntry[] {
  const first = occurrences[0];
  if (first === undefined) return [];
  // The case, the section and the occurrence this expansion belongs to.
  const root = first.split("/").slice(0, 3).join("/");
  const numbers = new Map<string, string>([[root, `${stepNumber}`]]);
  const children = new Map<string, number>();

  const numberOf = (key: string): string => {
    const known = numbers.get(key);
    if (known !== undefined) return known;
    const parent = key.split("/").slice(0, -1).join("/");
    const parentNumber = numberOf(parent);
    const next = (children.get(parent) ?? 0) + 1;
    children.set(parent, next);
    const number = `${parentNumber}.${next}`;
    numbers.set(key, number);
    return number;
  };

  return occurrences.map((occurrence) => ({
    occurrence,
    number: numberOf(occurrence),
    depth: occurrence.split("/").length - 3,
  }));
}

/**
 * BLK-02: a detached copy becomes independent steps that remember where they came
 * from. A nested reference is expanded too, so the copy depends on nothing.
 */
export function detachOccurrence(
  definition: CaseDefinition,
  occurrenceId: string,
  resolve: BlockResolver,
): CaseDefinition {
  return {
    ...definition,
    sections: definition.sections.map((section) => {
      const detached: string[] = [];
      let replaced: string | null = null;

      const steps = section.steps.flatMap((step) => {
        if (step.kind !== "block" || (step.occurrenceId ?? step.id) !== occurrenceId) return [step];
        const expanded = expandSteps([step], {
          definition,
          resolve,
          sectionId: section.id,
          owners: new Map(),
          instructionId: null,
          chain: [],
          ancestors: [],
          trail: [],
          values: new Map(),
          insideBlock: false,
          blockUuid: null,
          blockRevisionId: null,
          blockRevisionIds: [],
          counter: { total: 0 },
        });
        replaced = step.id;

        return expanded.map((entry, index) => {
          const id = `${occurrenceId}-${index + 1}`;
          detached.push(id);
          return {
            ...entry.step,
            id,
            enabled: entry.step.enabled !== false,
            detachedFrom: {
              uuid: entry.blockUuid!,
              revisionId: entry.blockRevisionId!,
              ...(step.blockRef?.id === undefined ? {} : { id: step.blockRef.id }),
            },
          };
        });
      });

      if (replaced === null) return { ...section, steps };

      // PROJ-05: a whole block row becomes the copied steps, each numbered in its
      // own right. A reference inside a larger step leaves that step intact, so its
      // surrounding operations keep the instruction they were written under.
      const owner = resolveInstructions(section).find((instruction) =>
        instruction.operationIds.includes(replaced!),
      );
      const instructions =
        owner !== undefined && owner.operationIds.length === 1
          ? (section.instructions ?? []).filter((instruction) => instruction.id !== owner.id)
          : replaceOperations(section.instructions, [replaced], detached);

      return {
        ...section,
        steps,
        ...(instructions === undefined ? {} : { instructions }),
      };
    }),
  };
}

export interface RevisionChange {
  readonly kind: "renamed" | "step-added" | "step-removed" | "step-changed" | "input-added" | "input-removed";
  readonly detail: string;
}

/** BLK-04: what an upgrade would change, in words a reviewer can act on. */
export function blockRevisionDiff(
  from: BlockDefinition,
  to: BlockDefinition,
): readonly RevisionChange[] {
  const changes: RevisionChange[] =
    from.name === to.name ? [] : [{ kind: "renamed", detail: `${from.name} → ${to.name}` }];
  const before = new Map(from.steps.map((step) => [step.id, step]));
  const after = new Map(to.steps.map((step) => [step.id, step]));

  for (const step of to.steps) {
    const previous = before.get(step.id);
    if (previous === undefined) {
      changes.push({ kind: "step-added", detail: instructionFor(step) });
      continue;
    }
    if (JSON.stringify(previous) !== JSON.stringify(step)) {
      changes.push({
        kind: "step-changed",
        detail: `${instructionFor(previous)} → ${instructionFor(step)}`,
      });
    }
  }
  for (const step of from.steps) {
    if (!after.has(step.id)) changes.push({ kind: "step-removed", detail: instructionFor(step) });
  }

  const declared = new Set(from.inputs.map((input) => input.name));
  const wanted = new Set(to.inputs.map((input) => input.name));
  for (const input of to.inputs) {
    if (!declared.has(input.name)) {
      changes.push({
        kind: "input-added",
        detail: `${input.name}${input.required ? " (required)" : ""}`,
      });
    }
  }
  for (const input of from.inputs) {
    if (!wanted.has(input.name)) changes.push({ kind: "input-removed", detail: input.name });
  }

  return changes;
}

export interface UpgradeResult {
  readonly definition: CaseDefinition;
  readonly upgraded: readonly string[];
  readonly problems: readonly BindingProblem[];
}

/**
 * BLK-04: move only the chosen occurrences onto a newer revision. Every other
 * occurrence keeps the revision it pinned, here and in every other case.
 */
export function upgradeOccurrences(
  definition: CaseDefinition,
  target: BlockDefinition,
  occurrenceIds: readonly string[],
): UpgradeResult {
  const chosen = new Set(occurrenceIds);
  const upgraded: string[] = [];
  const problems: BindingProblem[] = [];

  const sections = definition.sections.map((section) => ({
    ...section,
    steps: section.steps.map((step) => {
      if (step.kind !== "block" || step.blockRef?.uuid !== target.uuid) return step;
      const occurrenceId = step.occurrenceId ?? step.id;
      if (!chosen.has(occurrenceId)) return step;

      // The binding has to make sense against the revision it is moving to.
      const moved: Step = {
        ...step,
        blockRef: { ...step.blockRef, revisionId: target.revisionId, name: target.name },
      };
      const found = validateBinding(target, moved);
      if (found.length > 0) {
        problems.push(...found);
        return step;
      }
      upgraded.push(occurrenceId);
      return moved;
    }),
  }));

  return {
    definition: problems.length > 0 ? definition : { ...definition, sections },
    upgraded,
    problems,
  };
}

/**
 * PKG-02: every distinct revision a case depends on, deduplicated by revision UUID
 * and in the order it is first reached. With a resolver the walk is transitive, so a
 * nested reference travels with the case that needs it.
 */
export function pinnedBlocks(
  definition: CaseDefinition,
  resolve?: BlockResolver,
): readonly BlockBinding[] {
  const seen = new Set<string>();
  const pins: BlockBinding[] = [];

  const walk = (steps: readonly Step[], depth: number): void => {
    if (depth > MAX_BLOCK_DEPTH) return;
    for (const step of steps) {
      if (step.kind !== "block" || step.blockRef === undefined) continue;
      if (seen.has(step.blockRef.revisionId)) continue;
      seen.add(step.blockRef.revisionId);
      pins.push(step.blockRef);
      const block = resolve?.(step.blockRef) ?? null;
      if (block !== null) walk(block.steps, depth + 1);
    }
  };

  for (const section of definition.sections) walk(section.steps, 1);
  return pins;
}

/**
 * IMP-05: a package whose block had to be copied on import points its references at
 * the copy, so the case keeps running exactly the steps it travelled with.
 */
export function remapPins(
  definition: CaseDefinition,
  from: { uuid: string; revisionId: string },
  to: BlockBinding,
): CaseDefinition {
  return {
    ...definition,
    sections: definition.sections.map((section) => ({
      ...section,
      steps: section.steps.map((step) =>
        step.kind === "block" &&
        step.blockRef?.uuid === from.uuid &&
        (followsLatest(step.blockRef) || step.blockRef.revisionId === from.revisionId)
          ? { ...step, blockRef: { ...to, ...(step.blockRef.follow === undefined ? {} : { follow: step.blockRef.follow }) } }
          : step,
      ),
    })),
  };
}

export interface SwapResult {
  readonly definition: CaseDefinition;
  readonly problems: readonly BindingProblem[];
  /** BLK-03: required inputs of the new block that nothing carried over. */
  readonly unmapped: readonly string[];
}

/**
 * BLK-03: put a different block in this occurrence's place. Inputs that share a name
 * carry over, `mapping` redirects the rest, and anything still missing is reported
 * rather than guessed. The occurrence ID survives the swap.
 */
export function swapOccurrence(
  definition: CaseDefinition,
  occurrenceId: string,
  target: BlockDefinition,
  mapping: Readonly<Record<string, string>> = {},
): SwapResult {
  const invalid = validateBlock(target);
  if (invalid.length > 0) {
    return {
      definition,
      unmapped: [],
      problems: invalid.map((error) => ({
        occurrenceId,
        input: error.field,
        reason: error.reason,
      })),
    };
  }

  let swapped: Step | null = null;
  const problems: BindingProblem[] = [];

  const sections = definition.sections.map((section) => ({
    ...section,
    steps: section.steps.map((step) => {
      if (step.kind !== "block" || (step.occurrenceId ?? step.id) !== occurrenceId) return step;

      const existing = step.bindings ?? {};
      const bindings: Record<string, string> = {};
      for (const input of target.inputs) {
        const source = mapping[input.name] ?? input.name;
        const carried = existing[source] ?? mapping[input.name];
        if (carried !== undefined && carried !== "") bindings[input.name] = carried;
      }

      const candidate: Step = {
        ...step,
        blockRef: {
          uuid: target.uuid,
          revisionId: target.revisionId,
          id: target.id,
          name: target.name,
          follow: "latest",
        },
        bindings,
      };
      problems.push(...validateBinding(target, candidate));
      swapped = candidate;
      return candidate;
    }),
  }));

  if (swapped === null) {
    return {
      definition,
      unmapped: [],
      problems: [{ occurrenceId, input: "", reason: `no occurrence ${occurrenceId} in this case` }],
    };
  }

  const unmapped = problems
    .filter((problem) => problem.reason.endsWith("is required"))
    .map((problem) => problem.input);

  return {
    definition: problems.length > 0 ? definition : { ...definition, sections },
    problems,
    unmapped,
  };
}

/**
 * BLK-01: what to offer for each input before the analyst chooses. A credential input
 * named after one of the session aliases offers that alias; everything else offers
 * the block's own default.
 */
export function unlockedInputs<Input extends Pick<BlockInput, "name"> & { readonly type: string }>(
  inputs: readonly Input[],
): readonly Input[] {
  return inputs.filter(({ name, type }) => type !== "credential" || lockedReference(name) === null);
}

function lockedReference(inputName: string): string | null {
  const id = lockedCredentialId(inputName) ?? inputName.replace(/[-_]/g, ".");
  return isCredentialId(id) ? id : null;
}

export function suggestedBindings(
  inputs: readonly BlockInput[],
): Record<string, string> {
  const suggestion: Record<string, string> = {};
  for (const input of inputs) {
    if (input.type === "credential") {
      const locked = lockedReference(input.name);
      if (locked !== null) {
        suggestion[input.name] = credentialValue(locked);
        continue;
      }
    }
    suggestion[input.name] = input.default ?? "";
  }
  return suggestion;
}

export interface ExtractionResult {
  readonly block: BlockDefinition;
  readonly definition: CaseDefinition;
  readonly occurrenceId: string;
}

/**
 * BLK-01: turn the selected steps into one named block and leave a reference in
 * their place. A saved value stays locked to the block by its reference alone, so
 * the block never carries the secret and every use shares one value.
 */
export interface StagedBlock {
  readonly block: BlockDefinition;
  readonly reference: Step;
  readonly occurrenceId: string;
}

/**
 * PROJ-05 / REC-03: turn a run of operations into a reusable definition and the
 * single reference that stands in its place. Nothing is published here: the
 * definition is staged until the case it belongs to is saved.
 */
export function stageBlock(
  steps: readonly Step[],
  selection: readonly string[],
  identity: { uuid: string; id: string; name: string; revisionId: string },
  options: { wording?: string } = {},
): StagedBlock {
  const chosen = new Set(selection);
  const body = steps.filter((step) => chosen.has(step.id));
  if (body.length === 0) throw new Error("a block needs at least one operation");

  const occurrenceId = `${identity.id}-1`;
  return {
    occurrenceId,
    reference: {
      id: occurrenceId,
      kind: "block",
      enabled: true,
      occurrenceId,
      blockRef: {
        uuid: identity.uuid,
        revisionId: identity.revisionId,
        id: identity.id,
        name: identity.name,
        // PROJ-05: a new reference follows the block's latest published revision.
        follow: "latest",
      },
      bindings: {},
    },
    block: {
      schemaVersion: SCHEMA_VERSION,
      kind: "block",
      uuid: identity.uuid,
      id: identity.id,
      name: identity.name,
      revisionId: identity.revisionId,
      // PROJ-05: the wording confirmed for this step travels with the block, so a
      // case that uses it later is offered the same sentence.
      ...(options.wording === undefined || options.wording.trim() === ""
        ? {}
        : { description: options.wording.trim() }),
      inputs: [],
      steps: body,
    },
  };
}

export function extractBlock(
  definition: CaseDefinition,
  selection: readonly string[],
  identity: { uuid: string; id: string; name: string; revisionId: string },
): ExtractionResult {
  const chosen = new Set(selection);
  const section = definition.sections.find((entry) =>
    entry.steps.some((step) => chosen.has(step.id)),
  );
  if (section === undefined) throw new Error("none of the selected steps are in this case");

  const steps = section.steps.filter((step) => chosen.has(step.id));
  const chosenIds = section.steps.filter((step) => chosen.has(step.id)).map((step) => step.id);
  const blockInstructions =
    section.instructions === undefined
      ? undefined
      : resolveInstructions(section)
          .map((instruction) => ({
            ...instruction,
            operationIds: instruction.operationIds.filter((id) => chosen.has(id)),
          }))
          .filter((instruction) => instruction.operationIds.length > 0);

  const occurrenceId = `${identity.id}-1`;
  const reference: Step = {
    id: occurrenceId,
    kind: "block",
    enabled: true,
    occurrenceId,
    blockRef: {
      uuid: identity.uuid,
      revisionId: identity.revisionId,
      id: identity.id,
      name: identity.name,
      follow: "latest",
    },
    bindings: {},
  };

  const first = section.steps.findIndex((step) => chosen.has(step.id));

  return {
    occurrenceId,
    block: {
      schemaVersion: SCHEMA_VERSION,
      kind: "block",
      uuid: identity.uuid,
      id: identity.id,
      name: identity.name,
      revisionId: identity.revisionId,
      inputs: [],
      steps,
      ...(blockInstructions === undefined ? {} : { instructions: blockInstructions }),
    },
    definition: {
      ...definition,
      sections: definition.sections.map((entry) => {
        if (entry.id !== section.id) return entry;
        const instructions = replaceOperations(entry.instructions, chosenIds, [occurrenceId]);
        return {
          ...entry,
          steps: [
            ...entry.steps.slice(0, first).filter((step) => !chosen.has(step.id)),
            reference,
            ...entry.steps.slice(first).filter((step) => !chosen.has(step.id)),
          ],
          ...(instructions === undefined ? {} : { instructions }),
        };
      }),
    },
  };
}

/**
 * PROJ-05: the wording saved with the block, offered when a case uses it. A block
 * built from one confirmed step carries that step's instruction; one recorded on
 * its own carries whatever its single instruction says.
 */
export function blockWording(block: BlockDefinition): string | undefined {
  const described = (block.description ?? "").trim();
  if (described !== "") return described;
  const instructions = block.instructions ?? [];
  const only = instructions.length === 1 ? (instructions[0]?.text ?? "").trim() : "";
  return only === "" ? undefined : only;
}

/** BLK-01: what an analyst reads before binding — the steps with the values filled in. */
export function previewBlock(
  block: BlockDefinition,
  bindings: Readonly<Record<string, string>>,
): readonly Step[] {
  const values = boundValues(block, { id: "preview", kind: "block", enabled: true, bindings });
  return block.steps.map((step) => applyValues(step, values));
}

export function bindBlockSteps(block: BlockDefinition, reference: Step): readonly Step[] {
  const values = boundValues(block, reference);
  return block.steps.map((step) => applyValues(step, values));
}
