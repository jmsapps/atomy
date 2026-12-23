import { validateBlock, type BlockDefinition } from "./blocks.js";
import { instructionFor, type Step } from "./case-draft.js";
import { validateDataset, validateDatasetUse, type DatasetDefinition } from "./datasets.js";
import { validateDefinition, type CaseDefinition } from "./definition.js";
import { uniqueId } from "./ids.js";
import { groupOperations, groupOwnership, type Instruction } from "./instructions.js";
import { canonicalJson, type VersionedDefinition } from "./revision-graph.js";

export type Side = "mine" | "theirs";

export interface CombineDecision {
  readonly include?: boolean;
  readonly side?: Side;
  readonly value?: string;
  readonly order?: readonly string[];
}

export type CombineDecisions = Readonly<Record<string, CombineDecision>>;

export interface CombineChange {
  readonly key: string;
  readonly type: "add" | "remove" | "edit" | "move" | "order" | "link";
  readonly side: Side | "both";
  readonly label: string;
  readonly conflict: boolean;
  readonly resolved: boolean;
  readonly included: boolean;
  readonly base?: string;
  readonly mine?: string;
  readonly theirs?: string;
  readonly editable?: boolean;
  readonly options?: readonly { readonly id: string; readonly label: string }[];
}

export interface CombineContext {
  readonly resolveBlock?: (binding: { uuid: string; revisionId: string }) => BlockDefinition | null;
  readonly dataset?: (definition: CaseDefinition) => DatasetDefinition | null;
}

export interface Combination {
  readonly definition: VersionedDefinition;
  readonly parents: readonly [string, string];
  readonly changes: readonly CombineChange[];
  readonly unresolved: readonly string[];
  readonly problems: readonly string[];
  readonly notices: readonly string[];
  readonly preview: readonly string[];
}

type Fields = Readonly<Record<string, unknown>>;

interface Item {
  readonly id: string;
  readonly container: string;
  readonly fields: Fields;
}

interface Shape {
  readonly items: Map<string, Item>;
  readonly order: Map<string, string[]>;
}

const HEAD = "head";
const EDITABLE = new Set(["name", "description", "value", "expected", "caption"]);

function flatten(source: Fields, nested: readonly string[]): Record<string, unknown> {
  const fields: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(source)) {
    if (value === undefined) continue;
    if (nested.includes(name)) {
      for (const [key, entry] of Object.entries(value as Fields)) fields[`${name}.${key}`] = entry;
    } else fields[name] = value;
  }
  return fields;
}

function unflatten(fields: Fields, nested: readonly string[]): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(fields)) {
    const parent = nested.find((prefix) => name.startsWith(`${prefix}.`));
    if (parent === undefined) result[name] = value;
    else {
      result[parent] = { ...(result[parent] as Fields | undefined), [name.slice(parent.length + 1)]: value };
    }
  }
  return result;
}

