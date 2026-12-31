import type { NewStep, StepTarget } from "./case-draft.js";
import type { RenderingFingerprint } from "./baselines.js";

export const SCREENSHOT_AREAS = ["viewport", "fullPage"] as const;
export type ScreenshotArea = (typeof SCREENSHOT_AREAS)[number];

export interface CheckScreenshot {
  readonly area: ScreenshotArea;
  readonly caption?: string;
  readonly baseline?: BaselineRef;
}

export interface BaselineRef {
  readonly assetId: string;
  readonly sha256: string;
  readonly approved: boolean;
  readonly reviewer?: string;
  readonly approvedAt?: string;
  readonly sourceRunId?: string;
  readonly revisionId?: string;
  readonly reviewerOrigin?: "user" | "recorder" | "agent";
  readonly composition?: string;
  readonly fingerprint?: RenderingFingerprint;
  readonly thresholdPixels?: number;
}

type Check = Pick<NewStep, "target" | "property" | "operator" | "screenshot">;

const NOTHING_TO_SHOW = new Set(["hidden", "attached", "detached"]);

export function screenshotSubject(check: Check): StepTarget | null {
  if (check.property === "url" || check.property === "count") return null;
  if (NOTHING_TO_SHOW.has(check.operator ?? "")) return null;
  return check.target ?? null;
}

export function screenshotCaption(check: Check): string {
  const written = check.screenshot?.caption?.trim() ?? "";
  if (written !== "") return written;
  const subject = screenshotSubject(check);
  return subject?.name ?? subject?.label ?? "Current view";
}

export function screenshotNote(check: Check): string {
  if (check.screenshot?.area === "fullPage") return "Each run takes a picture of the whole page.";
  const subject = screenshotSubject(check);
  if (subject === null) return "Each run takes a picture of the screen as it is.";
  return `Each run scrolls ${subject.name ?? subject.label ?? "the element"} into view and takes a picture.`;
}
