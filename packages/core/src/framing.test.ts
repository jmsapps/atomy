import { describe, expect, it } from "vitest";
import {
  boundsSpan,
  desiredScroll,
  feasibleForAll,
  feasibleInterval,
  framingReport,
  intersect,
  median,
  planScroll,
  usableMatches,
  type LandmarkMatch,
} from "./framing.js";
import type { Landmark, ScreenshotCheckpoint } from "./screenshots.js";

function landmark(over: Partial<Landmark> = {}): Landmark {
  return {
    target: { role: "heading", name: "Dashboard" },
    bounds: { x: 0, y: 100, width: 200, height: 40 },
    visibility: "full",
    containers: [],
    fixed: false,
    required: false,
    removed: false,
    ...over,
  };
}

function match(recordedY: number, currentY: number, over: Partial<Landmark> = {}): LandmarkMatch {
  return {
    landmark: landmark({ ...over, bounds: { x: 0, y: recordedY, width: 100, height: 20 } }),
    contentPosition: { x: 0, y: currentY },
  };
}

const LEGAL = { min: 0, max: 1000 };
const WINDOW = { start: 0, end: 600 };

describe("feasible scroll intervals (SHOT-03)", () => {
  it("permits the positions that contain the target", () => {
    // A target at 800..840 in a 600-tall window: s from 240 to 800.
    expect(feasibleInterval({ a: 800, b: 840 }, WINDOW, LEGAL)).toEqual({ min: 240, max: 800 });
  });

  it("clamps the interval to the legal scroll range", () => {
    // Near the top the lower bound would be negative; the page cannot scroll past 0.
    expect(feasibleInterval({ a: 10, b: 50 }, WINDOW, LEGAL)).toEqual({ min: 0, max: 10 });
  });

  it("reports an impossible fit when the target is taller than the window", () => {
    expect(feasibleInterval({ a: 100, b: 900 }, WINDOW, LEGAL)).toBeNull();
  });

  it("honours a window reduced by fixed content", () => {
    // A sticky banner eats the first 100 px of the window.
    expect(feasibleInterval({ a: 800, b: 840 }, { start: 100, end: 600 }, LEGAL)).toEqual({
      min: 240,
      max: 700,
    });
  });

  it("intersects the intervals of several required targets", () => {
    const together = feasibleForAll(
      [
        { a: 800, b: 840 },
        { a: 900, b: 950 },
      ],
      WINDOW,
      LEGAL,
    );
    expect(together).toEqual({ min: 350, max: 800 });
  });

  it("returns nothing when two required targets cannot share a frame", () => {
    expect(
      feasibleForAll(
        [
          { a: 0, b: 40 },
          { a: 900, b: 950 },
        ],
        WINDOW,
        LEGAL,
      ),
    ).toBeNull();
  });

  it("intersects plain intervals", () => {
    expect(intersect({ min: 0, max: 10 }, { min: 5, max: 20 })).toEqual({ min: 5, max: 10 });
    expect(intersect({ min: 0, max: 4 }, { min: 5, max: 20 })).toBeNull();
  });
});

describe("median landmark delta (SHOT-03)", () => {
  it("takes the median of an odd and an even sample", () => {
    expect(median([5, 1, 3])).toBe(3);
    expect(median([1, 3, 5, 7])).toBe(4);
    expect(median([])).toBeNull();
  });

  it("derives the desired position from recorded placement, never a saved offset", () => {
    // Each landmark sat 100 px into the frame and now sits 700 px into the content.
    const matches = [match(100, 700), match(140, 740), match(180, 780)];
    expect(desiredScroll(matches, "y")).toBe(600);
  });

  it("is unmoved by one outlier", () => {
    const matches = [match(100, 700), match(140, 740), match(180, 1780)];
    expect(desiredScroll(matches, "y")).toBe(600);
  });

  it("handles a negative shift, where content moved up", () => {
    expect(desiredScroll([match(500, 200), match(540, 240)], "y")).toBe(-300);
  });

  it("prefers fully visible landmarks and falls back to partial ones", () => {
    const mixed = [
      match(100, 700, { visibility: "partial" }),
      match(140, 540, { visibility: "full" }),
    ];
    expect(usableMatches(mixed)).toHaveLength(1);
    expect(desiredScroll(mixed, "y")).toBe(400);

    const onlyPartial = [match(100, 700, { visibility: "partial" })];
    expect(usableMatches(onlyPartial)).toHaveLength(1);
    expect(desiredScroll(onlyPartial, "y")).toBe(600);
  });

  it("ignores fixed and removed landmarks entirely", () => {
    const matches = [
      match(100, 700),
      match(0, 0, { fixed: true }),
      match(50, 9999, { removed: true }),
    ];
    expect(usableMatches(matches)).toHaveLength(1);
    expect(desiredScroll(matches, "y")).toBe(600);
  });

  it("reports nothing when no landmark can establish a position", () => {
    expect(desiredScroll([match(0, 0, { fixed: true })], "y")).toBeNull();
    expect(desiredScroll([], "y")).toBeNull();
  });
});

