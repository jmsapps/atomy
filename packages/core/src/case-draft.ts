import { optionLabels, validateAssertion, type AssertProperty } from "./assertions.js";
import type { BlockDefinition } from "./blocks.js";
import type { ScreenshotCheckpoint } from "./screenshots.js";
import { newUuid, uniqueId } from "./ids.js";
import { credentialReferenceId } from "./credentials.js";
import { SCHEMA_VERSION } from "./definition.js";
import {
  groupOperations,
  groupOwnership,
  resolveInstructions,
  type Instruction,
  type InstructionGrouping,
} from "./instructions.js";
import type { BlockBinding } from "./blocks.js";
import type { DatasetBinding } from "./datasets.js";

export type StepKind = "action" | "assert" | "screenshot" | "block" | "manual";
export type ActionName =
  | "goto"
  | "fill"
  | "click"
  | "select"
  | "check"
  | "uncheck"
  | "press"
  | "scrollUntil";
export type AssertOperator =
  | "visible"
  | "hidden"
  | "attached"
  | "detached"
  | "equals"
  | "contains"
  | "matches"
  | "empty"
  | "nonempty"
  | "enabled"
  | "disabled"
  | "checked"
  | "unchecked"
  | "greaterThan"
  | "lessThan"
  | "inViewport"
  | "above"
  | "below"
  | "containsExactly";

export interface StepTarget {
  readonly role?: string;
  readonly name?: string;
  readonly label?: string;
}

export interface Step {
  readonly id: string;
  readonly kind: StepKind;
  readonly enabled: boolean;
  /** EDIT-03: an optional override of the generated instruction. */
  readonly description?: string;
  readonly action?: ActionName;
  readonly target?: StepTarget;
  readonly value?: string;
  readonly property?: AssertProperty;
  readonly operator?: AssertOperator;
  readonly expected?: string;
  readonly caption?: string;
  /** CHECK-01: compare the dropdown's options in the order they are offered. */
  readonly requireOrder?: boolean;
  /** ASSERT-01 text options; both default to the spec's defaults. */
  readonly caseSensitive?: boolean;
  readonly normalizeWhitespace?: boolean;
  readonly timeoutMs?: number;
  /**
   * FORM-04: a value captured by direct typing is held unconfirmed until the analyst
   * reviews it. A step carrying this marker cannot be saved or run.
   */
  readonly unresolved?: boolean;
  /** REC-02: the proposed locator matched more than one element when recorded. */
  readonly ambiguous?: boolean;
  /**
   * NAV-01: an opening navigation suggested by where recording began. It stands
   * until the case's real start is known — a self-starting block inserted first
   * supplies its own, and this one gives way.
   */
  readonly provisional?: boolean;
  /** A containing region that disambiguates the target. */
  readonly scope?: StepTarget;
  /** SHOT-02: the saved framing settings for a screenshot step. */
  readonly checkpoint?: ScreenshotCheckpoint;
  /** ASSERT-03: a checkpoint linked to the check it follows. */
  readonly after?: string;
  /**
   * MVP-32: stop in front of this operation during interactive diagnostic replay.
   * It is a breakpoint, not content: it adds no step, no instruction text and no
   * workbook row, and an ordinary run or a suite never stops for it.
   */
  readonly pauseBefore?: boolean;
  /**
   * EDIT-03: the generated wording at the moment the override was written. When the
   * step's properties move on, the override is flagged stale for review.
   */
  readonly descriptionBasis?: string;
  /** BLK-02: the exact block revision this step expands, pinned at insertion. */
  readonly blockRef?: BlockBinding;
  /** BLK-03: unique per insertion, so the same block twice stays two things. */
  readonly occurrenceId?: string;
  /** BLK-01: the value supplied for each of the block's inputs. */
  readonly bindings?: Readonly<Record<string, string>>;
  /** BLK-02: provenance a detached copy keeps. */
  readonly detachedFrom?: BlockBinding;
}

export interface Section {
  readonly id: string;
  readonly name: string;
  readonly steps: readonly Step[];
  readonly instructions?: readonly Instruction[];
  /** EDIT-01: collapsed is an editor view state; enabled travels with the case. */
  readonly collapsed?: boolean;
  readonly enabled?: boolean;
}

function regroup(
  section: Section,
  steps: readonly Step[],
  overrides: ReadonlyMap<string, string> = new Map(),
): Section {
  if (section.instructions === undefined) return { ...section, steps };
  const { owners, metadata } = groupOwnership(section);
  for (const [operationId, instructionId] of overrides) owners.set(operationId, instructionId);
  return { ...section, steps, instructions: groupOperations(steps, owners, metadata) };
}

function ownerAt(section: Section, steps: readonly Step[], index: number): string | undefined {
  const { owners } = groupOwnership(section);
  const before = steps[index - 1];
  const after = steps[index + 1];
  return owners.get(before?.id ?? "") ?? owners.get(after?.id ?? "");
}

