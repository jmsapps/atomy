import type {
  CaptureScope,
  FrameAlignment,
  Landmark,
  Rect,
  ScreenshotCheckpoint,
} from "./screenshots.js";

export interface Interval {
  readonly min: number;
  readonly max: number;
}

export function intersect(a: Interval, b: Interval): Interval | null {
  const min = Math.max(a.min, b.min);
  const max = Math.min(a.max, b.max);
  return min > max ? null : { min, max };
}

/**
 * SHOT-03 step 3, one axis.
 *
 * A target spanning `a` through `b` in scroll content, with the usable window running
 * from `usableStart` to `usableEnd`, can be contained by any scroll position from
 * `b − usableEnd` through `a − usableStart`. Intersecting that with the legal scroll
 * range gives the feasible positions; an empty result means the target cannot fit.
 */
export function feasibleInterval(
  span: { readonly a: number; readonly b: number },
  usable: { readonly start: number; readonly end: number },
  legal: Interval,
): Interval | null {
  return intersect({ min: span.b - usable.end, max: span.a - usable.start }, legal);
}

/** The feasible positions that contain every required span at once. */
export function feasibleForAll(
  spans: readonly { readonly a: number; readonly b: number }[],
  usable: { readonly start: number; readonly end: number },
  legal: Interval,
): Interval | null {
  let combined: Interval | null = legal;
  for (const span of spans) {
    const next = feasibleInterval(span, usable, legal);
    if (next === null) return null;
    combined = combined === null ? null : intersect(combined, next);
    if (combined === null) return null;
  }
  return combined;
}

export function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? (sorted[middle] as number)
    : (((sorted[middle - 1] as number) + (sorted[middle] as number)) / 2);
}

export interface LandmarkMatch {
  readonly landmark: Landmark;
  /** Where the landmark sits now, in the scroller's content coordinates. */
  readonly contentPosition: { readonly x: number; readonly y: number };
}

/**
 * SHOT-03: prefer fully visible recorded landmarks, falling back to partial ones only
 * when no full match is available. Fixed, sticky and removed suggestions can never
 * establish a scroll position.
 */
export function usableMatches(matches: readonly LandmarkMatch[]): readonly LandmarkMatch[] {
  const eligible = matches.filter(
    (match) => !match.landmark.fixed && !match.landmark.removed,
  );
  const full = eligible.filter((match) => match.landmark.visibility === "full");
  return full.length > 0 ? full : eligible;
}

/**
 * SHOT-03: the desired scroll position, from the median change in matched landmark
 * placement. It is derived from each landmark's **recorded placement within the frame**
 * and its current content position, so no recorded absolute offset is ever replayed.
 */
export function desiredScroll(
  matches: readonly LandmarkMatch[],
  axis: "x" | "y",
): number | null {
  const usable = usableMatches(matches);
  if (usable.length === 0) return null;
  const deltas = usable.map((match) =>
    axis === "y"
      ? match.contentPosition.y - match.landmark.bounds.y
      : match.contentPosition.x - match.landmark.bounds.x,
  );
  return median(deltas);
}

export type FramingProblem = "no-candidates" | "impossible-fit";

export interface ScrollDecision {
  readonly offset: number | null;
  readonly feasible: Interval | null;
  readonly problem: FramingProblem | null;
  /** True when the desired position had to be clamped into the feasible range. */
  readonly clamped: boolean;
}

/**
 * Choose one scroll position for one scroller on one axis: the feasible position
 * closest to where the recorded landmarks want it.
 */
export function planScroll(options: {
  readonly matches: readonly LandmarkMatch[];
  readonly required: readonly { readonly a: number; readonly b: number }[];
  readonly usable: { readonly start: number; readonly end: number };
  readonly legal: Interval;
  readonly axis: "x" | "y";
}): ScrollDecision {
  const feasible = feasibleForAll(options.required, options.usable, options.legal);
  if (feasible === null) {
    return { offset: null, feasible: null, problem: "impossible-fit", clamped: false };
  }

  const desired = desiredScroll(options.matches, options.axis);
  if (desired === null) {
    // No landmark can establish a position; a required group still has a feasible one.
    return options.required.length > 0
      ? { offset: feasible.min, feasible, problem: null, clamped: false }
      : { offset: null, feasible, problem: "no-candidates", clamped: false };
  }

  const offset = Math.min(Math.max(desired, feasible.min), feasible.max);
  return { offset, feasible, problem: null, clamped: offset !== desired };
}

