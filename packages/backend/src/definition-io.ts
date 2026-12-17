import { SCHEMA_VERSION, validateDefinition, type CaseDefinition, type ValidationError } from "@atomy/core";
import Ajv, { type ErrorObject, type ValidateFunction } from "ajv";
import { parseDocument, stringify, type Document } from "yaml";

const TARGET_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: { role: { type: "string" }, name: { type: "string" }, label: { type: "string" } },
};
const DIMENSION = { type: "number", minimum: 0 };
const RECT = {
  type: "object", additionalProperties: false, required: ["x", "y", "width", "height"],
  properties: { x: { type: "number" }, y: { type: "number" }, width: DIMENSION, height: DIMENSION },
};
const CHECKPOINT = {
  type: "object", additionalProperties: false,
  required: ["id", "caption", "purpose", "framing", "scope", "profile", "viewport", "landmarks",
    "required", "masks", "onFailure", "mustAlreadyBeInFrame", "timeoutMs", "recordedScroll"],
  properties: {
    id: { type: "string", minLength: 1 }, caption: { type: "string" },
    purpose: { enum: ["evidence", "visual"] }, framing: { enum: ["automatic", "custom"] },
    scope: { enum: ["viewport", "element", "region", "fullPage"] }, profile: { type: "string" },
    viewport: {
      type: "object", additionalProperties: false, required: ["width", "height"],
      properties: { width: { type: "integer", minimum: 1 }, height: { type: "integer", minimum: 1 } },
    },
    landmarks: {
      type: "array", maxItems: 20,
      items: {
        type: "object", additionalProperties: false,
        required: ["target", "bounds", "visibility", "containers", "fixed", "required", "removed"],
        properties: {
          target: TARGET_SCHEMA, bounds: RECT, visibility: { enum: ["full", "partial"] },
          containers: {
            type: "array",
            items: {
              type: "object", additionalProperties: false, required: ["target", "selector", "bounds"],
              properties: { target: TARGET_SCHEMA, selector: { type: "string" }, bounds: RECT },
            },
          },
          fixed: { type: "boolean" }, required: { type: "boolean" }, removed: { type: "boolean" },
        },
      },
    },
    required: { type: "array", items: TARGET_SCHEMA }, masks: { type: "array", items: TARGET_SCHEMA },
    onFailure: { enum: ["fail", "warn"] }, mustAlreadyBeInFrame: { type: "boolean" },
    timeoutMs: { type: "integer", minimum: 1 },
    recordedScroll: {
      type: "object", additionalProperties: false, required: ["x", "y"],
      properties: { x: { type: "number" }, y: { type: "number" } },
    },
  },
};

/** DATA-01: versioned JSON Schema for the revision envelope. */
export const CASE_SCHEMA = {
  $id: "https://atomy.local/schemas/case-1.json",
  type: "object",
  additionalProperties: false,
  required: ["schemaVersion", "kind", "uuid", "id", "name", "revisionId", "sections"],
  properties: {
    schemaVersion: { type: "integer" },
    kind: { const: "case" },
    uuid: { type: "string", minLength: 36, maxLength: 36 },
    id: { type: "string", minLength: 1 },
    name: { type: "string", minLength: 1 },
    revisionId: { type: "string", minLength: 36, maxLength: 36 },
    reqId: { type: "string" },
    description: { type: "string" },
    preconditions: { type: "array", items: { type: "string" } },
    suite: { type: "string" },
    tags: { type: "array", items: { type: "string" } },
    sections: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["id", "name", "steps"],
        properties: {
          id: { type: "string", minLength: 1 },
          name: { type: "string" },
          enabled: { type: "boolean" },
          steps: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: false,
              required: ["id", "kind"],
              properties: {
                id: { type: "string", minLength: 1 },
                kind: { type: "string" },
                enabled: { type: "boolean" },
                description: { type: "string" },
                action: { type: "string" },
                target: TARGET_SCHEMA,
                scope: TARGET_SCHEMA,
                checkpoint: CHECKPOINT,
                after: { type: "string" },
                descriptionBasis: { type: "string" },
                caseSensitive: { type: "boolean" },
                normalizeWhitespace: { type: "boolean" },
                timeoutMs: { type: "integer", minimum: 1 },
                unresolved: { const: false },
                ambiguous: { type: "boolean" },
                value: { type: "string" },
                property: { type: "string" },
                operator: { type: "string" },
                expected: { type: "string" },
                caption: { type: "string" },
              },
            },
          },
        },
      },
    },
  },
} as const;

const ajv = new Ajv({ allErrors: true, strict: false });
const compiled: ValidateFunction = ajv.compile(CASE_SCHEMA);

export interface ParseFailure {
  readonly ok: false;
  readonly errors: readonly ValidationError[];
}

export interface ParseSuccess {
  readonly ok: true;
  readonly definition: CaseDefinition;
}

export type ParseResult = ParseSuccess | ParseFailure;

function fail(path: string, field: string, reason: string): ParseFailure {
  return { ok: false, errors: [{ entity: "document", path, field, reason }] };
}

function schemaErrors(errors: readonly ErrorObject[] | null | undefined): readonly ValidationError[] {
  return (errors ?? []).map((error) => ({
    entity: "document",
    path: error.instancePath === "" ? "(root)" : error.instancePath.replace(/^\//, "").replace(/\//g, "."),
    field: String(error.params["additionalProperty"] ?? error.params["missingProperty"] ?? error.keyword),
    reason: error.message ?? "invalid",
  }));
}

/**
 * DATA-01: UTF-8 YAML in the JSON-compatible subset. Duplicate keys, aliases and
 * custom tags are rejected before anything is interpreted.
 */
export function parseCaseYaml(source: string): ParseResult {
  let document: Document.Parsed;
  try {
    document = parseDocument(source, { uniqueKeys: true, merge: false });
  } catch (cause) {
    return fail("(root)", "yaml", cause instanceof Error ? cause.message : String(cause));
  }

  const yamlErrors = document.errors.map((error) => ({
    entity: "document",
    path: "(root)",
    field: "yaml",
    reason: error.message,
  }));
  if (yamlErrors.length > 0) return { ok: false, errors: yamlErrors };

  if (/(^|\s)[&*]\w/.test(source)) {
    return fail("(root)", "yaml", "anchors and aliases are not allowed");
  }
  if (/(^|\s)!!?[A-Za-z]/.test(source)) {
    return fail("(root)", "yaml", "custom tags are not allowed");
  }

  const value = document.toJS({ maxAliasCount: 0 }) as unknown;
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return fail("(root)", "document", "a case definition must be a mapping");
  }

  if (!compiled(value)) {
    return { ok: false, errors: schemaErrors(compiled.errors) };
  }

  const definition = value as CaseDefinition;
  const semantic = validateDefinition(definition);
  if (semantic.length > 0) return { ok: false, errors: semantic };

  return { ok: true, definition };
}

export function toCaseYaml(definition: CaseDefinition): string {
  return stringify(definition, { aliasDuplicateObjects: false, lineWidth: 0 });
}

export { SCHEMA_VERSION };