export interface CaseDraft {
  readonly uuid: string;
  readonly title: string;
  /** LIB-04: business metadata from the workbook, carried through every edit. */
  readonly reqId: string;
  readonly description: string;
  readonly preconditions: readonly string[];
  /** BLK-04: the table revision and rows this case runs against. */
  readonly dataset?: DatasetBinding;
  readonly sections: readonly Section[];
  readonly newBlocks?: readonly BlockDefinition[];
  readonly selectedStepId: string | null;
  readonly dirty: boolean;
}

export function createDraft(title = "Untitled case"): CaseDraft {
  const section: Section = { id: "steps", name: "Steps", steps: [], instructions: [] };
  return {
    uuid: newUuid(),
    title,
    reqId: "",
    description: "",
    preconditions: [],
    sections: [section],
    selectedStepId: null,
    dirty: false,
  };
}

/**
 * NAV-01: a self-starting block supplies the case's opening navigation, so the
 * suggestion made when recording began gives way to it. Only a provisional step
 * is ever dropped, and only while it is still the case's first operation.
 */
/** NAV-01: a sequence that opens its own absolute page starts itself. */
export function selfStarting(steps: readonly Step[]): boolean {
  const first = steps.find((step) => step.enabled !== false);
  if (first === undefined || first.kind !== "action" || first.action !== "goto") return false;
  return /^https?:\/\//i.test((first.value ?? "").trim());
}

export function dropProvisionalStart(draft: CaseDraft): CaseDraft {
  const first = draft.sections.flatMap((section) => section.steps)[0];
  if (first === undefined || first.provisional !== true) return draft;
  return {
    ...draft,
    sections: draft.sections.map((section) => ({
      ...section,
      steps: section.steps.filter((step) => step.id !== first.id),
      ...(section.instructions === undefined
        ? {}
        : {
            instructions: section.instructions.map((instruction) => ({
              ...instruction,
              operationIds: instruction.operationIds.filter((id) => id !== first.id),
            })).filter((instruction) => instruction.operationIds.length > 0),
          }),
    })),
  };
}

export function allSteps(draft: CaseDraft): readonly Step[] {
  return draft.sections.flatMap((section) => section.steps);
}

export function findStep(draft: CaseDraft, stepId: string): Step | undefined {
  return allSteps(draft).find((step) => step.id === stepId);
}

function takenIds(draft: CaseDraft): ReadonlySet<string> {
  return new Set(allSteps(draft).map((step) => step.id));
}

function mapSection(
  draft: CaseDraft,
  sectionId: string,
  change: (steps: readonly Step[]) => readonly Step[],
  overrides?: (steps: readonly Step[], section: Section) => ReadonlyMap<string, string>,
): CaseDraft {
  return {
    ...draft,
    dirty: true,
    sections: draft.sections.map((section) => {
      if (section.id !== sectionId) return section;
      const steps = change(section.steps);
      return regroup(section, steps, overrides?.(steps, section));
    }),
  };
}

export interface NewStep {
  readonly kind: StepKind;
  readonly checkpoint?: ScreenshotCheckpoint;
  readonly unresolved?: boolean;
  readonly ambiguous?: boolean;
  readonly scope?: StepTarget;
  readonly action?: ActionName;
  readonly target?: StepTarget;
  readonly value?: string;
  readonly property?: AssertProperty;
  readonly operator?: AssertOperator;
  readonly expected?: string;
  readonly caption?: string;
  readonly description?: string;
  readonly blockRef?: BlockBinding;
  readonly bindings?: Readonly<Record<string, string>>;
  readonly occurrenceId?: string;
}

function baseIdFor(step: NewStep): string {
  if (step.kind === "assert") return `check-${step.target?.name ?? step.property ?? "step"}`;
  if (step.kind === "screenshot") return `shot-${step.caption ?? "view"}`;
  if (step.kind === "manual") return "manual-step";
  if (step.kind === "block") return `block-${step.blockRef?.id ?? "shared"}`;
  return `${step.action ?? "action"}-${step.target?.name ?? step.target?.label ?? "step"}`;
}

/** Inserts at an explicit insertion point (EDIT-02). Identity is stable from creation. */
export function insertStep(
  draft: CaseDraft,
  sectionId: string,
  step: NewStep,
  index?: number,
  instructionId?: string,
): { draft: CaseDraft; stepId: string } {
  const id = uniqueId(baseIdFor(step), takenIds(draft), "step");
  const created: Step = { id, enabled: true, ...step };
  const next = mapSection(
    draft,
    sectionId,
    (steps) => {
      const at = index === undefined ? steps.length : Math.max(0, Math.min(index, steps.length));
      return [...steps.slice(0, at), created, ...steps.slice(at)];
    },
    instructionId === undefined ? undefined : () => new Map([[id, instructionId]]),
  );
  return { draft: { ...next, selectedStepId: id }, stepId: id };
}

