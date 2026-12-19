import {
  boundsSpan,
  composeFrame,
  CUSTOM_PADDING_PX,
  framingReport,
  planScroll,
  scrollingLandmarks,
  type Composition,
  type LandmarkMatch,
  type MeasuredTarget,
  type Rect,
  type ScreenshotCheckpoint,
  type StepTarget,
} from "@atomy/core";
import type { Locator, Page } from "playwright";
import { captureViewport, waitForStableLayout, CaptureSuppressed } from "./capture.js";

export interface FramingOutcome {
  /** SHOT-04 reading for the final frame. */
  readonly status: "ok" | "changed" | "unavailable" | "not-applicable" | "failed";
  readonly saved: number;
  readonly matched: number;
  readonly missing: readonly string[];
  readonly scrolledTo: { readonly x: number; readonly y: number };
  readonly requiredBounds: Readonly<Record<string, Rect>>;
  readonly path: string | null;
  readonly detail: string | null;
}

function locate(page: Page, target: StepTarget): Locator {
  if (target.role !== undefined && target.name !== undefined) {
    return page.getByRole(target.role as never, { name: target.name, exact: true });
  }
  if (target.label !== undefined) return page.getByLabel(target.label, { exact: true });
  return page.getByText(target.name ?? "", { exact: true });
}

/** Content-space bounds, so an offscreen match is measured as readily as a visible one. */
async function contentBounds(page: Page, locator: Locator): Promise<Rect | null> {
  if ((await locator.count()) !== 1) return null;
  return await locator.first().evaluate((node) => {
    const box = node.getBoundingClientRect();
    return {
      x: box.x + window.scrollX,
      y: box.y + window.scrollY,
      width: box.width,
      height: box.height,
    };
  });
}

async function visibleNames(page: Page, checkpoint: ScreenshotCheckpoint): Promise<string[]> {
  const present: string[] = [];
  for (const landmark of scrollingLandmarks(checkpoint)) {
    const locator = locate(page, landmark.target);
    if ((await locator.count()) !== 1) continue;
    const inFrame = await locator.first().evaluate((node) => {
      const box = node.getBoundingClientRect();
      const fits = box.top >= 0 && box.bottom <= window.innerHeight;
      if (!fits) return false;
      // SHOT-03 step 5: an overlay counts as an obstruction, descendants do not.
      const centre = document.elementFromPoint(
        Math.min(Math.max(box.left + box.width / 2, 1), window.innerWidth - 1),
        Math.min(Math.max(box.top + box.height / 2, 1), window.innerHeight - 1),
      );
      return centre !== null && (node === centre || node.contains(centre));
    });
    if (inFrame) present.push(landmark.target.name ?? "");
  }
  return present;
}

/**
 * SHOT-03: restore the recorded placement, verify it, then capture.
 *
 * The page is moved using the measured delta between recorded placement and current
 * content position — never by replaying a saved offset. A successful image write
 * alone never establishes framing: the final frame is re-measured before the capture.
 */
/** Every scroll container referenced by a usable landmark, innermost first. */
function containerPlan(checkpoint: ScreenshotCheckpoint): readonly string[] {
  const depthBySelector = new Map<string, number>();
  for (const landmark of scrollingLandmarks(checkpoint)) {
    landmark.containers.forEach((container, depth) => {
      if (container.selector === "") return;
      const known = depthBySelector.get(container.selector);
      if (known === undefined || depth < known) depthBySelector.set(container.selector, depth);
    });
  }
  return [...depthBySelector.entries()]
    .sort((left, right) => left[1] - right[1])
    .map(([selector]) => selector);
}

