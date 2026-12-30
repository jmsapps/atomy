import {
  createDraft,
  generatedInstruction,
  groupIntoInstruction,
  insertStep,
  type CaseDraft,
  type NewStep,
} from "./case-draft.js";
import { portableStep } from "./addresses.js";
import { stepForEvent, type RecorderEvent } from "./recorder.js";
import { stageBlock, type BlockDefinition } from "./blocks.js";
import type { CheckScreenshot } from "./screenshots.js";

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

export type OperationRevision = Partial<
  Pick<NewStep, "description" | "scope" | "value" | "unresolved">
> & { readonly removed?: boolean; readonly screenshot?: CheckScreenshot | null };

export function operationKey(entry: ReducedStep): number {
  return entry.sequences.length === 0 ? 0 : Math.max(...entry.sequences);
}

export function isPageOpening(entry: ReducedStep): boolean {
  return entry.sequences.length === 0 && entry.step.action === "goto";
}

export function reviseOperations(
  steps: readonly ReducedStep[],
  revisions: ReadonlyMap<number, OperationRevision>,
  baseUrl?: string,
): readonly ReducedStep[] {
  const portable = (step: NewStep): NewStep => (baseUrl === undefined ? step : portableStep(step, baseUrl));
  return steps.flatMap((entry) => {
    const revision = revisions.get(operationKey(entry));
    if (revision === undefined) return [{ ...entry, step: portable(entry.step) }];
    const { removed, description, unresolved, screenshot, ...rest } = revision;
    if (removed === true) return [];
    const { unresolved: wasUnresolved, screenshot: wasScreenshot, ...unmarked } = entry.step;
    const marked = unresolved ?? wasUnresolved;
    const picture = screenshot === undefined ? wasScreenshot : (screenshot ?? undefined);
    const step = portable({
      ...unmarked,
      ...rest,
      ...(marked === undefined || marked === false ? {} : { unresolved: marked }),
      ...(picture === undefined ? {} : { screenshot: picture }),
    });
    if (description === undefined) return [{ ...entry, step }];
    return [
      {
        ...entry,
        step: {
          ...step,
          description,
          ...(step.kind === "manual"
            ? {}
            : { descriptionBasis: generatedInstruction({ id: "", enabled: true, ...step }) }),
        },
      },
    ];
  });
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
  /** REC-03: this step is staged as a reusable block, pending publication. */
  readonly block?: {
    readonly uuid: string;
    readonly id: string;
    readonly name: string;
  };
}

export interface RecordedDraft {
  readonly draft: CaseDraft;
  /** PROJ-05: definitions Save as Block staged, in boundary order. */
  readonly blocks: readonly BlockDefinition[];
  /** REC-04: the numbered steps this recording became, in order. */
  readonly instructionIds: readonly string[];
}

/** REC-04: the exact place in an open draft a prepared recording lands. */
export interface RecordingPlacement {
  readonly sectionId: string;
  readonly index: number;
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
  into?: CaseDraft,
  placement?: RecordingPlacement,
): RecordedDraft {
  // REC-03: a recording inserted into an open draft joins what is already there,
  // keeping every identity unique; on its own it becomes the draft.
  let draft = into ?? createDraft(title);
  // REC-04: a prepared recording lands where the analyst asked for it; an ordinary
  // one follows whatever is already in the draft.
  const sectionId = placement?.sectionId ?? draft.sections.at(-1)?.id ?? "steps";
  const owners = new Map<number, string[]>();
  let landed = 0;
  let pageOpening: string | null = null;

  for (const entry of recorded) {
    const inserted = insertStep(
      draft,
      sectionId,
      entry.step,
      placement === undefined ? undefined : placement.index + landed,
    );
    landed += 1;
    draft = inserted.draft;
    if (isPageOpening(entry)) pageOpening = inserted.stepId;

    const at = entry.sequences.length === 0 ? 0 : Math.min(...entry.sequences);
    const index = boundaries.findIndex((boundary) => at <= boundary.to);
    if (index === -1) continue;
    const members = owners.get(index) ?? [];
    members.push(inserted.stepId);
    owners.set(index, members);
  }

  const blocks: BlockDefinition[] = [];
  const instructionIds: string[] = [];

  for (const [index, operationIds] of [...owners.entries()].sort((a, b) => a[0] - b[0])) {
    const boundary = boundaries[index]!;
    let members = operationIds;

    if (boundary.block !== undefined) {
      const staging = operationIds.filter((id) => id !== pageOpening);
      // PROJ-05: the operations become the block, and one reference stands where
      // they were. The definition is staged, not published.
      const section = draft.sections.find((entry) => entry.id === sectionId);
      const staged = stageBlock(section?.steps ?? [], staging, {
        uuid: boundary.block.uuid,
        id: boundary.block.id,
        name: boundary.block.name,
        revisionId: "staged",
      }, {
        ...(boundary.text === undefined ? {} : { wording: boundary.text }),
      });
      blocks.push(staged.block);

      const chosen = new Set(staging);
      const at = (section?.steps ?? []).findIndex((step) => chosen.has(step.id));
      draft = {
        ...draft,
        sections: draft.sections.map((entry) =>
          entry.id !== sectionId
            ? entry
            : {
                ...entry,
                steps: [
                  ...entry.steps.slice(0, at).filter((step) => !chosen.has(step.id)),
                  staged.reference,
                  ...entry.steps.slice(at).filter((step) => !chosen.has(step.id)),
                ],
              },
        ),
      };
      members = [...operationIds.filter((id) => id === pageOpening), staged.reference.id];
    }

    const grouped = groupIntoInstruction(draft, sectionId, members, {
      ...(boundary.text === undefined ? {} : { text: boundary.text }),
      ...(boundary.expectedResult === undefined ? {} : { expectedResult: boundary.expectedResult }),
    });
    draft = grouped.draft;
    if (grouped.instructionId !== null) instructionIds.push(grouped.instructionId);
  }

  return { draft: { ...draft, selectedStepId: null, dirty: false }, blocks, instructionIds };
}