function shapeOf(definition: VersionedDefinition): Shape {
  const shape: Shape = { items: new Map(), order: new Map() };
  const add = (kind: string, id: string, container: string, fields: Fields, ordered = true): void => {
    const key = `${kind}:${id}`;
    shape.items.set(key, { id, container, fields });
    if (ordered) shape.order.set(container, [...(shape.order.get(container) ?? []), key]);
  };
  const addSteps = (steps: readonly Step[], container: string, instructions?: readonly Instruction[]): void => {
    const { owners, metadata } = groupOwnership({ steps, ...(instructions === undefined ? {} : { instructions }) });
    for (const { id, ...step } of steps) {
      const owner = owners.get(id);
      add("step", id, container, flatten({ ...step, instruction: owner }, ["bindings"]));
    }
    for (const { id, operationIds: _operations, ...instruction } of metadata.values()) {
      add("instruction", id, container, instruction, false);
    }
  };

  const { kind: _kind, uuid: _uuid, id: _id, revisionId: _revision, schemaVersion: _schema, ...head } = definition;
  if (definition.kind === "case") {
    const { sections, credentials, ...rest } = head as Omit<CaseDefinition, "kind" | "uuid" | "id" | "revisionId" | "schemaVersion">;
    add("head", HEAD, "", rest, false);
    for (const reference of credentials ?? []) add("credential", reference.id, "", { ...reference }, false);
    for (const { id, steps, instructions, ...section } of sections) {
      add("section", id, "sections", section);
      addSteps(steps, `section:${id}`, instructions);
    }
    return shape;
  }
  if (definition.kind === "block") {
    const { inputs, steps, instructions, ...rest } = head as Omit<BlockDefinition, "kind" | "uuid" | "id" | "revisionId" | "schemaVersion">;
    add("head", HEAD, "", rest, false);
    for (const input of inputs) add("input", input.name, "inputs", { ...input });
    addSteps(steps, "steps", instructions);
    return shape;
  }
  const { columns, rows, ...rest } = head as Omit<DatasetDefinition, "kind" | "uuid" | "id" | "revisionId" | "schemaVersion">;
  add("head", HEAD, "", rest, false);
  for (const column of columns) add("column", column.name, "columns", { ...column });
  for (const row of rows) add("row", row.id, "rows", flatten({ values: row.values }, ["values"]));
  return shape;
}

const same = (left: unknown, right: unknown): boolean =>
  canonicalJson(left ?? null) === canonicalJson(right ?? null);

function commonSequence(left: readonly string[], right: readonly string[]): ReadonlySet<string> {
  const lengths = Array.from({ length: left.length + 1 }, () => new Array<number>(right.length + 1).fill(0));
  for (let i = left.length - 1; i >= 0; i -= 1) {
    for (let j = right.length - 1; j >= 0; j -= 1) {
      lengths[i]![j] = left[i] === right[j] ? lengths[i + 1]![j + 1]! + 1 : Math.max(lengths[i + 1]![j]!, lengths[i]![j + 1]!);
    }
  }
  const found = new Set<string>();
  for (let i = 0, j = 0; i < left.length && j < right.length; ) {
    if (left[i] === right[j]) {
      found.add(left[i]!);
      i += 1;
      j += 1;
    } else if (lengths[i + 1]![j]! >= lengths[i]![j + 1]!) i += 1;
    else j += 1;
  }
  return found;
}

function stableKeys(base: Shape, side: Shape): ReadonlySet<string> {
  return new Set(
    [...base.order].flatMap(([container, keys]) => [...commonSequence(keys, side.order.get(container) ?? [])]),
  );
}

function anchorOf(side: Shape, stable: ReadonlySet<string>, key: string): string {
  const keys = side.order.get(side.items.get(key)!.container) ?? [];
  for (let index = keys.indexOf(key) - 1; index >= 0; index -= 1) {
    if (stable.has(keys[index]!)) return keys[index]!;
  }
  return "^";
}

function separateCollisions(base: Shape, mine: Shape, theirs: Shape): ReadonlyMap<string, string> {
  const renamed = new Map<string, string>();
  const taken = new Set([...base.items, ...mine.items, ...theirs.items].map(([, item]) => item.id));
  for (const [key, item] of [...theirs.items]) {
    const kind = key.slice(0, key.indexOf(":"));
    const other = mine.items.get(key);
    if (!["step", "section", "row"].includes(kind) || base.items.has(key) || other === undefined) continue;
    if (same(other.fields, item.fields)) continue;
    const id = uniqueId(item.id, taken, item.id);
    taken.add(id);
    const next = `${kind}:${id}`;
    renamed.set(next, item.id);
    theirs.items.delete(key);
    theirs.items.set(next, { ...item, id });
    for (const [container, keys] of theirs.order) {
      theirs.order.set(container, keys.map((entry) => (entry === key ? next : entry)));
    }
    if (kind === "step") {
      for (const [otherKey, entry] of theirs.items) {
        if (entry.fields["after"] === item.id && !base.items.has(otherKey)) {
          theirs.items.set(otherKey, { ...entry, fields: { ...entry.fields, after: id } });
        }
      }
    }
    if (kind === "section") {
      const container = `section:${item.id}`;
      for (const [otherKey, entry] of theirs.items) {
        if (entry.container === container) theirs.items.set(otherKey, { ...entry, container: `section:${id}` });
      }
      theirs.order.set(`section:${id}`, theirs.order.get(container) ?? []);
      theirs.order.delete(container);
    }
  }
  return renamed;
}