/**
 * SHOT-04: how many saved scrolling landmarks are visible and unobstructed in the
 * final frame. Fixed, sticky and user-removed suggestions are excluded from the count.
 */
export function framingReport(
  checkpoint: ScreenshotCheckpoint,
  visibleNames: readonly string[],
): {
  readonly saved: number;
  readonly matched: number;
  readonly missing: readonly string[];
  readonly status: "ok" | "changed" | "unavailable" | "not-applicable";
} {
  const saved = checkpoint.landmarks.filter(
    (landmark) => !landmark.fixed && !landmark.removed,
  );
  if (saved.length === 0) {
    // No scrolling landmarks were saved: the ratio does not apply.
    return { saved: 0, matched: 0, missing: [], status: "not-applicable" };
  }

  const present = new Set(visibleNames);
  const matched = saved.filter((landmark) => present.has(landmark.target.name ?? ""));
  const missing = saved
    .filter((landmark) => !present.has(landmark.target.name ?? ""))
    .map((landmark) => landmark.target.name ?? "");

  if (matched.length === 0) return { saved: saved.length, matched: 0, missing, status: "unavailable" };
  // Fewer than half remaining warns; exactly half does not.
  const status = matched.length * 2 < saved.length ? "changed" : "ok";
  return { saved: saved.length, matched: matched.length, missing, status };
}

export function boundsSpan(bounds: Rect, axis: "x" | "y"): { a: number; b: number } {
  return axis === "y"
    ? { a: bounds.y, b: bounds.y + bounds.height }
    : { a: bounds.x, b: bounds.x + bounds.width };
}

export type CompositionProblem =
  | "impossible-fit"
  | "obstructed"
  | "clipped"
  | "no-targets"
  | "needs-scroll";

export interface MeasuredTarget {
  readonly name: string;
  readonly bounds: Rect;
  /** SHOT-03 step 2: the target is cut off by a scrollable or overflowing ancestor. */
  readonly clipped: boolean;
}

export interface Composition {
  /** The region to capture, in page coordinates, or null when it cannot be framed. */
  readonly crop: Rect | null;
  readonly problem: CompositionProblem | null;
  /** The targets or obstructions the problem is about, for a readable failure. */
  readonly offenders: readonly string[];
  /** The frame that was asked for, even when it could not be satisfied. */
  readonly requested: Rect | null;
}

function union(rects: readonly Rect[]): Rect | null {
  if (rects.length === 0) return null;
  const left = Math.min(...rects.map((rect) => rect.x));
  const top = Math.min(...rects.map((rect) => rect.y));
  const right = Math.max(...rects.map((rect) => rect.x + rect.width));
  const bottom = Math.max(...rects.map((rect) => rect.y + rect.height));
  return { x: left, y: top, width: right - left, height: bottom - top };
}

function pad(rect: Rect, padding: number): Rect {
  return {
    x: rect.x - padding,
    y: rect.y - padding,
    width: rect.width + padding * 2,
    height: rect.height + padding * 2,
  };
}

function contains(outer: Rect, inner: Rect): boolean {
  return (
    inner.x >= outer.x &&
    inner.y >= outer.y &&
    inner.x + inner.width <= outer.x + outer.width &&
    inner.y + inner.height <= outer.y + outer.height
  );
}

function overlaps(a: Rect, b: Rect): boolean {
  return (
    a.x < b.x + b.width &&
    b.x < a.x + a.width &&
    a.y < b.y + b.height &&
    b.y < a.y + a.height
  );
}

function align(
  span: number,
  available: number,
  start: number,
  alignment: FrameAlignment,
): number {
  if (alignment === "start") return start;
  if (alignment === "end") return start - (available - span);
  return start - (available - span) / 2;
}

/**
 * SHOT-03 steps 2 to 4: decide the region to capture for one scope, with the
 * padding applied **once** around the whole group, and refuse rather than crop a
 * required target, hide an obstruction or silently scroll.
 */