/** EDIT-01: edits retain identity. */
export function updateStep(
  draft: CaseDraft,
  stepId: string,
  changes: Partial<Omit<Step, "id">>,
): CaseDraft {
  const next: CaseDraft = {
    ...draft,
    dirty: true,
    sections: draft.sections.map((section) => ({
      ...section,
      steps: section.steps.map((step) => (step.id === stepId ? { ...step, ...changes, id: step.id } : step)),
    })),
  };

  // CRED-02 / REC-02: a value that is bound or discarded must not survive in the
  // wording the instruction recorded as its baseline. A value changed to another
  // literal still flags the instruction as stale, which is a different thing.
  const removed = changes.value === "";
  const bound = typeof changes.value === "string" && credentialReferenceId(changes.value) !== null;
  return removed || bound ? refreshInstructionBasis(next, stepId) : next;
}

function refreshInstructionBasis(draft: CaseDraft, stepId: string): CaseDraft {
  return {
    ...draft,
    sections: draft.sections.map((section) => {
      if (section.instructions === undefined) return section;
      const byId = new Map(section.steps.map((step) => [step.id, step]));
      return {
        ...section,
        instructions: section.instructions.map((instruction) =>
          !instruction.operationIds.includes(stepId) || instruction.textBasis === undefined
            ? instruction
            : {
                ...instruction,
                textBasis: instructionBasis(
                  instruction.operationIds.flatMap((id) => {
                    const step = byId.get(id);
                    return step === undefined ? [] : [step];
                  }),
                ),
              },
        ),
      };
    }),
  };
}

/** EDIT-01: moves retain identity. An operation adopts the instruction it moves into. */
export function moveStep(draft: CaseDraft, stepId: string, offset: number): CaseDraft {
  return {
    ...draft,
    dirty: true,
    sections: draft.sections.map((section) => {
      const from = section.steps.findIndex((step) => step.id === stepId);
      if (from === -1) return section;
      const to = Math.max(0, Math.min(from + offset, section.steps.length - 1));
      if (to === from) return section;
      const steps = [...section.steps];
      const [moved] = steps.splice(from, 1);
      if (moved === undefined) return section;
      steps.splice(to, 0, moved);
      const adopted = ownerAt(section, steps, to);
      return regroup(section, steps, adopted === undefined ? undefined : new Map([[stepId, adopted]]));
    }),
  };
}

/** EDIT-01: duplicates receive new IDs and stay inside the instruction they came from. */
export function duplicateStep(draft: CaseDraft, stepId: string): { draft: CaseDraft; stepId: string | null } {
  const source = findStep(draft, stepId);
  if (source === undefined) return { draft, stepId: null };
  const id = uniqueId(source.id, takenIds(draft), "step");
  const copy: Step = { ...source, id };
  return {
    draft: {
      ...draft,
      dirty: true,
      selectedStepId: id,
      sections: draft.sections.map((section) => {
        const at = section.steps.findIndex((step) => step.id === stepId);
        if (at === -1) return section;
        const steps = [...section.steps.slice(0, at + 1), copy, ...section.steps.slice(at + 1)];
        const owner = groupOwnership(section).owners.get(stepId);
        return regroup(section, steps, owner === undefined ? undefined : new Map([[id, owner]]));
      }),
    },
    stepId: id,
  };
}

export function removeStep(draft: CaseDraft, stepId: string): CaseDraft {
  const remaining = allSteps(draft).filter((step) => step.id !== stepId);
  return {
    ...draft,
    dirty: true,
    selectedStepId: draft.selectedStepId === stepId ? (remaining[0]?.id ?? null) : draft.selectedStepId,
    sections: draft.sections.map((section) =>
      regroup(section, section.steps.filter((step) => step.id !== stepId)),
    ),
  };
}

export function selectStep(draft: CaseDraft, stepId: string | null): CaseDraft {
  return { ...draft, selectedStepId: stepId };
}

export interface InstructionDetails {
  readonly text?: string;
  readonly expectedResult?: string;
}

export function groupIntoInstruction(
  draft: CaseDraft,
  sectionId: string,
  operationIds: readonly string[],
  details: InstructionDetails = {},
): { draft: CaseDraft; instructionId: string | null } {
  const section = draft.sections.find((entry) => entry.id === sectionId);
  if (section === undefined || operationIds.length === 0) return { draft, instructionId: null };

  const positions = operationIds.map((id) => section.steps.findIndex((step) => step.id === id));
  if (positions.some((position) => position === -1)) return { draft, instructionId: null };

  const ordered = [...positions].sort((left, right) => left - right);
  const contiguous = ordered.every((position, offset) => position === ordered[0]! + offset);
  if (!contiguous) return { draft, instructionId: null };

  const existing = resolveInstructions(section);
  const taken = new Set([
    ...section.steps.map((step) => step.id),
    ...existing.map((instruction) => instruction.id),
  ]);
  const members = ordered.map((position) => section.steps[position]!);
  const id = uniqueId(`step-${members[0]!.id}`, taken, "step");
  const instruction: Instruction = {
    id,
    operationIds: members.map((step) => step.id),
    ...(details.text === undefined
      ? {}
      : { text: details.text, textBasis: instructionBasis(members) }),
    ...(details.expectedResult === undefined ? {} : { expectedResult: details.expectedResult }),
  };

  const base: Section = { ...section, instructions: [...existing, instruction] };
  const overrides = new Map(instruction.operationIds.map((operationId) => [operationId, id]));

  return {
    draft: {
      ...draft,
      dirty: true,
      sections: draft.sections.map((entry) =>
        entry.id === sectionId ? regroup(base, base.steps, overrides) : entry,
      ),
    },
    instructionId: id,
  };
}