async function restoreContainers(page: Page, checkpoint: ScreenshotCheckpoint): Promise<void> {
  for (const selector of containerPlan(checkpoint)) {
    const container = page.locator(selector);
    if ((await container.count()) !== 1) continue;

    // Recompute against the live DOM: an earlier move may have changed this one.
    const matches: LandmarkMatch[] = [];
    for (const landmark of scrollingLandmarks(checkpoint)) {
      const recorded = landmark.containers.find((entry) => entry.selector === selector);
      if (recorded === undefined) continue;
      const locator = locate(page, landmark.target);
      if ((await locator.count()) !== 1) continue;
      const position = await locator.first().evaluate(
        (node, hostSelector) => {
          const host = document.querySelector(hostSelector);
          if (host === null) return null;
          const box = node.getBoundingClientRect();
          const hostBox = host.getBoundingClientRect();
          return { x: box.x - hostBox.x + host.scrollLeft, y: box.y - hostBox.y + host.scrollTop };
        },
        selector,
      );
      if (position === null) continue;
      matches.push({
        // Within a container, the recorded placement is its container-relative bounds.
        landmark: { ...landmark, bounds: recorded.bounds },
        contentPosition: position,
      });
    }
    if (matches.length === 0) continue;

    const frame = await container.first().evaluate((node) => ({
      clientHeight: node.clientHeight,
      maxScroll: Math.max(node.scrollHeight - node.clientHeight, 0),
    }));
    if (frame.maxScroll === 0) continue;

    const decision = planScroll({
      matches,
      required: [],
      usable: { start: 0, end: frame.clientHeight },
      legal: { min: 0, max: frame.maxScroll },
      axis: "y",
    });
    if (decision.offset === null) continue;

    await container.first().evaluate((node, top) => {
      node.scrollTop = top;
    }, decision.offset);
  }
}

/** SHOT-03 step 2: measure a target in page coordinates and say if an ancestor cuts it off. */
async function measure(page: Page, target: StepTarget): Promise<MeasuredTarget | null> {
  const locator = locate(page, target).first();
  const found = await locator.count();
  if (found === 0) return null;
  const measured = await locator.evaluate((node) => {
    const box = node.getBoundingClientRect();
    let clipped = false;
    let parent = node.parentElement;
    while (parent !== null && parent !== document.body) {
      const style = getComputedStyle(parent);
      if (["auto", "scroll", "hidden", "clip"].includes(style.overflowY) ||
          ["auto", "scroll", "hidden", "clip"].includes(style.overflowX)) {
        const frame = parent.getBoundingClientRect();
        if (box.top < frame.top || box.bottom > frame.bottom ||
            box.left < frame.left || box.right > frame.right) {
          clipped = true;
        }
      }
      parent = parent.parentElement;
    }
    return {
      x: box.x + window.scrollX,
      y: box.y + window.scrollY,
      width: box.width,
      height: box.height,
      clipped,
    };
  });
  return {
    name: target.name ?? target.label ?? "",
    bounds: { x: measured.x, y: measured.y, width: measured.width, height: measured.height },
    clipped: measured.clipped,
  };
}

/** SHOT-03 step 2: the fixed and sticky chrome that can cover required content. */
async function measureObstructions(page: Page): Promise<readonly MeasuredTarget[]> {
  return page.evaluate(() => {
    const found: { name: string; bounds: { x: number; y: number; width: number; height: number }; clipped: boolean }[] = [];
    for (const node of document.querySelectorAll("body *")) {
      const style = getComputedStyle(node);
      if (style.position !== "fixed" && style.position !== "sticky") continue;
      if (style.visibility === "hidden" || style.display === "none") continue;
      const box = node.getBoundingClientRect();
      if (box.width === 0 || box.height === 0) continue;
      found.push({
        name: (node.getAttribute("aria-label") ?? node.id ?? node.tagName).toString(),
        bounds: { x: box.x + window.scrollX, y: box.y + window.scrollY, width: box.width, height: box.height },
        clipped: false,
      });
    }
    return found;
  });
}

async function pageFrame(page: Page): Promise<{
  viewport: { width: number; height: number };
  document: { width: number; height: number };
  scroll: { x: number; y: number };
}> {
  return page.evaluate(() => ({
    viewport: { width: window.innerWidth, height: window.innerHeight },
    document: {
      width: document.documentElement.scrollWidth,
      height: document.documentElement.scrollHeight,
    },
    scroll: { x: window.scrollX, y: window.scrollY },
  }));
}

/**
 * SHOT-03: compose a custom frame against the live page. Returns the problem to
 * report, or the crop to capture.
 */
