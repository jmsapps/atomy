import {
  standingOf,
  type Actor,
  type EntityDefinition,
  type EntityKind,
  type Standing,
  type ValidationError,
} from "@atomy/core";
import { parseBlockYaml, parseCaseYaml, parseDatasetYaml, parseSuiteYaml } from "./definition-io.js";

export interface IncomingAccepted {
  readonly ok: true;
  readonly kind: EntityKind;
  readonly definition: EntityDefinition;
  /** OPS-04: what this origin may do with it once it is valid. */
  readonly standing: Standing;
  readonly actor: Actor;
}

export interface IncomingRejected {
  readonly ok: false;
  readonly kind: EntityKind;
  readonly errors: readonly ValidationError[];
  readonly actor: Actor;
}

export type IncomingResult = IncomingAccepted | IncomingRejected;

/**
 * OPS-04: one door for everything arriving from outside the editor's own model,
 * whether a person wrote it, the recorder produced it or an agent proposed it. The
 * origin changes nothing about the checks; it only decides whether the result may
 * be published or only proposed.
 */
export function validateIncoming(kind: EntityKind, source: string, actor: Actor): IncomingResult {
  if (kind === "case") {
    const result = parseCaseYaml(source);
    return result.ok
      ? { ok: true, kind, definition: result.definition, standing: standingOf(actor.origin), actor }
      : { ok: false, kind, errors: result.errors, actor };
  }
  if (kind === "block") {
    const result = parseBlockYaml(source);
    return result.ok
      ? { ok: true, kind, definition: result.block, standing: standingOf(actor.origin), actor }
      : { ok: false, kind, errors: result.errors, actor };
  }
  if (kind === "dataset") {
    const result = parseDatasetYaml(source);
    return result.ok
      ? { ok: true, kind, definition: result.dataset, standing: standingOf(actor.origin), actor }
      : { ok: false, kind, errors: result.errors, actor };
  }
  const result = parseSuiteYaml(source);
  return result.ok
    ? { ok: true, kind, definition: result.suite, standing: standingOf(actor.origin), actor }
    : { ok: false, kind, errors: result.errors, actor };
}