export function moveInstruction(draft: CaseDraft, instructionId: string, offset: number): CaseDraft {
  // PROJ-02: a move that cannot happen leaves the case exactly as it was, so it
  // never reads as an unsaved change.
  let reordered = false;
  const sections = draft.sections.map((section) => {
    const instructions = resolveInstructions(section);
    const from = instructions.findIndex((instruction) => instruction.id === instructionId);
    if (from === -1) return section;

    const to = Math.max(0, Math.min(from + offset, instructions.length - 1));
    if (to === from) return section;
    reordered = true;

    const order = [...instructions];
    const [moved] = order.splice(from, 1);
    if (moved === undefined) return section;
    order.splice(to, 0, moved);

    const byId = new Map(section.steps.map((step) => [step.id, step]));
    const steps = order.flatMap((instruction) =>
      instruction.operationIds.flatMap((id) => {
        const step = byId.get(id);
        return step === undefined ? [] : [step];
      }),
    );
    return { ...section, steps, instructions: order };
  });
  return reordered ? { ...draft, dirty: true, sections } : draft;
}

export function duplicateInstruction(
  draft: CaseDraft,
  instructionId: string,
): { draft: CaseDraft; instructionId: string | null } {
  const section = draft.sections.find((entry) =>
    resolveInstructions(entry).some((instruction) => instruction.id === instructionId),
  );
  if (section === undefined) return { draft, instructionId: null };

  const source = resolveInstructions(section).find((entry) => entry.id === instructionId)!;
  const byId = new Map(section.steps.map((step) => [step.id, step]));
  const operations = source.operationIds.flatMap((id) => {
    const step = byId.get(id);
    return step === undefined ? [] : [step];
  });
  if (operations.length === 0) return { draft, instructionId: null };

  const taken = new Set(allSteps(draft).map((step) => step.id));
  const renamed = new Map<string, string>();
  for (const operation of operations) {
    const id = uniqueId(operation.id, taken, "step");
    taken.add(id);
    renamed.set(operation.id, id);
  }

  const copies: Step[] = operations.map((operation) => {
    const id = renamed.get(operation.id)!;
    return {
      ...operation,
      id,
      ...(operation.after === undefined ? {} : { after: renamed.get(operation.after) ?? operation.after }),
      ...(operation.occurrenceId === undefined ? {} : { occurrenceId: id }),
    };
  });

  const instructions = resolveInstructions(section);
  const copyId = uniqueId(
    `step-${copies[0]!.id}`,
    new Set([...taken, ...instructions.map((entry) => entry.id)]),
    "step",
  );
  const copied: Instruction = { ...source, id: copyId, operationIds: copies.map((step) => step.id) };

  const last = section.steps.findIndex((step) => step.id === source.operationIds.at(-1));
  const steps = [...section.steps.slice(0, last + 1), ...copies, ...section.steps.slice(last + 1)];
  const at = instructions.findIndex((entry) => entry.id === instructionId);

  return {
    draft: {
      ...draft,
      dirty: true,
      selectedStepId: copies[0]!.id,
      sections: draft.sections.map((entry) =>
        entry.id === section.id
          ? {
              ...entry,
              steps,
              instructions: [...instructions.slice(0, at + 1), copied, ...instructions.slice(at + 1)],
            }
          : entry,
      ),
    },
    instructionId: copyId,
  };
}

export interface InstructionChange {
  readonly text?: string;
  readonly expectedResult?: string;
  readonly enabled?: boolean;
}

export function updateInstruction(
  draft: CaseDraft,
  instructionId: string,
  change: InstructionChange,
): CaseDraft {
  return {
    ...draft,
    dirty: true,
    sections: draft.sections.map((section) => {
      const instructions = resolveInstructions(section);
      if (!instructions.some((instruction) => instruction.id === instructionId)) return section;
      const byId = new Map(section.steps.map((step) => [step.id, step]));
      return {
        ...section,
        instructions: instructions.map((instruction) => {
          if (instruction.id !== instructionId) return instruction;
          const operations = instruction.operationIds.flatMap((id) => {
            const step = byId.get(id);
            return step === undefined ? [] : [step];
          });
          return {
            ...instruction,
            ...change,
            ...(change.text === undefined
              ? {}
              : { textBasis: instructionBasis(operations) }),
          };
        }),
      };
    }),
  };
}