export function composeFrame(options: {
  readonly scope: CaptureScope;
  readonly required: readonly MeasuredTarget[];
  readonly anchor: MeasuredTarget | null;
  readonly viewport: { readonly width: number; readonly height: number };
  readonly document: { readonly width: number; readonly height: number };
  readonly scroll: { readonly x: number; readonly y: number };
  readonly padding?: number;
  readonly alignment?: FrameAlignment;
  readonly obstructions?: readonly MeasuredTarget[];
  /** SHOT-02: forbids scrolling at every level, including during measurement. */
  readonly mustAlreadyBeInFrame?: boolean;
}): Composition {
  const padding = options.padding ?? 0;
  const alignment = options.alignment ?? "centered";
  const clipped = options.required.filter((target) => target.clipped);
  if (clipped.length > 0) {
    return {
      crop: null,
      problem: "clipped",
      offenders: clipped.map((target) => target.name),
      requested: null,
    };
  }

  if (options.scope === "fullPage") {
    const crop = { x: 0, y: 0, width: options.document.width, height: options.document.height };
    return checkRequired(crop, crop, options);
  }

  const base =
    options.scope === "element"
      ? (options.anchor?.bounds ?? null)
      : union(options.required.map((target) => target.bounds));

  if (options.scope !== "viewport" && base === null) {
    return { crop: null, problem: "no-targets", offenders: [], requested: null };
  }

  if (options.scope !== "viewport") {
    const requested = pad(base!, padding);
    // An element or region crop is taken from the page, so it may exceed the
    // viewport in height; it may never exceed the document.
    if (requested.width > options.document.width || requested.height > options.document.height) {
      return { crop: null, problem: "impossible-fit", offenders: namesOf(options.required), requested };
    }
    return checkRequired(requested, requested, options);
  }

  // Viewport scope: the frame is the viewport, placed where the group asks for it.
  const group = union(options.required.map((target) => target.bounds));
  if (group === null) {
    const crop = {
      x: options.scroll.x,
      y: options.scroll.y,
      width: options.viewport.width,
      height: options.viewport.height,
    };
    return checkRequired(crop, crop, options);
  }

  const wanted = pad(group, padding);
  if (wanted.width > options.viewport.width || wanted.height > options.viewport.height) {
    return {
      crop: null,
      problem: "impossible-fit",
      offenders: namesOf(options.required),
      requested: wanted,
    };
  }

  const x = align(wanted.width, options.viewport.width, wanted.x, alignment);
  const y = align(wanted.height, options.viewport.height, wanted.y, alignment);
  const crop = {
    x: Math.max(0, Math.min(x, options.document.width - options.viewport.width)),
    y: Math.max(0, Math.min(y, options.document.height - options.viewport.height)),
    width: options.viewport.width,
    height: options.viewport.height,
  };

  if (options.mustAlreadyBeInFrame === true) {
    const current = {
      x: options.scroll.x,
      y: options.scroll.y,
      width: options.viewport.width,
      height: options.viewport.height,
    };
    if (!contains(current, wanted)) {
      return {
        crop: null,
        problem: "needs-scroll",
        offenders: namesOf(options.required),
        requested: wanted,
      };
    }
    return checkRequired(current, wanted, options);
  }

  return checkRequired(crop, wanted, options);
}

function namesOf(targets: readonly MeasuredTarget[]): readonly string[] {
  return targets.map((target) => target.name);
}

function checkRequired(
  crop: Rect,
  requested: Rect,
  options: {
    readonly required: readonly MeasuredTarget[];
    readonly obstructions?: readonly MeasuredTarget[];
  },
): Composition {
  const outside = options.required.filter((target) => !contains(crop, target.bounds));
  if (outside.length > 0) {
    return { crop: null, problem: "impossible-fit", offenders: namesOf(outside), requested };
  }

  // SHOT-04: an application overlay covering a required target is a failure, not a
  // thing to hide. Only overlaps with the required targets themselves count.
  const covering = (options.obstructions ?? []).filter((obstruction) =>
    options.required.some((target) => overlaps(obstruction.bounds, target.bounds)),
  );
  if (covering.length > 0) {
    return { crop: null, problem: "obstructed", offenders: namesOf(covering), requested };
  }

  return { crop, problem: null, offenders: [], requested };
}