export async function composeAgainstPage(
  page: Page,
  checkpoint: ScreenshotCheckpoint,
): Promise<Composition> {
  const frame = await pageFrame(page);
  const required: MeasuredTarget[] = [];
  const targets = [
    ...checkpoint.required,
    ...checkpoint.landmarks.filter((landmark) => landmark.required).map((landmark) => landmark.target),
  ];
  for (const target of targets) {
    const measured = await measure(page, target);
    if (measured === null) {
      return {
        crop: null,
        problem: "no-targets",
        offenders: [target.name ?? ""],
        requested: null,
      };
    }
    required.push(measured);
  }

  const anchor = checkpoint.anchor === undefined ? null : await measure(page, checkpoint.anchor);
  if ((checkpoint.scope ?? "viewport") === "element" && anchor === null) {
    return { crop: null, problem: "no-targets", offenders: [checkpoint.anchor?.name ?? ""], requested: null };
  }

  return composeFrame({
    scope: checkpoint.scope ?? "viewport",
    required,
    anchor,
    viewport: frame.viewport,
    document: frame.document,
    scroll: frame.scroll,
    padding: checkpoint.paddingPx ?? (checkpoint.framing === "custom" ? CUSTOM_PADDING_PX : 0),
    ...(checkpoint.alignment === undefined ? {} : { alignment: checkpoint.alignment }),
    obstructions: await measureObstructions(page),
    ...(checkpoint.mustAlreadyBeInFrame ? { mustAlreadyBeInFrame: true } : {}),
  });
}

/** SHOT-04: say which targets failed, what was asked for and why. */
function describeComposition(composition: Composition): string {
  const names = composition.offenders.join(", ");
  const asked =
    composition.requested === null
      ? ""
      : ` (requested ${Math.round(composition.requested.width)}×${Math.round(composition.requested.height)} at ${Math.round(composition.requested.x)},${Math.round(composition.requested.y)})`;
  switch (composition.problem) {
    case "impossible-fit":
      return `the required targets cannot fit in one frame: ${names}${asked}`;
    case "obstructed":
      return `a required target is covered by ${names}${asked}`;
    case "clipped":
      return `the required target “${names}” is cut off by its own container`;
    case "needs-scroll":
      return `the required target “${names}” was not already in frame, and this checkpoint forbids scrolling`;
    case "no-targets":
      return `the required target “${names}” was missing or ambiguous`;
    default:
      return "the frame could not be composed";
  }
}