describe("choosing a scroll position", () => {
  it("uses the desired position when it is feasible", () => {
    const decision = planScroll({
      matches: [match(100, 700), match(140, 740)],
      required: [{ a: 700, b: 740 }],
      usable: WINDOW,
      legal: LEGAL,
      axis: "y",
    });
    expect(decision.offset).toBe(600);
    expect(decision.clamped).toBe(false);
    expect(decision.problem).toBeNull();
  });

  it("clamps the desired position into the feasible range", () => {
    // The landmarks want 600, but the required target forces at most 400.
    const decision = planScroll({
      matches: [match(100, 700)],
      required: [{ a: 400, b: 440 }],
      usable: WINDOW,
      legal: LEGAL,
      axis: "y",
    });
    expect(decision.offset).toBe(400);
    expect(decision.clamped).toBe(true);
  });

  it("clamps to the legal range at the top of the page", () => {
    const decision = planScroll({
      matches: [match(500, 200)],
      required: [],
      usable: WINDOW,
      legal: LEGAL,
      axis: "y",
    });
    // The landmarks want -300, which is not a legal scroll position.
    expect(decision.offset).toBe(0);
    expect(decision.clamped).toBe(true);
  });

  it("reports an impossible fit rather than guessing", () => {
    const decision = planScroll({
      matches: [match(100, 700)],
      required: [
        { a: 0, b: 40 },
        { a: 900, b: 950 },
      ],
      usable: WINDOW,
      legal: LEGAL,
      axis: "y",
    });
    expect(decision.problem).toBe("impossible-fit");
    expect(decision.offset).toBeNull();
  });

  it("reports no candidates when nothing can establish a position", () => {
    const decision = planScroll({
      matches: [],
      required: [],
      usable: WINDOW,
      legal: LEGAL,
      axis: "y",
    });
    expect(decision.problem).toBe("no-candidates");
  });

  it("still frames a required target when no landmark survives", () => {
    const decision = planScroll({
      matches: [],
      required: [{ a: 800, b: 840 }],
      usable: WINDOW,
      legal: LEGAL,
      axis: "y",
    });
    expect(decision.problem).toBeNull();
    expect(decision.offset).toBe(240);
  });

  it("reads a span from recorded bounds on either axis", () => {
    const bounds = { x: 10, y: 100, width: 200, height: 40 };
    expect(boundsSpan(bounds, "y")).toEqual({ a: 100, b: 140 });
    expect(boundsSpan(bounds, "x")).toEqual({ a: 10, b: 210 });
  });
});

describe("framing report (SHOT-04)", () => {
  function checkpoint(landmarks: readonly Landmark[]): ScreenshotCheckpoint {
    return {
      id: "shot-1",
      caption: "the dashboard",
      purpose: "evidence",
      framing: "automatic",
      scope: "viewport",
      profile: "desktop",
      viewport: { width: 1280, height: 720 },
      landmarks,
      required: [],
      masks: [],
      onFailure: "fail",
      mustAlreadyBeInFrame: false,
      timeoutMs: 10_000,
      recordedScroll: { x: 0, y: 0 },
    };
  }

  const four = ["One", "Two", "Three", "Four"].map((name) =>
    landmark({ target: { role: "heading", name } }),
  );

  it.each([
    [["One", "Two", "Three", "Four"], 4, "ok"],
    [["One", "Two", "Three"], 3, "ok"],
    [["One", "Two"], 2, "ok"],
    [["One"], 1, "changed"],
    [[], 0, "unavailable"],
  ])("reads %j as %i of four → %s", (visible, matched, status) => {
    const report = framingReport(checkpoint(four), visible as string[]);
    expect(report.saved).toBe(4);
    expect(report.matched).toBe(matched);
    expect(report.status).toBe(status);
  });

  it("names what is missing", () => {
    const report = framingReport(checkpoint(four), ["One", "Three"]);
    expect(report.missing).toEqual(["Two", "Four"]);
  });

  it("skips the ratio when no scrolling landmark was saved", () => {
    const fixedOnly = [landmark({ fixed: true }), landmark({ removed: true })];
    expect(framingReport(checkpoint(fixedOnly), []).status).toBe("not-applicable");
  });

  it("excludes fixed and removed suggestions from the count", () => {
    const mixed = [
      landmark({ target: { role: "heading", name: "One" } }),
      landmark({ target: { role: "heading", name: "Banner" }, fixed: true }),
      landmark({ target: { role: "heading", name: "Dropped" }, removed: true }),
    ];
    const report = framingReport(checkpoint(mixed), ["One", "Banner"]);
    expect(report.saved).toBe(1);
    expect(report.matched).toBe(1);
    expect(report.status).toBe("ok");
  });
});
