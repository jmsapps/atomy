import type { Step } from "./case-draft.js";
import type { DatasetBinding } from "./datasets.js";
import { validateInstructionBoundaries, type Instruction } from "./instructions.js";

export const SCHEMA_VERSION = 2;

export const SUPPORTED_SCHEMA_VERSIONS: readonly number[] = [1, SCHEMA_VERSION];

export interface Reference {
  readonly uuid: string;
  readonly revisionId: string;
  readonly id?: string;
}

export interface SectionDefinition {
  readonly id: string;
  readonly name: string;
  readonly enabled?: boolean;
  readonly steps: readonly Step[];
  readonly instructions?: readonly Instruction[];
}

/** DATA-01: the revision envelope every saved snapshot carries. */
export interface CaseDefinition {
  readonly schemaVersion: number;
  readonly kind: "case";
  readonly uuid: string;
  readonly id: string;
  readonly name: string;
  readonly revisionId: string;
  readonly reqId?: string;
  readonly description?: string;
  readonly preconditions?: readonly string[];
  readonly suite?: string;
  readonly tags?: readonly string[];
  /** BLK-04: the table revision and rows this case runs against. */
  readonly dataset?: DatasetBinding;
  readonly sections: readonly SectionDefinition[];
}

export interface ValidationError {
  readonly entity: string;
  readonly path: string;
  readonly field: string;
  readonly reason: string;
}

export const CREDENTIAL_ALIASES = ["qa.username", "qa.password"] as const;
export type CredentialAlias = (typeof CREDENTIAL_ALIASES)[number];

const CREDENTIAL_REFERENCE = /^\{credential:\s*([^}]+)\}$/;
const ACTION_NAMES = new Set(["goto", "fill", "click", "select", "check", "uncheck", "press", "scrollUntil"]);
const STEP_KINDS = new Set(["action", "assert", "screenshot", "block", "manual"]);

/**
 * Anything that looks like a credential typed in by hand. DATA-03 forbids a literal
 * password in a definition: only the FORM-05 aliases may reach a fill.
 */
const SENSITIVE_FIELD = /pass|secret|token|otp/i;

/** DATA-01 / DATA-03 semantic checks, beyond what a JSON Schema can express. */
export function validateDefinition(definition: CaseDefinition): readonly ValidationError[] {
  const errors: ValidationError[] = [];
  const entity = `case ${definition.id}`;

  if (!SUPPORTED_SCHEMA_VERSIONS.includes(definition.schemaVersion)) {
    errors.push({
      entity,
      path: "schemaVersion",
      field: "schemaVersion",
      reason: `unsupported schema version ${String(definition.schemaVersion)}`,
    });
  }

  const sectionIds = new Set<string>();
  const stepIds = new Set<string>();
  const occurrenceIds = new Set<string>();
  const instructionIds = new Set<string>();

  for (const [sectionIndex, section] of definition.sections.entries()) {
    const sectionPath = `sections[${sectionIndex}]`;
    if (sectionIds.has(section.id)) {
      errors.push({ entity, path: sectionPath, field: "id", reason: `duplicate section id ${section.id}` });
    }
    sectionIds.add(section.id);

    errors.push(
      ...validateInstructionBoundaries(
        entity,
        `section ${section.id}`,
        sectionPath,
        section,
        instructionIds,
      ),
    );

    for (const [stepIndex, step] of section.steps.entries()) {
      const path = `${sectionPath}.steps[${stepIndex}]`;

      if (stepIds.has(step.id)) {
        errors.push({ entity, path, field: "id", reason: `duplicate step id ${step.id}` });
      }
      stepIds.add(step.id);

      if (!STEP_KINDS.has(step.kind)) {
        errors.push({ entity, path, field: "kind", reason: `unknown step kind ${step.kind}` });
        continue;
      }

      if (step.kind === "action") {
        if (step.action === undefined || !ACTION_NAMES.has(step.action)) {
          errors.push({
            entity,
            path,
            field: "action",
            reason: `unknown action ${String(step.action)}`,
          });
        }
        if (step.action === "fill") {
          errors.push(...validateFillValue(entity, path, step));
        }
      }

      if (step.ambiguous === true && (step.scope?.name ?? "") === "") {
        errors.push({
          entity,
          path,
          field: "scope",
          reason: "an ambiguous target must be scoped before it is saved",
        });
      }

      if (step.unresolved === true) {
        errors.push({
          entity,
          path,
          field: "value",
          reason: "a captured value must be reviewed before it is saved",
        });
      }

      if (step.kind === "block") {
        // BLK-02: a reference names one exact revision, never "the latest".
        if (step.blockRef === undefined || step.blockRef.revisionId === "") {
          errors.push({ entity, path, field: "blockRef", reason: "a block step must pin a revision" });
        }
        // BLK-03: two insertions of the same block stay two separate things.
        const occurrenceId = step.occurrenceId ?? step.id;
        if (occurrenceIds.has(occurrenceId)) {
          errors.push({ entity, path, field: "occurrenceId", reason: `duplicate occurrence ${occurrenceId}` });
        }
        occurrenceIds.add(occurrenceId);
      }

      if (step.kind === "assert" && step.operator === undefined) {
        errors.push({ entity, path, field: "operator", reason: "an assertion needs an operator" });
      }
    }
  }

  return errors;
}


function validateFillValue(entity: string, path: string, step: Step): readonly ValidationError[] {
  const value = step.value ?? "";
  const match = CREDENTIAL_REFERENCE.exec(value);

  if (match !== null) {
    const alias = match[1]?.trim() ?? "";
    if (!(CREDENTIAL_ALIASES as readonly string[]).includes(alias)) {
      return [{ entity, path, field: "value", reason: `unknown credential alias ${alias}` }];
    }
    return [];
  }

  const label = `${step.target?.label ?? ""} ${step.target?.name ?? ""}`;
  if (SENSITIVE_FIELD.test(label) && value !== "") {
    return [
      {
        entity,
        path,
        field: "value",
        reason: "a credential field must bind an alias, not a literal value",
      },
    ];
  }
  return [];
}

export function describeErrors(errors: readonly ValidationError[]): string {
  return errors.map((error) => `${error.entity} ${error.path}.${error.field}: ${error.reason}`).join("\n");
}
