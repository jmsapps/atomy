import {
  createDraft,
  groupIntoInstruction,
  insertStep,
  type CaseDraft,
  type NewStep,
} from "./case-draft.js";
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

    // REC-02: a click that only puts the caret in a control is part of the edit
    // that follows it, not an operation of its own.
    if (
      event.type === "click" &&
      (next?.type === "input-commit" || next?.type === "change") &&
      sameTarget(event, next) &&
      !isToggle(event)
    ) {
      // The edit itself is the operation; it is reduced on its own turn, with
      // every commit the control produced coalesced into its last value.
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

/** REC-03: one confirmed step, as the span of operation ordinals it covers. */
export interface RecordedBoundary {
  readonly from: number;
  readonly to: number;
  readonly text?: string;
  readonly expectedResult?: string;
}

/**
 * REC-03 / PROJ-04: turn a finished recording into a draft whose numbered steps are
 * the boundaries the analyst confirmed with Save Step. Operations captured before
 * the first boundary, including the seeded start navigation, belong to the first
 * numbered step; anything after the last boundary stays its own step for review.
 */
export function draftFromRecording(
  recorded: readonly ReducedStep[],
  boundaries: readonly RecordedBoundary[],
  title?: string,
): CaseDraft {
  let draft = createDraft(title);
  const sectionId = draft.sections[0]?.id ?? "steps";
  const owners = new Map<number, string[]>();

  for (const entry of recorded) {
    const inserted = insertStep(draft, sectionId, entry.step);
    draft = inserted.draft;

    const at = entry.sequences.length === 0 ? 0 : Math.min(...entry.sequences);
    const index = boundaries.findIndex((boundary) => at <= boundary.to);
    if (index === -1) continue;
    const members = owners.get(index) ?? [];
    members.push(inserted.stepId);
    owners.set(index, members);
  }

  for (const [index, operationIds] of [...owners.entries()].sort((a, b) => a[0] - b[0])) {
    const boundary = boundaries[index]!;
    draft = groupIntoInstruction(draft, sectionId, operationIds, {
      ...(boundary.text === undefined ? {} : { text: boundary.text }),
      ...(boundary.expectedResult === undefined ? {} : { expectedResult: boundary.expectedResult }),
    }).draft;
  }

  return { ...draft, selectedStepId: null, dirty: false };
}