// ------------------------------------------------------------------- sections

export interface SectionChange {
  readonly name?: string;
  readonly collapsed?: boolean;
  readonly enabled?: boolean;
}

export function addSection(draft: CaseDraft, name: string): { draft: CaseDraft; sectionId: string } {
  const taken = new Set(draft.sections.map((section) => section.id));
  const id = uniqueId(name, taken, "section");
  return {
    draft: {
      ...draft,
      dirty: true,
      sections: [...draft.sections, { id, name, steps: [] }],
    },
    sectionId: id,
  };
}

/** EDIT-01: rename, collapse or disable a section without touching its steps. */
export function updateSection(draft: CaseDraft, sectionId: string, change: SectionChange): CaseDraft {
  return {
    ...draft,
    dirty: true,
    sections: draft.sections.map((section) =>
      section.id === sectionId ? { ...section, ...change } : section,
    ),
  };
}

export function moveSection(draft: CaseDraft, sectionId: string, offset: number): CaseDraft {
  const from = draft.sections.findIndex((section) => section.id === sectionId);
  if (from === -1) return draft;
  const to = Math.max(0, Math.min(from + offset, draft.sections.length - 1));
  if (to === from) return draft;
  const sections = [...draft.sections];
  const [moved] = sections.splice(from, 1);
  if (moved === undefined) return draft;
  sections.splice(to, 0, moved);
  return { ...draft, dirty: true, sections };
}

export function removeSection(draft: CaseDraft, sectionId: string): CaseDraft {
  const remaining = draft.sections.filter((section) => section.id !== sectionId);
  if (remaining.length === draft.sections.length) return draft;
  const stillThere = new Set(remaining.flatMap((section) => section.steps).map((step) => step.id));
  return {
    ...draft,
    dirty: true,
    sections: remaining,
    selectedStepId:
      draft.selectedStepId !== null && stillThere.has(draft.selectedStepId)
        ? draft.selectedStepId
        : null,
  };
}

/** EDIT-01: a step keeps its identity when it moves to another section. */
export function moveStepToSection(
  draft: CaseDraft,
  stepId: string,
  sectionId: string,
  index?: number,
): CaseDraft {
  const step = findStep(draft, stepId);
  if (step === undefined) return draft;
  if (!draft.sections.some((section) => section.id === sectionId)) return draft;

  return {
    ...draft,
    dirty: true,
    sections: draft.sections.map((section) => {
      if (section.id === sectionId) {
        const without = section.steps.filter((entry) => entry.id !== stepId);
        const at = index === undefined ? without.length : Math.max(0, Math.min(index, without.length));
        const steps = [...without.slice(0, at), step, ...without.slice(at)];
        return regroup(section, steps);
      }
      return regroup(section, section.steps.filter((entry) => entry.id !== stepId));
    }),
  };
}

export interface RangeReplacement {
  readonly draft: CaseDraft;
  readonly insertedIds: readonly string[];
  /** Steps whose evidence link pointed at something the replacement removed. */
  readonly brokenLinks: readonly Step[];
}

/**
 * EDIT-02: replace a selected range with recorded steps.
 *
 * The replacement lands where the range was. Steps outside the range keep their
 * identity, and any evidence link into the range is reported so it can be reconciled
 * explicitly rather than silently dropped.
 */
export function replaceRange(
  draft: CaseDraft,
  stepIds: readonly string[],
  replacements: readonly NewStep[],
): RangeReplacement {
  const removing = new Set(stepIds);
  if (removing.size === 0) return { draft, insertedIds: [], brokenLinks: [] };

  const section = draft.sections.find((entry) => entry.steps.some((step) => removing.has(step.id)));
  if (section === undefined) return { draft, insertedIds: [], brokenLinks: [] };

  const at = section.steps.findIndex((step) => removing.has(step.id));
  const brokenLinks = allSteps(draft).filter(
    (step) => step.after !== undefined && removing.has(step.after) && !removing.has(step.id),
  );

  const owner = groupOwnership(section).owners.get(stepIds[0] ?? "");
  const taken = new Set(allSteps(draft).map((step) => step.id));
  const created: Step[] = [];
  for (const replacement of replacements) {
    const id = uniqueId(baseIdFor(replacement), taken, "step");
    taken.add(id);
    created.push({ id, enabled: true, ...replacement });
  }

  const kept = section.steps.filter((step) => !removing.has(step.id));
  const steps = [...kept.slice(0, at), ...created, ...kept.slice(at)];
  const insertedIds = created.map((step) => step.id);
  const overrides =
    owner === undefined ? undefined : new Map(insertedIds.map((id) => [id, owner]));

  const next: CaseDraft = {
    ...draft,
    dirty: true,
    sections: draft.sections.map((entry) =>
      entry.id === section.id ? regroup(entry, steps, overrides) : entry,
    ),
  };

  return {
    draft: { ...next, selectedStepId: insertedIds[0] ?? null },
    insertedIds,
    brokenLinks,
  };
}

