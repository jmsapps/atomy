import {
  SCHEMA_VERSION,
  validateBlock,
  validateDataset,
  validateDefinition,
  validateSuite,
  type BlockDefinition,
  type CaseDefinition,
  type DatasetDefinition,
  type SuiteDefinition,
  type ValidationError,
} from "@atomy/core";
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
    anchor: TARGET_SCHEMA,
    alignment: { enum: ["start", "centered", "end"] },
    paddingPx: { type: "number", minimum: 0 },
    baseline: {
      type: "object", additionalProperties: false, required: ["assetId", "sha256", "approved"],
      properties: {
        assetId: { type: "string", minLength: 1 },
        sha256: { type: "string", minLength: 64, maxLength: 64 },
        approved: { type: "boolean" },
        reviewer: { type: "string" },
        approvedAt: { type: "string" },
        sourceRunId: { type: "string" },
        revisionId: { type: "string" },
        reviewerOrigin: { enum: ["user", "recorder", "agent"] },
        composition: { type: "string" },
        thresholdPixels: { type: "integer", minimum: 0 },
        fingerprint: {
          type: "object", additionalProperties: false,
          required: ["browser", "platform", "viewport", "scale", "locale", "timeZone", "colourScheme", "fonts"],
          properties: {
            browser: { type: "string" },
            platform: { type: "string" },
            viewport: {
              type: "object", additionalProperties: false, required: ["width", "height"],
              properties: { width: { type: "integer", minimum: 1 }, height: { type: "integer", minimum: 1 } },
            },
            scale: { type: "number", minimum: 0 },
            locale: { type: "string" },
            timeZone: { type: "string" },
            colourScheme: { enum: ["light", "dark"] },
            fonts: { type: "string" },
          },
        },
      },
    },
    recordedScroll: {
      type: "object", additionalProperties: false, required: ["x", "y"],
      properties: { x: { type: "number" }, y: { type: "number" } },
    },
  },
};

/** DATA-01: versioned JSON Schema for the revision envelope. */
/** BLK-02: a reference names one exact block revision and what it binds. */
const BLOCK_REFERENCE = {
  type: "object",
  additionalProperties: false,
  required: ["uuid", "revisionId"],
  properties: {
    uuid: { type: "string", minLength: 36, maxLength: 36 },
    revisionId: { type: "string", minLength: 36, maxLength: 36 },
    id: { type: "string" },
    name: { type: "string" },
    follow: { enum: ["latest", "pinned"] },
  },
} as const;

const BINDINGS = { type: "object", additionalProperties: { type: "string" } } as const;

const INSTRUCTIONS = {
  type: "array",
  items: {
    type: "object",
    additionalProperties: false,
    required: ["id", "operationIds"],
    properties: {
      id: { type: "string", minLength: 1 },
      text: { type: "string" },
      textBasis: { type: "string" },
      expectedResult: { type: "string" },
      enabled: { type: "boolean" },
      operationIds: { type: "array", items: { type: "string", minLength: 1 } },
    },
  },
} as const;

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
    dataset: {
      type: "object",
      additionalProperties: false,
      required: ["uuid", "revisionId", "rows"],
      properties: {
        uuid: { type: "string", minLength: 36, maxLength: 36 },
        revisionId: { type: "string", minLength: 36, maxLength: 36 },
        id: { type: "string" },
        name: { type: "string" },
        rows: { type: "array", items: { type: "string" } },
      },
    },
    credentials: {
      type: "array",
      items: {
        type: "object",
        // CRED-01: a value, a vault handle or a private display name here would
        // travel with the case, so the schema has no room for one.
        additionalProperties: false,
        required: ["id", "role", "site", "field"],
        properties: {
          id: { type: "string", minLength: 1 },
          role: { enum: ["username", "password", "pin", "other"] },
          site: { type: "string", minLength: 1 },
          field: { type: "string", minLength: 1 },
        },
      },
    },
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
          instructions: INSTRUCTIONS,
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
                blockRef: BLOCK_REFERENCE,
                detachedFrom: BLOCK_REFERENCE,
                occurrenceId: { type: "string", minLength: 1 },
                bindings: BINDINGS,
              },
            },
          },
        },
      },
    },
  },
} as const;

export const BLOCK_SCHEMA = {
  $id: "https://atomy.local/schemas/block-1.json",
  type: "object",
  additionalProperties: false,
  required: ["schemaVersion", "kind", "uuid", "id", "name", "revisionId", "inputs", "steps"],
  properties: {
    schemaVersion: { type: "integer" },
    kind: { const: "block" },
    uuid: { type: "string", minLength: 36, maxLength: 36 },
    id: { type: "string", minLength: 1 },
    name: { type: "string", minLength: 1 },
    revisionId: { type: "string", minLength: 36, maxLength: 36 },
    description: { type: "string" },
    tags: { type: "array", items: { type: "string" } },
    inputs: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["name", "type", "required"],
        properties: {
          name: { type: "string", minLength: 1 },
          label: { type: "string" },
          type: { enum: ["text", "number", "choice", "credential"] },
          required: { type: "boolean" },
          allowed: { type: "array", items: { type: "string" } },
          default: { type: "string" },
        },
      },
    },
    instructions: INSTRUCTIONS,
    steps: CASE_SCHEMA.properties.sections.items.properties.steps,
  },
} as const;

const ajv = new Ajv({ allErrors: true, strict: false });
const compiled: ValidateFunction = ajv.compile(CASE_SCHEMA);
const compiledBlock: ValidateFunction = ajv.compile(BLOCK_SCHEMA);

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
    // OPS-03: an unknown field is named, never dropped without a word about it.
    reason:
      error.keyword === "additionalProperties"
        ? `unknown field ${String(error.params["additionalProperty"])}`
        : (error.message ?? "invalid"),
  }));
}

