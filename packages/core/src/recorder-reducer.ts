import type { NewStep } from "./case-draft.js";
import { stepForEvent, type RecorderEvent } from "./recorder.js";

export interface ReduceOptions {
  /**
   * REC-05: a new recording into an empty case is seeded with one portable start
   * navigation, so replay works from a fresh context.
   */
  readonly seedStartPath?: string;
}

export interface ReducedStep {
  readonly step: NewStep;
  /** The sequence numbers folded into this step, for acknowledgement. */
  readonly sequences: readonly number[];
}

function sameTarget(a: RecorderEvent, b: RecorderEvent): boolean {
  const left = a.target;
  const right = b.target;
  if (left === undefined || right === undefined) return false;
  return left.tag === right.tag && left.name === right.name && left.label === right.label;
}

function isToggle(event: RecorderEvent): boolean {
  return event.target?.inputType === "checkbox" || event.target?.inputType === "radio";
}

/**
 * REC-01. One gesture becomes one logical operation: typing coalesces into a single
 * fill, a toggle click and its change collapse to one state action, and a navigation
 * caused by a recorded gesture never becomes a second step.
 */
export function reduceEvents(
  events: readonly RecorderEvent[],
  options: ReduceOptions = {},
): readonly ReducedStep[] {
  const out: ReducedStep[] = [];

  if (options.seedStartPath !== undefined) {
    out.push({ step: { kind: "action", action: "goto", value: options.seedStartPath }, sequences: [] });
  }

  const ordered = [...events].sort((a, b) => a.sequence - b.sequence);

  for (let index = 0; index < ordered.length; index += 1) {
    const event = ordered[index]!;
    const next = ordered[index + 1];

    if (event.type === "gap") continue;

    if (event.type === "navigate") {
      // Only a deliberately entered URL is an operation of its own.
      if (event.navigationKind !== "deliberate") continue;
      out.push({ step: { kind: "action", action: "goto", value: event.url ?? "/" }, sequences: [event.sequence] });
      continue;
    }

    // A toggle's click and its change are one state action.
    if (event.type === "click" && isToggle(event) && next?.type === "change" && sameTarget(event, next)) {
      const step = stepForEvent(next);
      if (step !== null) out.push({ step, sequences: [event.sequence, next.sequence] });
      index += 1;
      continue;
    }

    // A repeated click on the same control from one gesture is one click.
    const previous = out.at(-1);
    if (
      event.type === "click" &&
      previous !== undefined &&
      previous.step.kind === "action" &&
      previous.step.action === "click" &&
      index > 0 &&
      ordered[index - 1]!.type === "click" &&
      sameTarget(event, ordered[index - 1]!)
    ) {
      continue;
    }

    // Repeated commits of the same edit coalesce into the last value.
    if (event.type === "input-commit" && next?.type === "input-commit" && sameTarget(event, next)) {
      continue;
    }

    const step = stepForEvent(event);
    if (step !== null) out.push({ step, sequences: [event.sequence] });
  }

  return out;
}