/** PROJ-02: one numbered step — its instruction and the operations it runs. */
export interface NumberedStep {
  readonly sectionId: string;
  readonly number: number;
  readonly instruction: Instruction;
  readonly operations: readonly Step[];
}

/**
 * PROJ-02 / PROJ-04: the case as the analyst reads it — numbered steps in order,
 * each carrying the operations it runs. Operations with no explicit instruction
 * each stand as their own numbered step.
 */
export function numberedSteps(draft: CaseDraft): readonly NumberedStep[] {
  const out: NumberedStep[] = [];
  let number = 0;
  for (const section of draft.sections) {
    const byId = new Map(section.steps.map((step) => [step.id, step]));
    for (const instruction of resolveInstructions(section)) {
      number += 1;
      out.push({
        sectionId: section.id,
        number,
        instruction,
        operations: instruction.operationIds.flatMap((id) => {
          const step = byId.get(id);
          return step === undefined ? [] : [step];
        }),
      });
    }
  }
  return out;
}

export function findNumberedStep(
  draft: CaseDraft,
  instructionId: string,
): NumberedStep | undefined {
  return numberedSteps(draft).find((entry) => entry.instruction.id === instructionId);
}

/** The numbered step an operation belongs to. */
export function instructionOf(draft: CaseDraft, stepId: string): NumberedStep | undefined {
  return numberedSteps(draft).find((entry) =>
    entry.instruction.operationIds.includes(stepId),
  );
}

/** PROJ-02: deleting a numbered step deletes every operation it runs. */
export function removeInstruction(draft: CaseDraft, instructionId: string): CaseDraft {
  const found = findNumberedStep(draft, instructionId);
  if (found === undefined) return draft;
  const removing = new Set(found.operations.map((step) => step.id));
  const remaining = allSteps(draft).filter((step) => !removing.has(step.id));

  return {
    ...draft,
    dirty: true,
    selectedStepId:
      draft.selectedStepId !== null && removing.has(draft.selectedStepId)
        ? (remaining[0]?.id ?? null)
        : draft.selectedStepId,
    sections: draft.sections.map((section) =>
      regroup(section, section.steps.filter((step) => !removing.has(step.id))),
    ),
  };
}

/** PROJ-03: a numbered step moves between sections as one unit. */
export function moveInstructionToSection(
  draft: CaseDraft,
  instructionId: string,
  sectionId: string,
): CaseDraft {
  const found = findNumberedStep(draft, instructionId);
  if (found === undefined || found.sectionId === sectionId) return draft;
  if (!draft.sections.some((section) => section.id === sectionId)) return draft;

  const moving = new Set(found.operations.map((step) => step.id));
  return {
    ...draft,
    dirty: true,
    sections: draft.sections.map((section) => {
      if (section.id === sectionId) {
        const groups = resolveInstructions(section);
        return {
          ...section,
          steps: [...section.steps, ...found.operations],
          instructions: [...groups, found.instruction],
        };
      }
      if (section.id !== found.sectionId) return section;
      return regroup(section, section.steps.filter((step) => !moving.has(step.id)));
    }),
  };
}

/** EDIT-01: what would break if this whole numbered step were deleted. */
export function instructionDependents(
  draft: CaseDraft,
  instructionId: string,
): readonly Step[] {
  const found = findNumberedStep(draft, instructionId);
  if (found === undefined) return [];
  const removing = new Set(found.operations.map((step) => step.id));
  return allSteps(draft).filter(
    (step) => step.after !== undefined && removing.has(step.after) && !removing.has(step.id),
  );
}

/** EDIT-01: what would break if this step were deleted. */
export function dependentSteps(draft: CaseDraft, stepId: string): readonly Step[] {
  if (stepId === "") return [];
  return allSteps(draft).filter((step) => step.after === stepId);
}

const CREDENTIAL_LABEL: Record<string, string> = {
  "qa.username": "the session username",
  "qa.password": "the session password",
};

/** DOC-01: instructions show a friendly alias for a secret, never a value. */
function describeValue(value: string | undefined): string {
  if (value === undefined || value === "") return "a value";
  const match = /^\{credential:\s*([^}]+)\}$/.exec(value);
  if (match === null) return `“${value}”`;
  return CREDENTIAL_LABEL[match[1]?.trim() ?? ""] ?? "a saved value";
}

function describeTarget(target: StepTarget | undefined): string {
  if (target === undefined) return "the element";
  if (target.name !== undefined && target.role !== undefined) return `the ${target.role} “${target.name}”`;
  if (target.label !== undefined) return `“${target.label}”`;
  if (target.name !== undefined) return `“${target.name}”`;
  return "the element";
}

