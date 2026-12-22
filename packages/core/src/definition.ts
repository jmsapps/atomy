import type { Step } from "./case-draft.js";
import type { DatasetBinding } from "./datasets.js";
import { validateInstructionBoundaries, type Instruction } from "./instructions.js";
import {
  CREDENTIAL_ROLES,
  isCredentialId,
  isLegacyAlias,
  type CredentialReference,
} from "./credentials.js";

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
  /** CRED-01: the saved values this case fills, as opaque portable references. */
  readonly credentials?: readonly CredentialReference[];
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

  const declaredCredentials = (definition.credentials ?? []).map((entry) => entry.id);
  errors.push(...validateCredentialReferences(entity, definition.credentials ?? []));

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
          errors.push(...validateFillValue(entity, path, step, declaredCredentials));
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


/**
 * CRED-01: a declared reference is opaque, carries its safe context, and is the
 * only thing a definition says about a saved value. A value, a vault handle or a
 * private display name here would travel with the case, so none are accepted.
 */
function validateCredentialReferences(
  entity: string,
  references: readonly CredentialReference[],
): readonly ValidationError[] {
  const errors: ValidationError[] = [];
  const seen = new Set<string>();

  for (const [index, reference] of references.entries()) {
    const path = `credentials[${index}]`;
    if (!isCredentialId(reference.id) || isLegacyAlias(reference.id)) {
      errors.push({ entity, path, field: "id", reason: `${reference.id} is not a portable credential identity` });
    }
    if (seen.has(reference.id)) {
      errors.push({ entity, path, field: "id", reason: `duplicate credential reference ${reference.id}` });
    }
    seen.add(reference.id);

    if (!(CREDENTIAL_ROLES as readonly string[]).includes(reference.role)) {
      errors.push({ entity, path, field: "role", reason: `unknown credential role ${String(reference.role)}` });
    }
    for (const field of ["site", "field"] as const) {
      if (typeof reference[field] !== "string" || reference[field] === "") {
        errors.push({ entity, path, field, reason: `a credential reference needs its ${field}` });
      }
    }
    for (const leaked of ["value", "secret", "handle", "localName"]) {
      if (Object.prototype.hasOwnProperty.call(reference, leaked)) {
        errors.push({ entity, path, field: leaked, reason: `${leaked} must not travel with a definition` });
      }
    }
  }

  return errors;
}

function validateFillValue(
  entity: string,
  path: string,
  step: Step,
  declared: readonly string[],
): readonly ValidationError[] {
  const value = step.value ?? "";
  const match = CREDENTIAL_REFERENCE.exec(value);

  if (match !== null) {
    const id = match[1]?.trim() ?? "";
    // CRED-01 / §8.2: an opaque reference the definition declares, or one of the
    // POC's two aliases, which stay readable and bind like anything else.
    if (!isLegacyAlias(id) && !declared.includes(id)) {
      return [{ entity, path, field: "value", reason: `unknown credential reference ${id}` }];
    }
    if (!isCredentialId(id)) {
      return [{ entity, path, field: "value", reason: `${id} is not a portable credential identity` }];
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
