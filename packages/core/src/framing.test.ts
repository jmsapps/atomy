import { describe, expect, it } from "vitest";
import {
  boundsSpan,
  composeFrame,
  desiredScroll,
  feasibleForAll,
  feasibleInterval,
  framingReport,
  intersect,
  median,
  planScroll,
  usableMatches,
  type LandmarkMatch,
  type MeasuredTarget,
} from "./framing.js";
import type { Rect, ScreenshotCheckpoint } from "./screenshots.js";
import {
  approveBaseline,
  checkBaseline,
  comparisonVerdict,
  type RenderingFingerprint,
} from "./baselines.js";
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

describe("composing a custom frame (SHOT-02, SHOT-03, ST-16.1)", () => {
  const viewport = { width: 1000, height: 600 };
  const document = { width: 1000, height: 3000 };
  const scroll = { x: 0, y: 0 };

  const target = (name: string, bounds: Rect, clipped = false): MeasuredTarget => ({
    name,
    bounds,
    clipped,
  });

  it("centres the required group in the viewport by default", () => {
    const composition = composeFrame({
      scope: "viewport",
      required: [target("Heading", { x: 100, y: 1000, width: 200, height: 40 })],
      anchor: null,
      viewport,
      document,
      scroll,
      padding: 16,
    });

    expect(composition.problem).toBeNull();
    // The 72px padded group sits in the middle of a 600px frame.
    expect(composition.crop?.y).toBe(1000 - 16 - (600 - 72) / 2);
    expect(composition.crop?.height).toBe(600);
  });

  it("aligns to the start and the end when asked", () => {
    const options = {
      scope: "viewport" as const,
      required: [target("Heading", { x: 100, y: 1000, width: 200, height: 40 })],
      anchor: null,
      viewport,
      document,
      scroll,
      padding: 16,
    };
    expect(composeFrame({ ...options, alignment: "start" }).crop?.y).toBe(984);
    expect(composeFrame({ ...options, alignment: "end" }).crop?.y).toBe(984 - (600 - 72));
  });

  it("applies the padding once around the whole group, not per target", () => {
    const composition = composeFrame({
      scope: "region",
      required: [
        target("One", { x: 100, y: 100, width: 100, height: 50 }),
        target("Two", { x: 300, y: 200, width: 100, height: 50 }),
      ],
      anchor: null,
      viewport,
      document,
      scroll,
      padding: 16,
    });
    // Union is 100,100 to 400,250. Padded once: 84,84 to 416,266.
    expect(composition.crop).toEqual({ x: 84, y: 84, width: 332, height: 182 });
  });

  it("refuses a group that cannot fit the viewport in one frame (AT-08)", () => {
    const composition = composeFrame({
      scope: "viewport",
      required: [
        target("Top", { x: 0, y: 0, width: 100, height: 40 }),
        target("Bottom", { x: 0, y: 900, width: 100, height: 40 }),
      ],
      anchor: null,
      viewport,
      document,
      scroll,
      padding: 16,
    });
    expect(composition.problem).toBe("impossible-fit");
    expect(composition.offenders).toEqual(["Top", "Bottom"]);
    expect(composition.requested?.height).toBe(972);
  });

  it("refuses when an application overlay covers a required target (AT-08)", () => {
    const composition = composeFrame({
      scope: "viewport",
      required: [target("Dashboard", { x: 0, y: 10, width: 300, height: 40 })],
      anchor: null,
      viewport,
      document,
      scroll,
      obstructions: [target("Sticky banner", { x: 0, y: 0, width: 1000, height: 60 })],
    });
    expect(composition.problem).toBe("obstructed");
    expect(composition.offenders).toEqual(["Sticky banner"]);
  });

  it("ignores an overlay that covers nothing required", () => {
    const composition = composeFrame({
      scope: "viewport",
      required: [target("Dashboard", { x: 0, y: 200, width: 300, height: 40 })],
      anchor: null,
      viewport,
      document,
      scroll,
      obstructions: [target("Sticky banner", { x: 0, y: 0, width: 1000, height: 60 })],
    });
    expect(composition.problem).toBeNull();
  });

  it("refuses a required target its own ancestor cuts off", () => {
    const composition = composeFrame({
      scope: "viewport",
      required: [target("Row", { x: 0, y: 100, width: 100, height: 40 }, true)],
      anchor: null,
      viewport,
      document,
      scroll,
    });
    expect(composition.problem).toBe("clipped");
    expect(composition.offenders).toEqual(["Row"]);
  });

  it("falls back to the current viewport when nothing is required", () => {
    const composition = composeFrame({
      scope: "viewport",
      required: [],
      anchor: null,
      viewport,
      document,
      scroll: { x: 0, y: 450 },
    });
    expect(composition.crop).toEqual({ x: 0, y: 450, width: 1000, height: 600 });
    expect(composition.problem).toBeNull();
  });

  it("keeps the frame inside the document", () => {
    const composition = composeFrame({
      scope: "viewport",
      required: [target("Footer", { x: 0, y: 2950, width: 100, height: 40 })],
      anchor: null,
      viewport,
      document,
      scroll,
      padding: 16,
    });
    expect(composition.crop?.y).toBe(2400);
    expect(composition.crop!.y + composition.crop!.height).toBe(3000);
  });
});