/** EDIT-03: every step has a generated instruction; an override replaces it. */
export function generatedInstruction(step: Step): string {
  switch (step.kind) {
    case "action":
      switch (step.action) {
        case "goto":
          return `Open ${step.value ?? "the start page"}.`;
        case "fill":
          return `Enter ${describeValue(step.value)} in ${describeTarget(step.target)}.`;
        case "click":
          return `Select ${describeTarget(step.target)}.`;
        case "select":
          return `Choose “${step.value ?? ""}” in ${describeTarget(step.target)}.`;
        case "check":
          return `Tick ${describeTarget(step.target)}.`;
        case "uncheck":
          return `Clear ${describeTarget(step.target)}.`;
        case "press":
          return `Press ${step.value ?? "a key"}.`;
        case "scrollUntil":
          return `Scroll until ${describeTarget(step.target)} is visible.`;
        default:
          return `Act on ${describeTarget(step.target)}.`;
      }
    case "assert":
      switch (step.operator) {
        case "visible":
          return `Check that ${describeTarget(step.target)} is visible.`;
        case "hidden":
          return `Check that ${describeTarget(step.target)} is hidden.`;
        case "equals":
          return `Check that ${describeTarget(step.target)} reads “${step.expected ?? ""}”.`;
        case "contains":
          return `Check that ${describeTarget(step.target)} contains “${step.expected ?? ""}”.`;
        case "enabled":
          return `Check that ${describeTarget(step.target)} is enabled.`;
        case "disabled":
          return `Check that ${describeTarget(step.target)} is disabled.`;
        case "checked":
          return `Check that ${describeTarget(step.target)} is ticked.`;
        case "containsExactly":
          return describeOptions(step);
        default:
          return `Check ${describeTarget(step.target)}.`;
      }
    case "screenshot":
      return `Capture ${step.caption ?? "the current view"}.`;
    case "block":
      return `Run the block “${step.blockRef?.name ?? step.blockRef?.id ?? "shared steps"}”.`;
    case "manual":
      return step.description ?? "Perform this step by hand.";
  }
}

/** EDIT-03: an override no longer matching the step it was written for. */
export function wordingBasis(step: Step): string {
  return step.kind === "screenshot" ? "Capture evidence." : generatedInstruction(step);
}

function instructionBasis(operations: readonly Step[]): string {
  return operations.map(wordingBasis).join(" ");
}

function isOptionCheck(step: Step): boolean {
  return step.kind === "assert" && step.operator === "containsExactly";
}

function earlierWording(step: Step): string {
  return isOptionCheck(step) ? `Check ${describeTarget(step.target)}.` : generatedInstruction(step);
}

function describeOptions(step: Step): string {
  const options = optionLabels(step.expected);
  const where = describeTarget(step.target);
  if (options.length === 0) return `Check the options in ${where}.`;
  const listed = options.length === 1 ? options[0] : `${options.slice(0, -1).join(", ")} and ${options.at(-1)}`;
  return `Check that the only available ${options.length === 1 ? "option" : "options"} in ${where} ${
    options.length === 1 ? "is" : "are"
  } ${listed}${step.requireOrder === true ? ", in that order" : ""}.`;
}

export function isOverrideStale(step: Step): boolean {
  if (step.description === undefined || step.description === "") return false;
  if (step.descriptionBasis === undefined) return false;
  return ![wordingBasis(step), generatedInstruction(step), earlierWording(step)].includes(step.descriptionBasis);
}

export function instructionFor(step: Step): string {
  if (step.kind === "manual") return step.description ?? generatedInstruction(step);
  return step.description !== undefined && step.description !== "" ? step.description : generatedInstruction(step);
}

export function generatedInstructionText(operations: readonly Step[]): string {
  return operations.map(instructionFor).join(" ");
}

export function instructionText(instruction: Instruction, operations: readonly Step[]): string {
  const text = instruction.text ?? "";
  return text === "" ? generatedInstructionText(operations) : text;
}

export function isInstructionStale(
  instruction: Instruction,
  operations: readonly Step[],
): boolean {
  if ((instruction.text ?? "") === "") return false;
  if (instruction.textBasis === undefined) return false;
  return ![
    instructionBasis(operations),
    generatedInstructionText(operations),
    operations.map((operation) => (isOptionCheck(operation) ? earlierWording(operation) : instructionFor(operation))).join(" "),
  ].includes(instruction.textBasis);
}

export function setWording(
  draft: CaseDraft,
  instructionId: string,
  operationId: string | null,
  text: string,
): CaseDraft {
  const numbered = findNumberedStep(draft, instructionId);
  if (numbered === undefined) return draft;
  const [only, ...others] = numbered.operations;
  const operation =
    others.length === 0 ? only : numbered.operations.find((entry) => entry.id === operationId);
  const worded =
    others.length > 0 && operation !== undefined
      ? draft
      : updateInstruction(draft, instructionId, { text });
  if (operation === undefined || operation.kind === "block") return worded;
  return updateStep(worded, operation.id, {
    description: text,
    ...(operation.kind === "manual"
      ? {}
      : { descriptionBasis: text === "" ? "" : wordingBasis(operation) }),
  });
}