function show(value: unknown): string {
  if (value === undefined) return "Not set";
  return typeof value === "string" ? value : canonicalJson(value);
}

const WORDS: Record<string, string> = {
  value: "entered value",
  expected: "expected result",
  target: "action target",
  checkpoint: "screenshot framing",
  description: "instruction",
  blockRef: "block version and follow policy",
  detachedFrom: "detached block",
  instruction: "numbered step grouping",
  dataset: "table pin and rows",
  after: "linked check",
  enabled: "enabled state",
};

function fieldWords(field: string): string {
  if (field.startsWith("bindings.")) return `input binding ${field.slice("bindings.".length)}`;
  if (field.startsWith("values.")) return `cell ${field.slice("values.".length)}`;
  return WORDS[field] ?? field;
}

export function combineRevisions(
  baseDefinition: VersionedDefinition,
  mineDefinition: VersionedDefinition,
  theirsDefinition: VersionedDefinition,
  decisions: CombineDecisions = {},
  context: CombineContext = {},
): Combination {
  const base = shapeOf(baseDefinition);
  const mine = shapeOf(mineDefinition);
  const theirs = shapeOf(theirsDefinition);
  const renamed = separateCollisions(base, mine, theirs);
  const sides = { mine, theirs };
  const changes: CombineChange[] = [];

  const label = (key: string): string => {
    const item = mine.items.get(key) ?? theirs.items.get(key) ?? base.items.get(key)!;
    if (key.startsWith("step:")) return instructionFor({ ...unflatten(item.fields, ["bindings"]), id: item.id } as unknown as Step);
    if (key.startsWith("head:")) return baseDefinition.id;
    return `${key.slice(0, key.indexOf(":"))} ${String(item.fields["name"] ?? item.id)}`;
  };

  const propose = (change: Omit<CombineChange, "included" | "resolved">): { apply: boolean; choice: CombineDecision } => {
    const choice = decisions[change.key] ?? {};
    const answered =
      choice.side !== undefined || choice.value !== undefined || choice.order !== undefined || choice.include !== undefined;
    const included = choice.include !== false;
    changes.push({ ...change, included, resolved: !change.conflict || answered });
    return { apply: included, choice };
  };

  const merged = new Map<string, Item>();
  const placedBy = new Map<string, Side>();
  const movedAway = new Set<string>();
  const stable = { mine: stableKeys(base, mine), theirs: stableKeys(base, theirs) };
  const movedOn = (side: Side, key: string): boolean => {
    const before = base.items.get(key)!;
    const after = sides[side].items.get(key)!;
    const ordered = base.order.get(before.container)?.includes(key) === true;
    return ordered && (before.container !== after.container || !stable[side].has(key));
  };
  const editedOn = (side: Side, key: string): boolean =>
    !same(base.items.get(key)!.fields, sides[side].items.get(key)!.fields) || movedOn(side, key);

  const mergeFields = (key: string, before: Item, ours: Item, their: Item): Record<string, unknown> => {
    const fields: Record<string, unknown> = {};
    const names = new Set([...Object.keys(before.fields), ...Object.keys(ours.fields), ...Object.keys(their.fields)]);
    for (const name of names) {
      const [b, m, t] = [before.fields[name], ours.fields[name], their.fields[name]];
      let value = b;
      if (!same(m, b) || !same(t, b)) {
        const conflict = !same(m, t) && !same(m, b) && !same(t, b);
        const side = same(m, t) ? "both" : same(t, b) ? "mine" : "theirs";
        const { apply, choice } = propose({
          key: `edit:${key}:${name}`,
          type: "edit",
          side,
          conflict,
          label: `${label(key)}: ${fieldWords(name)}`,
          base: show(b),
          mine: show(m),
          theirs: show(t),
          ...(conflict && EDITABLE.has(name) ? { editable: true } : {}),
        });
        if (conflict) value = choice.value ?? (choice.side === "theirs" ? t : m);
        else if (apply) value = side === "theirs" ? t : m;
      }
      if (value !== undefined) fields[name] = value;
    }
    return fields;
  };

  for (const key of new Set([...base.items.keys(), ...mine.items.keys(), ...theirs.items.keys()])) {
    const [before, ours, their] = [base.items.get(key), mine.items.get(key), theirs.items.get(key)];
    if (before === undefined) {
      const side = ours === undefined ? "theirs" : their === undefined ? "mine" : same(ours.fields, their.fields) ? "both" : "mine";
      const conflict = ours !== undefined && their !== undefined && !same(ours.fields, their.fields);
      const original = renamed.get(key);
      const { apply, choice } = propose({
        key: `add:${key}`,
        type: "add",
        side,
        conflict,
        label: `Added ${label(key)}${original === undefined ? "" : ` (its identity ${original} was already used, so it was renamed)`}`,
      });
      if (!apply) continue;
      const source: Side = conflict ? (choice.side ?? "mine") : side === "theirs" ? "theirs" : "mine";
      merged.set(key, sides[source].items.get(key)!);
      placedBy.set(key, source);
      continue;
    }
    if (ours === undefined && their === undefined) {
      const { apply } = propose({ key: `remove:${key}`, type: "remove", side: "both", conflict: false, label: `Removed ${label(key)}` });
      if (!apply) merged.set(key, before);
      continue;
    }
    if (ours === undefined || their === undefined) {
      const remover: Side = ours === undefined ? "mine" : "theirs";
      const keeper: Side = remover === "mine" ? "theirs" : "mine";
      const conflict = editedOn(keeper, key);
      const { apply, choice } = propose({
        key: `remove:${key}`,
        type: "remove",
        side: remover,
        conflict,
        label: conflict ? `${label(key)} was removed on one side and changed on the other` : `Removed ${label(key)}`,
      });
      if (conflict ? choice.side === remover : apply) continue;
      const kept = sides[keeper].items.get(key)!;
      merged.set(key, conflict ? kept : before);
      if (conflict && movedOn(keeper, key)) {
        placedBy.set(key, keeper);
        movedAway.add(key);
      }
      continue;
    }

    const moved = { mine: movedOn("mine", key), theirs: movedOn("theirs", key) };
    let container = before.container;
    if (moved.mine || moved.theirs) {
      const slot = (side: Side): string => `${sides[side].items.get(key)!.container}|${anchorOf(sides[side], stable[side], key)}`;
      const conflict = moved.mine && moved.theirs && slot("mine") !== slot("theirs");
      const side = moved.mine && moved.theirs ? "both" : moved.mine ? "mine" : "theirs";
      const { apply, choice } = propose({
        key: `move:${key}`,
        type: "move",
        side,
        conflict,
        label: `Moved ${label(key)}`,
      });
      if (apply || conflict) {
        const source: Side = conflict ? (choice.side ?? "mine") : moved.mine ? "mine" : "theirs";
        container = sides[source].items.get(key)!.container;
        placedBy.set(key, source);
        movedAway.add(key);
      }
    }
    merged.set(key, { id: before.id, container, fields: mergeFields(key, before, ours, their) });
  }

  const order = new Map<string, string[]>();
  const containers = new Set([...base.order.keys(), ...mine.order.keys(), ...theirs.order.keys()]);
  for (const container of containers) {
    const slots = ["^", ...(base.order.get(container) ?? [])];
    const run = (side: Side, anchor: string): string[] =>
      (sides[side].order.get(container) ?? []).filter(
        (key) =>
          placedBy.get(key) === side &&
          merged.get(key)?.container === container &&
          anchorOf(sides[side], stable[side], key) === anchor,
      );
    const result: string[] = [];
    for (const anchor of slots) {
      const own = merged.get(anchor);
      if (own !== undefined && own.container === container && !movedAway.has(anchor)) result.push(anchor);
      const inserted = [...run("mine", anchor), ...run("theirs", anchor)];
      if (run("mine", anchor).length > 0 && run("theirs", anchor).length > 0) {
        const { choice } = propose({
          key: `order:${container}:${anchor}`,
          type: "order",
          side: "both",
          conflict: true,
          label: `Choose the order of additions ${anchor === "^" ? "at the start" : `after ${label(anchor)}`}`,
          options: inserted.map((key) => ({ id: key, label: label(key) })),
        });
        const wanted = choice.order ?? [];
        const position = (key: string): number => (wanted.includes(key) ? wanted.indexOf(key) : wanted.length);
        inserted.sort((left, right) => position(left) - position(right));
      }
      result.push(...inserted);
    }
    order.set(container, result);
  }

  const problems: string[] = [];
  const listed = new Set([...order.values()].flat());
  for (const [key, item] of merged) {
    if (!/^(section|step|input|column|row):/.test(key)) continue;
    const orphaned = item.container.startsWith("section:") && !merged.has(item.container);
    if (orphaned || !listed.has(key)) problems.push(`${label(key)} has no place in the result; keep its section or remove it`);
  }

  const stepIds = new Set([...merged.keys()].filter((key) => key.startsWith("step:")).map((key) => merged.get(key)!.id));
  for (const [key, item] of merged) {
    const after = item.fields["after"];
    if (!key.startsWith("step:") || typeof after !== "string" || after === "" || stepIds.has(after)) continue;
    const { choice } = propose({
      key: `link:${key}`,
      type: "link",
      side: "both",
      conflict: true,
      label: `${label(key)} is linked to a check that is no longer present`,
      options: [
        { id: "", label: "Remove the link" },
        ...[...merged].filter(([other]) => other.startsWith("step:") && other !== key && merged.get(other)!.fields["kind"] === "assert").map(([other, entry]) => ({ id: entry.id, label: label(other) })),
      ],
    });
    const { after: _broken, ...fields } = item.fields;
    if (choice.value !== undefined) merged.set(key, { ...item, fields: choice.value === "" ? fields : { ...fields, after: choice.value } });
  }

  const ordered = (container: string): Item[] => (order.get(container) ?? []).flatMap((key) => merged.get(key) ?? []);
  const stepsOf = (container: string): { steps: Step[]; instructions?: readonly Instruction[] } => {
    const owners = new Map<string, string>();
    const steps = ordered(container).map(({ id, fields }) => {
      const { instruction, ...rest } = unflatten(fields, ["bindings"]);
      if (typeof instruction === "string") owners.set(id, instruction);
      return { id, ...rest } as unknown as Step;
    });
    if (owners.size === 0) return { steps };
    const metadata = new Map(
      [...merged]
        .filter(([key]) => key.startsWith("instruction:"))
        .map(([, item]) => [item.id, { id: item.id, ...item.fields, operationIds: [] } as Instruction]),
    );
    return { steps, instructions: groupOperations(steps, owners, metadata) };
  };

  const envelope = {
    schemaVersion: mineDefinition.schemaVersion,
    kind: mineDefinition.kind,
    uuid: mineDefinition.uuid,
    id: mineDefinition.id,
    revisionId: mineDefinition.revisionId,
    ...merged.get(`head:${HEAD}`)!.fields,
  };
  let definition: VersionedDefinition;
  if (mineDefinition.kind === "case") {
    const credentials = [...merged].filter(([key]) => key.startsWith("credential:")).map(([, item]) => item.fields);
    definition = {
      ...envelope,
      ...(credentials.length === 0 ? {} : { credentials }),
      sections: ordered("sections").map(({ id, fields }) => ({ id, ...fields, ...stepsOf(`section:${id}`) })),
    } as unknown as CaseDefinition;
  } else if (mineDefinition.kind === "block") {
    definition = {
      ...envelope,
      inputs: ordered("inputs").map((item) => item.fields),
      ...stepsOf("steps"),
    } as unknown as BlockDefinition;
  } else {
    definition = {
      ...envelope,
      columns: ordered("columns").map((item) => item.fields),
      rows: ordered("rows").map(({ id, fields }) => ({ id, values: unflatten(fields, ["values"])["values"] ?? {} })),
    } as unknown as DatasetDefinition;
  }

  const notices: string[] = [];
  definition = invalidateBaselines(definition, mineDefinition, notices);
  problems.push(...validateCombined(definition, context));

  return {
    definition,
    parents: [mineDefinition.revisionId, theirsDefinition.revisionId],
    changes,
    unresolved: changes.filter((change) => !change.resolved).map((change) => change.key),
    problems: [...new Set(problems)],
    notices,
    preview: previewLines(definition),
  };
}