describe("element and region scopes (ST-16.2)", () => {
  const viewport = { width: 1000, height: 600 };
  const document = { width: 1000, height: 3000 };
  const scroll = { x: 0, y: 0 };
  const target = (name: string, bounds: Rect, clipped = false): MeasuredTarget => ({ name, bounds, clipped });

  it("crops to the element plus its padding", () => {
    const composition = composeFrame({
      scope: "element",
      required: [],
      anchor: target("Card", { x: 200, y: 400, width: 300, height: 200 }),
      viewport,
      document,
      scroll,
      padding: 16,
    });
    expect(composition.crop).toEqual({ x: 184, y: 384, width: 332, height: 232 });
  });

  it("may be taller than the viewport, because the crop is taken from the page", () => {
    const composition = composeFrame({
      scope: "element",
      required: [],
      anchor: target("Long list", { x: 0, y: 0, width: 400, height: 1200 }),
      viewport,
      document,
      scroll,
    });
    expect(composition.problem).toBeNull();
    expect(composition.crop?.height).toBe(1200);
  });

  it("refuses an element bigger than the document", () => {
    const composition = composeFrame({
      scope: "element",
      required: [],
      anchor: target("Impossible", { x: 0, y: 0, width: 4000, height: 100 }),
      viewport,
      document,
      scroll,
    });
    expect(composition.problem).toBe("impossible-fit");
  });

  it("says so when a region scope has nothing to frame", () => {
    const composition = composeFrame({
      scope: "region",
      required: [],
      anchor: null,
      viewport,
      document,
      scroll,
    });
    expect(composition.problem).toBe("no-targets");
  });

  it("refuses when a required target sits outside the element crop", () => {
    const composition = composeFrame({
      scope: "element",
      required: [target("Far away", { x: 900, y: 2000, width: 50, height: 20 })],
      anchor: target("Card", { x: 0, y: 0, width: 300, height: 200 }),
      viewport,
      document,
      scroll,
    });
    expect(composition.problem).toBe("impossible-fit");
    expect(composition.offenders).toEqual(["Far away"]);
  });

  it("a split capture cannot satisfy a single-frame constraint", () => {
    // Two targets 900px apart in a 600px viewport: no single frame holds both.
    const both = composeFrame({
      scope: "viewport",
      required: [
        target("A", { x: 0, y: 0, width: 40, height: 20 }),
        target("B", { x: 0, y: 900, width: 40, height: 20 }),
      ],
      anchor: null,
      viewport,
      document,
      scroll,
    });
    expect(both.problem).toBe("impossible-fit");

    // Capturing them separately succeeds, and says nothing about the pair.
    for (const name of ["A", "B"]) {
      const one = composeFrame({
        scope: "viewport",
        required: [target(name, { x: 0, y: name === "A" ? 0 : 900, width: 40, height: 20 })],
        anchor: null,
        viewport,
        document,
        scroll,
      });
      expect(one.problem).toBeNull();
    }
  });
});

describe("full page and initial visibility (ST-16.3, AT-10)", () => {
  const viewport = { width: 1000, height: 600 };
  const document = { width: 1000, height: 3000 };
  const target = (name: string, bounds: Rect, clipped = false): MeasuredTarget => ({ name, bounds, clipped });

  it("captures the whole document", () => {
    const composition = composeFrame({
      scope: "fullPage",
      required: [target("Footer", { x: 0, y: 2900, width: 100, height: 40 })],
      anchor: null,
      viewport,
      document,
      scroll: { x: 0, y: 0 },
    });
    expect(composition.crop).toEqual({ x: 0, y: 0, width: 1000, height: 3000 });
  });

  it("still fails a clipped nested control on a full-page capture", () => {
    const composition = composeFrame({
      scope: "fullPage",
      required: [target("Inside a panel", { x: 0, y: 500, width: 100, height: 40 }, true)],
      anchor: null,
      viewport,
      document,
      scroll: { x: 0, y: 0 },
    });
    expect(composition.problem).toBe("clipped");
  });

  it("fails without moving the page when the target is offscreen (AT-10)", () => {
    const composition = composeFrame({
      scope: "viewport",
      required: [target("Offscreen", { x: 0, y: 2000, width: 100, height: 40 })],
      anchor: null,
      viewport,
      document,
      scroll: { x: 0, y: 0 },
      mustAlreadyBeInFrame: true,
    });
    expect(composition.problem).toBe("needs-scroll");
    expect(composition.offenders).toEqual(["Offscreen"]);
    expect(composition.crop).toBeNull();
  });

  it("succeeds without moving when the target is already in frame", () => {
    const composition = composeFrame({
      scope: "viewport",
      required: [target("Visible", { x: 0, y: 100, width: 100, height: 40 })],
      anchor: null,
      viewport,
      document,
      scroll: { x: 0, y: 0 },
      mustAlreadyBeInFrame: true,
    });
    expect(composition.problem).toBeNull();
    // The frame is exactly where the page already is.
    expect(composition.crop).toEqual({ x: 0, y: 0, width: 1000, height: 600 });
  });

  it("a separate evidence checkpoint may scroll to the same target (AT-10)", () => {
    const scrolling = composeFrame({
      scope: "viewport",
      required: [target("Offscreen", { x: 0, y: 2000, width: 100, height: 40 })],
      anchor: null,
      viewport,
      document,
      scroll: { x: 0, y: 0 },
    });
    expect(scrolling.problem).toBeNull();
    expect(scrolling.crop?.y).toBeGreaterThan(0);
  });
});

