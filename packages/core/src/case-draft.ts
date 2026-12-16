import { validateAssertion, type AssertProperty } from "./assertions.js";
import type { ScreenshotCheckpoint } from "./screenshots.js";
import { newUuid, uniqueId } from "./ids.js";

export type StepKind = "action" | "assert" | "screenshot" | "manual";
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
  | "below";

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
  /** A containing region that disambiguates the target. */
  readonly scope?: StepTarget;
  /** SHOT-02: the saved framing settings for a screenshot step. */
  readonly checkpoint?: ScreenshotCheckpoint;
}

export interface Section {
  readonly id: string;
  readonly name: string;
  readonly steps: readonly Step[];
}

export interface CaseDraft {
  readonly uuid: string;
  readonly title: string;
  readonly sections: readonly Section[];
  readonly selectedStepId: string | null;
  readonly dirty: boolean;
}

export function createDraft(title = "Untitled case"): CaseDraft {
  const section: Section = { id: "steps", name: "Steps", steps: [] };
  return { uuid: newUuid(), title, sections: [section], selectedStepId: null, dirty: false };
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

function mapSection(draft: CaseDraft, sectionId: string, change: (steps: readonly Step[]) => readonly Step[]): CaseDraft {
  return {
    ...draft,
    dirty: true,
    sections: draft.sections.map((section) =>
      section.id === sectionId ? { ...section, steps: change(section.steps) } : section,
    ),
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
}

function baseIdFor(step: NewStep): string {
  if (step.kind === "assert") return `check-${step.target?.name ?? step.property ?? "step"}`;
  if (step.kind === "screenshot") return `shot-${step.caption ?? "view"}`;
  if (step.kind === "manual") return "manual-step";
  return `${step.action ?? "action"}-${step.target?.name ?? step.target?.label ?? "step"}`;
}

/** Inserts at an explicit insertion point (EDIT-02). Identity is stable from creation. */
export function insertStep(
  draft: CaseDraft,
  sectionId: string,
  step: NewStep,
  index?: number,
): { draft: CaseDraft; stepId: string } {
  const id = uniqueId(baseIdFor(step), takenIds(draft), "step");
  const created: Step = { id, enabled: true, ...step };
  const next = mapSection(draft, sectionId, (steps) => {
    const at = index === undefined ? steps.length : Math.max(0, Math.min(index, steps.length));
    return [...steps.slice(0, at), created, ...steps.slice(at)];
  });
  return { draft: { ...next, selectedStepId: id }, stepId: id };
}

/** EDIT-01: edits retain identity. */
export function updateStep(draft: CaseDraft, stepId: string, changes: Partial<Omit<Step, "id">>): CaseDraft {
  return {
    ...draft,
    dirty: true,
    sections: draft.sections.map((section) => ({
      ...section,
      steps: section.steps.map((step) => (step.id === stepId ? { ...step, ...changes, id: step.id } : step)),
    })),
  };
}

/** EDIT-01: moves retain identity. */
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
      return { ...section, steps };
    }),
  };
}

/** EDIT-01: duplicates receive new IDs. */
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
        return { ...section, steps: [...section.steps.slice(0, at + 1), copy, ...section.steps.slice(at + 1)] };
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
    sections: draft.sections.map((section) => ({
      ...section,
      steps: section.steps.filter((step) => step.id !== stepId),
    })),
  };
}

export function selectStep(draft: CaseDraft, stepId: string | null): CaseDraft {
  return { ...draft, selectedStepId: stepId };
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
  return CREDENTIAL_LABEL[match[1]?.trim() ?? ""] ?? "a bound credential";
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
        default:
          return `Check ${describeTarget(step.target)}.`;
      }
    case "screenshot":
      return `Capture ${step.caption ?? "the current view"}.`;
    case "manual":
      return step.description ?? "Perform this step by hand.";
  }
}

export function instructionFor(step: Step): string {
  if (step.kind === "manual") return step.description ?? generatedInstruction(step);
  return step.description !== undefined && step.description !== "" ? step.description : generatedInstruction(step);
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
  for (const step of allSteps(draft)) {
    if (!step.enabled) continue;
    const errors = validateStep(step);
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
  sections: readonly Section[];
} {
  return {
    schemaVersion: 1,
    kind: "case",
    uuid: identity.uuid,
    id: identity.id,
    name: draft.title,
    revisionId: identity.revisionId,
    sections: draft.sections.map((section) => ({
      id: section.id,
      name: section.name,
      steps: section.steps,
    })),
  };
}

export function definitionToDraft(definition: {
  uuid: string;
  name: string;
  sections: readonly Section[];
}): CaseDraft {
  return {
    uuid: definition.uuid,
    title: definition.name,
    sections: definition.sections.map((section) => ({
      id: section.id,
      name: section.name,
      steps: section.steps,
    })),
    selectedStepId: definition.sections[0]?.steps[0]?.id ?? null,
    dirty: false,
  };
}
