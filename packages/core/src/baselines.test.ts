import { describe, expect, it } from "vitest";
import {
  approveBaseline,
  checkBaseline,
  comparisonVerdict,
  type RenderingFingerprint,
} from "./baselines.js";
import type { NewStep } from "./case-draft.js";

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

  const base: NewStep = {
    kind: "assert",
    target: { role: "heading", name: "Dashboard" },
    operator: "visible",
    screenshot: { area: "viewport" },
  };

  const screenshot = approveBaseline(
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
  const approved: NewStep = { ...base, screenshot };

  it("records who approved it, when, and from which run", () => {
    expect(screenshot.baseline).toMatchObject({
      assetId: "shot-1",
      approved: true,
      reviewer: "QA",
      approvedAt: "2026-12-18T10:00:00.000Z",
      sourceRunId: "run-1",
    });
  });

  it("is ready to compare under the profile it was approved on", () => {
    expect(checkBaseline(approved, fingerprint)).toEqual({ status: "ready", reasons: [] });
  });

  it("needs review when there is no baseline at all", () => {
    expect(checkBaseline(base, fingerprint).status).toBe("missing");
  });

  it("needs review when the image was never approved", () => {
    const unapproved: NewStep = {
      ...base,
      screenshot: { area: "viewport", baseline: { assetId: "shot-1", sha256: "a".repeat(64), approved: false } },
    };
    expect(checkBaseline(unapproved, fingerprint).status).toBe("missing");
  });

  it("needs review under a different rendering profile", () => {
    const check = checkBaseline(approved, { ...fingerprint, viewport: { width: 800, height: 600 } });
    expect(check.status).toBe("incompatible");
    expect(check.reasons[0]).toContain("different rendering profile");
  });

  it("needs review after the element it shows changes", () => {
    const moved = { ...approved, target: { role: "heading", name: "Customers" } };
    const check = checkBaseline(moved, fingerprint);
    expect(check.status).toBe("incompatible");
    expect(check.reasons[0]).toContain("the element or area it shows changed");
  });

  it("needs review after the area changes", () => {
    const widened: NewStep = { ...approved, screenshot: { ...screenshot, area: "fullPage" } };
    expect(checkBaseline(widened, fingerprint).status).toBe("incompatible");
  });

  it("leaves the check it was approved from untouched", () => {
    expect(base.screenshot).toEqual({ area: "viewport" });
  });

  it("matches only within the configured threshold", () => {
    expect(comparisonVerdict(0, 1000).matched).toBe(true);
    expect(comparisonVerdict(1, 1000).matched).toBe(false);
    expect(comparisonVerdict(5, 1000, 10).matched).toBe(true);
    expect(comparisonVerdict(11, 1000, 10).matched).toBe(false);
  });
});