function previewLines(definition: VersionedDefinition): readonly string[] {
  if (definition.kind === "dataset") {
    return definition.rows.map((row) => `${row.id}: ${Object.entries(row.values).map(([name, value]) => `${name}=${value}`).join(", ")}`);
  }
  const steps = definition.kind === "case" ? definition.sections.flatMap((section) => section.steps) : definition.steps;
  return steps.map((step) => `${instructionFor(step)}${step.enabled === false ? " (disabled)" : ""}`);
}

function invalidateBaselines(
  result: VersionedDefinition,
  mine: VersionedDefinition,
  notices: string[],
): VersionedDefinition {
  if (result.kind === "dataset" || mine.kind === "dataset") return result;
  const flat = (definition: CaseDefinition | BlockDefinition): readonly Step[] =>
    definition.kind === "case" ? definition.sections.flatMap((section) => section.steps) : definition.steps;
  const before = flat(mine);
  const after = flat(result);
  const review = (step: Step): Step => {
    const baseline = step.checkpoint?.baseline;
    if (baseline?.approved !== true) return step;
    const index = after.findIndex((entry) => entry.id === step.id);
    const previous = before.findIndex((entry) => entry.id === step.id);
    if (previous >= 0 && same(after.slice(0, index + 1), before.slice(0, previous + 1))) return step;
    notices.push(`${instructionFor(step)}: the screenshot baseline needs approval again`);
    return { ...step, checkpoint: { ...step.checkpoint!, baseline: { ...baseline, approved: false } } };
  };
  return result.kind === "case"
    ? { ...result, sections: result.sections.map((section) => ({ ...section, steps: section.steps.map(review) })) }
    : { ...result, steps: result.steps.map(review) };
}