/**
 * DATA-01: UTF-8 YAML in the JSON-compatible subset. Duplicate keys, aliases and
 * custom tags are rejected before anything is interpreted.
 */
export function readDocument(
  source: string,
): { readonly ok: true; readonly value: unknown } | ParseFailure {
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
    return fail("(root)", "document", "a definition must be a mapping");
  }
  return { ok: true, value };
}

export function parseCaseYaml(source: string): ParseResult {
  const document = readDocument(source);
  if (!document.ok) return document;
  const value = document.value;

  if (!compiled(value)) {
    return { ok: false, errors: schemaErrors(compiled.errors) };
  }

  const definition = value as CaseDefinition;
  const semantic = validateDefinition(definition);
  if (semantic.length > 0) return { ok: false, errors: semantic };

  return { ok: true, definition };
}

export function toCaseYaml(
  definition: CaseDefinition | BlockDefinition | DatasetDefinition | SuiteDefinition,
): string {
  return stringify(definition, { aliasDuplicateObjects: false, lineWidth: 0 });
}

export const DATASET_SCHEMA = {
  $id: "https://atomy.local/schemas/dataset-1.json",
  type: "object",
  additionalProperties: false,
  required: ["schemaVersion", "kind", "uuid", "id", "name", "revisionId", "columns", "rows"],
  properties: {
    schemaVersion: { type: "integer" },
    kind: { const: "dataset" },
    uuid: { type: "string", minLength: 36, maxLength: 36 },
    id: { type: "string", minLength: 1 },
    name: { type: "string", minLength: 1 },
    revisionId: { type: "string", minLength: 36, maxLength: 36 },
    description: { type: "string" },
    columns: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["name", "type"],
        properties: {
          name: { type: "string", minLength: 1 },
          type: { enum: ["text", "number", "boolean", "credential"] },
          required: { type: "boolean" },
          sensitive: { type: "boolean" },
        },
      },
    },
    rows: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["id", "values"],
        properties: {
          id: { type: "string", minLength: 1 },
          values: { type: "object", additionalProperties: { type: "string" } },
        },
      },
    },
  },
} as const;

export const SUITE_SCHEMA = {
  $id: "https://atomy.local/schemas/suite-1.json",
  type: "object",
  additionalProperties: false,
  required: ["schemaVersion", "kind", "uuid", "id", "name", "revisionId", "entries"],
  properties: {
    schemaVersion: { type: "integer" },
    kind: { const: "suite" },
    uuid: { type: "string", minLength: 36, maxLength: 36 },
    id: { type: "string", minLength: 1 },
    name: { type: "string", minLength: 1 },
    revisionId: { type: "string", minLength: 36, maxLength: 36 },
    description: { type: "string" },
    parallel: {
      type: "object",
      additionalProperties: false,
      required: ["workers"],
      properties: { workers: { type: "integer", minimum: 1 } },
    },
    entries: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["caseUuid", "revisionId"],
        properties: {
          caseUuid: { type: "string", minLength: 1 },
          revisionId: { type: "string", minLength: 36, maxLength: 36 },
          follow: { type: "boolean" },
          id: { type: "string" },
          independent: { type: "boolean" },
          range: {
            type: "object",
            additionalProperties: false,
            properties: {
              sectionId: { type: "string" },
              throughStepId: { type: "string" },
            },
          },
        },
      },
    },
  },
} as const;

const compiledDataset: ValidateFunction = ajv.compile(DATASET_SCHEMA);
const compiledSuite: ValidateFunction = ajv.compile(SUITE_SCHEMA);

export type DatasetParseResult =
  | { readonly ok: true; readonly dataset: DatasetDefinition }
  | ParseFailure;

export function parseDatasetYaml(source: string): DatasetParseResult {
  const document = readDocument(source);
  if (!document.ok) return document;
  if (!compiledDataset(document.value)) {
    return { ok: false, errors: schemaErrors(compiledDataset.errors) };
  }
  const dataset = document.value as DatasetDefinition;
  const semantic = validateDataset(dataset);
  if (semantic.length > 0) return { ok: false, errors: semantic };
  return { ok: true, dataset };
}

export type SuiteParseResult =
  | { readonly ok: true; readonly suite: SuiteDefinition }
  | ParseFailure;

export function parseSuiteYaml(source: string): SuiteParseResult {
  const document = readDocument(source);
  if (!document.ok) return document;
  if (!compiledSuite(document.value)) {
    return { ok: false, errors: schemaErrors(compiledSuite.errors) };
  }
  const suite = document.value as SuiteDefinition;
  const semantic = validateSuite(suite);
  if (semantic.length > 0) return { ok: false, errors: semantic };
  return { ok: true, suite };
}

export type BlockParseResult =
  | { readonly ok: true; readonly block: BlockDefinition }
  | ParseFailure;

/** PKG-02: a pinned block travels as its own document inside the package. */
export function parseBlockYaml(source: string): BlockParseResult {
  const document = readDocument(source);
  if (!document.ok) return document;

  if (!compiledBlock(document.value)) {
    return { ok: false, errors: schemaErrors(compiledBlock.errors) };
  }

  const block = document.value as BlockDefinition;
  const semantic = validateBlock(block);
  if (semantic.length > 0) return { ok: false, errors: semantic };

  return { ok: true, block };
}

export { SCHEMA_VERSION };
