import type { Landmark, Rect, ScreenshotCheckpoint } from "./screenshots.js";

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