export interface FieldError {
  readonly field: string;
  readonly message: string;
}

/** OPS-02: errors identify the field they belong to, so the GUI can focus it. */
export function validateStep(step: Step): readonly FieldError[] {
  const errors: FieldError[] = [];
  // A check supplies its own target rules through the assertion matrix.
  const needsTarget = step.kind === "action" && step.action !== "goto" && step.action !== "press";

  if (needsTarget && (step.target?.name ?? step.target?.label ?? "") === "") {
    errors.push({ field: "target", message: "Choose the element this step acts on." });
  }
  if (step.kind === "action" && step.action === "goto" && (step.value ?? "") === "") {
    errors.push({ field: "value", message: "Enter the path to open." });
  }
  if (step.kind === "action" && step.action === "select" && (step.value ?? "") === "") {
    errors.push({ field: "value", message: "Enter the option to choose." });
  }
  if (step.kind === "assert") {
    errors.push(...validateAssertion(step).map((problem) => ({ ...problem })));
  }
  if (step.ambiguous === true && (step.scope?.name ?? "") === "") {
    errors.push({
      field: "scope",
      message: "This target matched more than one element. Name the section that contains it.",
    });
  }
  if (step.unresolved === true) {
    errors.push({
      field: "value",
      message: "Review this captured value: save it as test data, bind a credential, or discard it.",
    });
  }
  if (step.kind === "manual" && (step.description ?? "") === "") {
    errors.push({ field: "description", message: "Describe what to do by hand." });
  }
  return errors;
}

export function draftErrors(draft: CaseDraft): ReadonlyMap<string, readonly FieldError[]> {
  const map = new Map<string, readonly FieldError[]>();
  const known = new Set(allSteps(draft).map((step) => step.id));
  for (const step of allSteps(draft)) {
    if (!step.enabled) continue;
    const errors = [...validateStep(step)];
    // ASSERT-03 / EDIT-02: a link into something a replacement removed has to be
    // repaired explicitly. It is an issue of this step, reachable like any other.
    if (step.after !== undefined && !known.has(step.after)) {
      errors.push({
        field: "after",
        message: "The check this evidence follows is gone. Link it to a check that is still here.",
      });
    }
    if (errors.length > 0) map.set(step.id, errors);
  }
  return map;
}

export interface DefinitionIdentity {
  readonly uuid: string;
  readonly id: string;
  readonly revisionId: string;
}

/** The editor draft and the portable definition are the same object model (DATA-01). */
export function draftToDefinition(draft: CaseDraft, identity: DefinitionIdentity): {
  schemaVersion: number;
  kind: "case";
  uuid: string;
  id: string;
  name: string;
  revisionId: string;
  reqId?: string;
  description?: string;
  dataset?: DatasetBinding;
  preconditions?: readonly string[];
  sections: readonly Section[];
} {
  return {
    schemaVersion: SCHEMA_VERSION,
    kind: "case",
    uuid: identity.uuid,
    id: identity.id,
    name: draft.title,
    revisionId: identity.revisionId,
    // Business metadata survives automation (LIB-04).
    ...(draft.reqId === "" ? {} : { reqId: draft.reqId }),
    ...(draft.description === "" ? {} : { description: draft.description }),
    ...(draft.dataset === undefined ? {} : { dataset: draft.dataset }),
    ...(draft.preconditions.length === 0 ? {} : { preconditions: draft.preconditions }),
    sections: draft.sections.map((section) => ({
      id: section.id,
      name: section.name,
      // NAV-01: by the time a case is published its start is settled, so the
      // suggestion marker does not travel with it.
      steps: section.steps.map(({ provisional: _provisional, ...step }) => step),
      instructions: resolveInstructions(section),
    })),
  };
}

export function definitionToDraft(definition: {
  uuid: string;
  name: string;
  reqId?: string;
  description?: string;
  dataset?: DatasetBinding;
  preconditions?: readonly string[];
  sections: readonly Section[];
}): CaseDraft {
  return {
    uuid: definition.uuid,
    title: definition.name,
    reqId: definition.reqId ?? "",
    description: definition.description ?? "",
    ...(definition.dataset === undefined ? {} : { dataset: definition.dataset }),
    preconditions: [...(definition.preconditions ?? [])],
    sections: definition.sections.map((section) => ({
      id: section.id,
      name: section.name,
      steps: section.steps,
      instructions: resolveInstructions(section),
    })),
    selectedStepId: definition.sections[0]?.steps[0]?.id ?? null,
    dirty: false,
  };
}
