import type { Step } from "./case-draft.js";
import type { ValidationError } from "./definition.js";
import { uniqueId } from "./ids.js";

export interface Instruction {
  readonly id: string;
  readonly text?: string;
  readonly textBasis?: string;
  readonly expectedResult?: string;
  readonly enabled?: boolean;
  readonly operationIds: readonly string[];
}

export interface InstructionGrouping {
  readonly steps: readonly Step[];
  readonly instructions?: readonly Instruction[];
}

export function groupOwnership(grouping: InstructionGrouping): {
  owners: Map<string, string>;
  metadata: Map<string, Instruction>;
} {
  const owners = new Map<string, string>();
  const metadata = new Map<string, Instruction>();
  for (const instruction of grouping.instructions ?? []) {
    metadata.set(instruction.id, instruction);
    for (const operationId of instruction.operationIds) {
      if (!owners.has(operationId)) owners.set(operationId, instruction.id);
    }
  }
  return { owners, metadata };
}

function instructionIdFor(operationId: string, taken: ReadonlySet<string>): string {
  return uniqueId(`step-${operationId}`, taken, "step");
}

export function groupOperations(
  steps: readonly Step[],
  owners: ReadonlyMap<string, string>,
  metadata: ReadonlyMap<string, Instruction>,
): readonly Instruction[] {
  const taken = new Set(steps.map((step) => step.id));
  const grouped: Instruction[] = [];
  let ownerId: string | null = null;
  let operationIds: string[] = [];

  const flush = (): void => {
    if (operationIds.length === 0) return;
    const source = ownerId === null ? undefined : metadata.get(ownerId);
    const id =
      ownerId !== null && !taken.has(ownerId) ? ownerId : instructionIdFor(operationIds[0]!, taken);
    taken.add(id);
    grouped.push({ ...source, id, operationIds });
    operationIds = [];
  };

  for (const step of steps) {
    const owner = owners.get(step.id) ?? null;
    if (owner === null || owner !== ownerId) {
      flush();
      ownerId = owner;
    }
    operationIds.push(step.id);
  }
  flush();
  return grouped;
}

export function resolveInstructions(grouping: InstructionGrouping): readonly Instruction[] {
  const { owners, metadata } = groupOwnership(grouping);
  return groupOperations(grouping.steps, owners, metadata);
}

export function validateInstructionBoundaries(
  entity: string,
  scope: string,
  path: string,
  grouping: InstructionGrouping,
  instructionIds: Set<string>,
): readonly ValidationError[] {
  if (grouping.instructions === undefined) return [];

  const within = (field: string): string => (path === "" ? field : `${path}.${field}`);
  const errors: ValidationError[] = [];
  const order = grouping.steps.map((step) => step.id);
  const positions = new Map(order.map((id, index) => [id, index]));
  const claimed = new Set<string>();

  for (const [index, instruction] of grouping.instructions.entries()) {
    const at = within(`instructions[${index}]`);

    if (instructionIds.has(instruction.id)) {
      errors.push({ entity, path: at, field: "id", reason: `duplicate instruction id ${instruction.id}` });
    }
    if (positions.has(instruction.id)) {
      errors.push({
        entity,
        path: at,
        field: "id",
        reason: `instruction id ${instruction.id} is already an operation id`,
      });
    }
    instructionIds.add(instruction.id);

    if (instruction.operationIds.length === 0) {
      errors.push({ entity, path: at, field: "operationIds", reason: "an instruction needs an operation" });
    }

    const covered: number[] = [];
    for (const operationId of instruction.operationIds) {
      const position = positions.get(operationId);
      if (position === undefined) {
        errors.push({
          entity,
          path: at,
          field: "operationIds",
          reason: `no operation ${operationId} in ${scope}`,
        });
        continue;
      }
      if (claimed.has(operationId)) {
        errors.push({
          entity,
          path: at,
          field: "operationIds",
          reason: `operation ${operationId} belongs to more than one instruction`,
        });
      }
      claimed.add(operationId);
      covered.push(position);
    }

    const contiguous = covered.every(
      (position, offset) => position === covered[0]! + offset,
    );
    if (covered.length === instruction.operationIds.length && !contiguous) {
      errors.push({
        entity,
        path: at,
        field: "operationIds",
        reason: `the operations of ${instruction.id} do not run one after another`,
      });
    }
  }

  const declared = grouping.instructions.flatMap((instruction) => instruction.operationIds);
  const running = order.filter((id) => claimed.has(id));
  if (errors.length === 0 && declared.join("\u0000") !== running.join("\u0000")) {
    errors.push({
      entity,
      path: within("instructions"),
      field: "operationIds",
      reason: "instructions must list their operations in the order they run",
    });
  }

  return errors;
}

export function replaceOperations(
  instructions: readonly Instruction[] | undefined,
  removed: readonly string[],
  inserted: readonly string[],
): readonly Instruction[] | undefined {
  if (instructions === undefined) return undefined;
  const dropping = new Set(removed);
  let placed = false;

  return instructions
    .map((instruction) => {
      if (!instruction.operationIds.some((id) => dropping.has(id))) return instruction;
      const operationIds = instruction.operationIds.flatMap((id) => {
        if (!dropping.has(id)) return [id];
        if (placed) return [];
        placed = true;
        return inserted;
      });
      return { ...instruction, operationIds };
    })
    .filter((instruction) => instruction.operationIds.length > 0);
}