export function validateCombined(definition: VersionedDefinition, context: CombineContext = {}): readonly string[] {
  if (definition.kind === "block") return validateBlock(definition).map((error) => error.reason);
  if (definition.kind === "dataset") return validateDataset(definition).map((error) => error.reason);
  const problems = validateDefinition(definition).map((error) => error.reason);
  for (const step of definition.sections.flatMap((section) => section.steps)) {
    if (step.kind !== "block" || step.blockRef === undefined || context.resolveBlock === undefined) continue;
    const block = context.resolveBlock(step.blockRef);
    if (block === null) {
      problems.push(`the block used by ${step.id} is not available`);
      continue;
    }
    const supplied = step.bindings ?? {};
    for (const input of block.inputs) {
      if (input.required && input.default === undefined && !supplied[input.name]) {
        problems.push(`${step.id} needs a value for block input ${input.name}`);
      }
    }
    for (const name of Object.keys(supplied)) {
      if (!block.inputs.some((input) => input.name === name)) problems.push(`${step.id} binds ${name}, which the block no longer has`);
    }
  }
  if (definition.dataset !== undefined && context.dataset !== undefined) {
    const dataset = context.dataset(definition);
    if (dataset === null) problems.push("the pinned table revision is not available");
    else {
      const missing = definition.dataset.rows.filter((row) => !dataset.rows.some((entry) => entry.id === row));
      if (missing.length > 0) problems.push(`the table has no row ${missing.join(", ")}`);
      problems.push(...validateDatasetUse(definition, dataset).map((error) => error.reason));
    }
  }
  return problems;
}