describe("approving a baseline (SHOT-06, ST-16.4)", () => {
  const fingerprint: RenderingFingerprint = {
    browser: "chromium/141",
    platform: "darwin",
    viewport: { width: 1280, height: 720 },
    scale: 1,
    locale: "en-GB",
    timeZone: "UTC",
    colourScheme: "light",
    fonts: "system",
  };

  const base: ScreenshotCheckpoint = {
    id: "shot-1",
    caption: "the dashboard",
    purpose: "visual",
    framing: "custom",
    scope: "viewport",
    profile: "desktop",
    viewport: { width: 1280, height: 720 },
    landmarks: [],
    required: [{ role: "heading", name: "Dashboard" }],
    masks: [],
    onFailure: "fail",
    mustAlreadyBeInFrame: false,
    timeoutMs: 10_000,
    recordedScroll: { x: 0, y: 0 },
  };

  const approved = approveBaseline(
    base,
    { assetId: "shot-1", sha256: "a".repeat(64) },
    {
      reviewer: "QA",
      approvedAt: "2026-12-18T10:00:00.000Z",
      sourceRunId: "run-1",
      actor: { origin: "user", name: "QA" },
      revisionId: "rev-1",
    },
    fingerprint,
  );

  it("records who approved it, when, and from which run", () => {
    expect(approved.baseline).toMatchObject({
      assetId: "shot-1",
      approved: true,
      reviewer: "QA",
      approvedAt: "2026-12-18T10:00:00.000Z",
      sourceRunId: "run-1",
    });
    expect(approved.purpose).toBe("visual");
  });

  it("is ready to compare under the profile it was approved on", () => {
    expect(checkBaseline(approved, fingerprint)).toEqual({ status: "ready", reasons: [] });
  });

  it("needs review when there is no baseline at all", () => {
    expect(checkBaseline(base, fingerprint).status).toBe("missing");
  });

  it("needs review when the image was never approved", () => {
    const unapproved: ScreenshotCheckpoint = {
      ...base,
      baseline: { assetId: "shot-1", sha256: "a".repeat(64), approved: false },
    };
    expect(checkBaseline(unapproved, fingerprint).status).toBe("missing");
  });

  it("needs review under a different rendering profile", () => {
    const check = checkBaseline(approved, { ...fingerprint, viewport: { width: 800, height: 600 } });
    expect(check.status).toBe("incompatible");
    expect(check.reasons[0]).toContain("different rendering profile");
  });

  it("needs review after the required targets change", () => {
    const moved = { ...approved, required: [{ role: "heading", name: "Customers" }] };
    const check = checkBaseline(moved, fingerprint);
    expect(check.status).toBe("incompatible");
    expect(check.reasons[0]).toContain("composition changed");
  });

  it("needs review after the masks change", () => {
    const masked = { ...approved, masks: [{ name: "Signed in as" }] };
    expect(checkBaseline(masked, fingerprint).status).toBe("incompatible");
  });

  it("needs review after the framing composition changes", () => {
    expect(checkBaseline({ ...approved, paddingPx: 32 }, fingerprint).status).toBe("incompatible");
    expect(checkBaseline({ ...approved, alignment: "start" }, fingerprint).status).toBe("incompatible");
    expect(checkBaseline({ ...approved, scope: "fullPage" }, fingerprint).status).toBe("incompatible");
  });

  it("leaves the checkpoint it was approved from untouched", () => {
    expect(base.baseline).toBeUndefined();
    expect(base.purpose).toBe("visual");
  });

  it("matches only within the configured threshold", () => {
    expect(comparisonVerdict(0, 1000).matched).toBe(true);
    expect(comparisonVerdict(1, 1000).matched).toBe(false);
    expect(comparisonVerdict(5, 1000, 10).matched).toBe(true);
    expect(comparisonVerdict(11, 1000, 10).matched).toBe(false);
  });
});
