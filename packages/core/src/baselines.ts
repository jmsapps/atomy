import type { ScreenshotCheckpoint } from "./screenshots.js";
import type { StepTarget } from "./case-draft.js";
import { requireUserDecision, type Actor } from "./provenance.js";

/** SHOT-05: everything that changes how a page renders, pinned for a visual run. */
export interface RenderingFingerprint {
  readonly browser: string;
  readonly platform: string;
  readonly viewport: { readonly width: number; readonly height: number };
  readonly scale: number;
  readonly locale: string;
  readonly timeZone: string;
  readonly colourScheme: "light" | "dark";
  readonly fonts: string;
}

export interface Approval {
  readonly reviewer: string;
  readonly approvedAt: string;
  /** SHOT-06: the run the approved image came from. */
  readonly sourceRunId: string;
  /** OPS-04: approval is a person's act, never a recorder's or an agent's. */
  readonly actor: Actor;
  /** OPS-04: the published revision being approved; null while it is still a draft. */
  readonly revisionId: string | null;
}

export class ApprovalRefused extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = "ApprovalRefused";
  }
}

export type BaselineStatus = "missing" | "incompatible" | "ready";

export interface BaselineCheck {
  readonly status: BaselineStatus;
  /** Why it cannot be compared, in words a reviewer can act on. */
  readonly reasons: readonly string[];
}

function targetKey(target: StepTarget): string {
  return `${target.role ?? ""}|${target.name ?? ""}|${target.label ?? ""}`;
}

/**
 * SHOT-06: what the approved image was approved *for*. Changing the targets, the
 * masks or the composition changes this, which is what forces reapproval.
 */
export function compositionKey(checkpoint: ScreenshotCheckpoint): string {
  return [
    checkpoint.scope,
    checkpoint.framing,
    checkpoint.alignment ?? "centered",
    String(checkpoint.paddingPx ?? 0),
    checkpoint.anchor === undefined ? "" : targetKey(checkpoint.anchor),
    [...checkpoint.required].map(targetKey).sort().join(","),
    [...checkpoint.masks].map(targetKey).sort().join(","),
  ].join("/");
}

export function fingerprintKey(fingerprint: RenderingFingerprint): string {
  return [
    fingerprint.browser,
    fingerprint.platform,
    `${fingerprint.viewport.width}x${fingerprint.viewport.height}`,
    String(fingerprint.scale),
    fingerprint.locale,
    fingerprint.timeZone,
    fingerprint.colourScheme,
    fingerprint.fonts,
  ].join("/");
}

/**
 * SHOT-06: a baseline is only comparable when it exists, was explicitly approved,
 * and was approved for this composition under this rendering environment. Anything
 * else is "Needs review" with the reason.
 */
export function checkBaseline(
  checkpoint: ScreenshotCheckpoint,
  current: RenderingFingerprint,
): BaselineCheck {
  const baseline = checkpoint.baseline;
  if (baseline === undefined) {
    return { status: "missing", reasons: ["this checkpoint has no approved image yet"] };
  }
  if (!baseline.approved) {
    return { status: "missing", reasons: ["the image for this checkpoint was never approved"] };
  }

  const reasons: string[] = [];
  if (baseline.composition !== undefined && baseline.composition !== compositionKey(checkpoint)) {
    reasons.push("the required targets, masks or composition changed since it was approved");
  }
  if (baseline.fingerprint !== undefined) {
    const was = fingerprintKey(baseline.fingerprint);
    const now = fingerprintKey(current);
    if (was !== now) {
      reasons.push(`it was approved under a different rendering profile (${was}, now ${now})`);
    }
  }

  return reasons.length === 0 ? { status: "ready", reasons: [] } : { status: "incompatible", reasons };
}

/**
 * SHOT-06: approval is explicit and records who, when, from which run and of what.
 * It never happens as a side effect of a run. OPS-04: only a person approves, and
 * only against a published revision, so an unsaved draft can never carry a baseline
 * nothing else can be compared against.
 */
export function approveBaseline(
  checkpoint: ScreenshotCheckpoint,
  image: { assetId: string; sha256: string },
  approval: Approval,
  fingerprint: RenderingFingerprint,
): ScreenshotCheckpoint {
  requireUserDecision("approve a baseline", approval.actor);
  if (approval.revisionId === null) {
    throw new ApprovalRefused("Publish this case before approving a baseline for it.");
  }
  return {
    ...checkpoint,
    purpose: "visual",
    baseline: {
      assetId: image.assetId,
      sha256: image.sha256,
      approved: true,
      reviewer: approval.reviewer,
      approvedAt: approval.approvedAt,
      sourceRunId: approval.sourceRunId,
      revisionId: approval.revisionId,
      reviewerOrigin: approval.actor.origin,
      composition: compositionKey(checkpoint),
      fingerprint,
    },
  };
}

export interface PixelComparison {
  readonly differing: number;
  readonly total: number;
  /** SHOT-05: zero differing pixels under the configured threshold, by default. */
  readonly threshold: number;
  readonly matched: boolean;
}

export function comparisonVerdict(
  differing: number,
  total: number,
  threshold = 0,
): PixelComparison {
  return { differing, total, threshold, matched: differing <= threshold };
}
