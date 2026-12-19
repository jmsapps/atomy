import type { StepTarget } from "./case-draft.js";
import type { RenderingFingerprint } from "./baselines.js";

export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface ScrollContainer {
  /** A semantic locator for the scrollable ancestor. */
  readonly target: StepTarget;
  /** How to find that ancestor again, by its own accessible label or id. */
  readonly selector: string;
  /** The landmark's bounds relative to that container's scroll content. */
  readonly bounds: Rect;
}

/** DATA-01: one recorded landmark, with sanitized geometry only. */
export interface Landmark {
  readonly target: StepTarget;
  /** Viewport-relative bounds at the moment of capture. */
  readonly bounds: Rect;
  readonly visibility: "full" | "partial";
  /** Scroll ancestors, outermost last. */
  readonly containers: readonly ScrollContainer[];
  /** SHOT-01: fixed and sticky elements cannot establish a scroll position. */
  readonly fixed: boolean;
  /** QA can mark a suggestion required, or remove it. */
  readonly required: boolean;
  readonly removed: boolean;
}

export type FramingMode = "automatic" | "custom";
export type CaptureScope = "viewport" | "element" | "region" | "fullPage";
export type FrameAlignment = "start" | "centered" | "end";

export const CUSTOM_PADDING_PX = 16;

/** DATA-01: the automatic viewport checkpoint. */
export interface ScreenshotCheckpoint {
  readonly id: string;
  readonly caption: string;
  readonly purpose: "evidence" | "visual";
  readonly framing: FramingMode;
  readonly scope: CaptureScope;
  readonly profile: string;
  readonly viewport: { readonly width: number; readonly height: number };
  readonly landmarks: readonly Landmark[];
  /** Targets that must appear, beyond the optional landmarks. */
  readonly required: readonly StepTarget[];
  readonly masks: readonly StepTarget[];
  readonly onFailure: "fail" | "warn";
  /** SHOT-02: forbids scrolling at every level, including during measurement. */
  readonly mustAlreadyBeInFrame: boolean;
  readonly timeoutMs: number;
  /** SHOT-02: Custom composition. The element the frame is built around. */
  readonly anchor?: StepTarget;
  readonly alignment?: FrameAlignment;
  /** SHOT-02: Custom defaults to 16 CSS px, applied once around the whole group. */
  readonly paddingPx?: number;
  /** Diagnostics only — never replayed as a fixed offset (SHOT-03). */
  readonly recordedScroll: { readonly x: number; readonly y: number };
  /** PKG-02: the approved image this checkpoint compares against, if any. */
  readonly baseline?: BaselineRef;
}

/** An approved image, named by the workspace and verified by its own digest. */
export interface BaselineRef {
  readonly assetId: string;
  readonly sha256: string;
  readonly approved: boolean;
  /** SHOT-06: who approved it, when, and from which run. */
  readonly reviewer?: string;
  readonly approvedAt?: string;
  readonly sourceRunId?: string;
  /** OPS-04: the published revision it was approved against, and by whom. */
  readonly revisionId?: string;
  readonly reviewerOrigin?: "user" | "recorder" | "agent";
  /** SHOT-06: what it was approved for, so a change forces reapproval. */
  readonly composition?: string;
  readonly fingerprint?: RenderingFingerprint;
  /** SHOT-05: differing pixels allowed. Zero by default. */
  readonly thresholdPixels?: number;
}

export const MAX_LANDMARKS = 20;

export function defaultCheckpoint(id: string, caption: string): Omit<ScreenshotCheckpoint, "landmarks" | "viewport" | "recordedScroll"> {
  return {
    id,
    caption,
    // SHOT-02 defaults.
    purpose: "evidence",
    framing: "automatic",
    scope: "viewport",
    profile: "desktop",
    required: [],
    masks: [],
    onFailure: "fail",
    mustAlreadyBeInFrame: false,
    timeoutMs: 10_000,
  };
}

/** Landmarks that can establish a scroll position: not fixed, not removed. */
export function scrollingLandmarks(checkpoint: ScreenshotCheckpoint): readonly Landmark[] {
  return checkpoint.landmarks.filter((landmark) => !landmark.fixed && !landmark.removed);
}