export async function restoreAndCapture(
  page: Page,
  checkpoint: ScreenshotCheckpoint,
  options: { path: string; echoes: readonly string[] },
): Promise<FramingOutcome> {
  const budget = checkpoint.timeoutMs;
  await waitForStableLayout(page, Math.min(budget, 3000));

  // SHOT-03: walk the scrollable ancestors from inner to outer, recomputing after each
  // move, before the document itself is positioned.
  await restoreContainers(page, checkpoint);

  // --- where is everything now? ---------------------------------------------
  const matches: LandmarkMatch[] = [];
  for (const landmark of scrollingLandmarks(checkpoint)) {
    const bounds = await contentBounds(page, locate(page, landmark.target));
    if (bounds === null) continue;
    matches.push({ landmark, contentPosition: { x: bounds.x, y: bounds.y } });
  }

  const requiredTargets: StepTarget[] = [
    ...checkpoint.required,
    ...checkpoint.landmarks.filter((landmark) => landmark.required).map((landmark) => landmark.target),
  ];
  const requiredBounds: Record<string, Rect> = {};
  const requiredSpans: { a: number; b: number }[] = [];
  for (const target of requiredTargets) {
    const bounds = await contentBounds(page, locate(page, target));
    if (bounds === null) {
      return {
        status: "failed",
        saved: scrollingLandmarks(checkpoint).length,
        matched: 0,
        missing: [target.name ?? ""],
        scrolledTo: await page.evaluate(() => ({ x: window.scrollX, y: window.scrollY })),
        requiredBounds: {},
        path: null,
        detail: `the required target “${target.name ?? ""}” was missing or ambiguous`,
      };
    }
    requiredBounds[target.name ?? ""] = bounds;
    requiredSpans.push(boundsSpan(bounds, "y"));
  }

  const frame = await page.evaluate(() => ({
    innerHeight: window.innerHeight,
    maxScroll: Math.max(document.documentElement.scrollHeight - window.innerHeight, 0),
    scrollY: window.scrollY,
  }));

  // --- decide where the page should sit --------------------------------------
  const decision = planScroll({
    matches,
    required: requiredSpans,
    usable: { start: 0, end: frame.innerHeight },
    legal: { min: 0, max: frame.maxScroll },
    axis: "y",
  });

  if (checkpoint.mustAlreadyBeInFrame) {
    // SHOT-02: this mode forbids scrolling at every level, including measurement.
    const alreadyThere = requiredSpans.every(
      (span) => span.a >= frame.scrollY && span.b <= frame.scrollY + frame.innerHeight,
    );
    if (!alreadyThere) {
      return {
        status: "failed",
        saved: scrollingLandmarks(checkpoint).length,
        matched: 0,
        missing: Object.keys(requiredBounds),
        scrolledTo: { x: 0, y: frame.scrollY },
        requiredBounds,
        path: null,
        detail: "a required target was not already in frame, and this checkpoint forbids scrolling",
      };
    }
  } else if (decision.offset !== null) {
    await page.evaluate((top) => window.scrollTo({ top, behavior: "instant" as ScrollBehavior }), decision.offset);
    await waitForStableLayout(page, Math.min(budget, 2000));
  } else if (
    decision.problem === "impossible-fit" &&
    checkpoint.framing !== "custom" &&
    (checkpoint.scope ?? "viewport") === "viewport"
  ) {
    // A custom frame composes its own answer below, with the measured bounds.
    return {
      status: "failed",
      saved: scrollingLandmarks(checkpoint).length,
      matched: 0,
      missing: Object.keys(requiredBounds),
      scrolledTo: { x: 0, y: frame.scrollY },
      requiredBounds,
      path: null,
      detail: "the required targets cannot fit in one frame",
    };
  }

  // --- a custom frame or a non-viewport scope composes its own crop ----------
  // SHOT-02 defaults: Automatic framing on the viewport when the checkpoint says
  // nothing. Only a declared custom frame or a non-viewport scope composes a crop.
  const scope = checkpoint.scope ?? "viewport";
  if (checkpoint.framing === "custom" || scope !== "viewport") {
    const composed = await composeAgainstPage(page, checkpoint);
    const where = await page.evaluate(() => ({ x: window.scrollX, y: window.scrollY }));
    const saved = scrollingLandmarks(checkpoint).length;

    if (composed.problem !== null || composed.crop === null) {
      return {
        status: "failed",
        saved,
        matched: 0,
        missing: composed.offenders,
        scrolledTo: where,
        requiredBounds,
        path: null,
        detail: describeComposition(composed),
      };
    }

    try {
      const captured = await captureViewport(page, {
        path: options.path,
        echoes: options.echoes,
        timeoutMs: budget,
        ...(scope === "fullPage" ? { fullPage: true } : { clip: composed.crop }),
      });
      return {
        status: "ok",
        saved,
        matched: saved,
        missing: [],
        scrolledTo: where,
        requiredBounds,
        path: captured.path,
        detail: null,
      };
    } catch (cause) {
      return {
        status: "failed",
        saved,
        matched: 0,
        missing: [],
        scrolledTo: where,
        requiredBounds,
        path: null,
        detail: cause instanceof CaptureSuppressed ? cause.message : String(cause),
      };
    }
  }

  // --- verify the frame we actually ended up with ----------------------------
  const present = await visibleNames(page, checkpoint);
  const report = framingReport(checkpoint, present);
  const scrolledTo = await page.evaluate(() => ({ x: window.scrollX, y: window.scrollY }));

  for (const [name, _bounds] of Object.entries(requiredBounds)) {
    const stillThere = await locate(page, { name }).first().boundingBox();
    if (stillThere === null || stillThere.y < 0 || stillThere.y + stillThere.height > frame.innerHeight) {
      return {
        status: "failed",
        saved: report.saved,
        matched: report.matched,
        missing: [name],
        scrolledTo,
        requiredBounds,
        path: null,
        detail: `the required target “${name}” is not fully inside the captured frame`,
      };
    }
  }

  if (report.status === "unavailable" && requiredTargets.length === 0) {
    // SHOT-04: nothing could be verified, so the checkpoint fails.
    return {
      status: "unavailable",
      saved: report.saved,
      matched: 0,
      missing: report.missing,
      scrolledTo,
      requiredBounds,
      path: null,
      detail: "Framing unavailable: no saved landmark could be matched in the final frame",
    };
  }

  try {
    const captured = await captureViewport(page, { path: options.path, echoes: options.echoes, timeoutMs: budget });
    return {
      status: report.status,
      saved: report.saved,
      matched: report.matched,
      missing: report.missing,
      scrolledTo,
      requiredBounds,
      path: captured.path,
      detail:
        report.status === "changed"
          ? `Framing changed: ${report.matched} of ${report.saved} landmarks remain (missing ${report.missing.join(", ")})`
          : null,
    };
  } catch (cause) {
    return {
      status: "failed",
      saved: report.saved,
      matched: report.matched,
      missing: report.missing,
      scrolledTo,
      requiredBounds,
      path: null,
      detail: cause instanceof CaptureSuppressed ? cause.message : String(cause),
    };
  }
}
