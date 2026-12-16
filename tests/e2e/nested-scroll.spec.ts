import { expect, test } from "@playwright/test";
import { restoreAndCapture } from "@atomy/backend";
import type { ScreenshotCheckpoint } from "@atomy/core";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PRACTICE_ACCOUNT, PYSX_URL, VITE_URL } from "../support/practice.js";
import { openRecorderTarget, type RecorderHarness } from "../support/recorder.js";

const TARGETS = [
  { name: "PYSX", url: PYSX_URL },
  { name: "Vite React", url: VITE_URL },
] as const;

let harness: RecorderHarness;
let root: string;

test.beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "atomy-nested-"));
});

test.afterEach(async () => {
  await harness?.stop();
  rmSync(root, { recursive: true, force: true });
});

for (const target of TARGETS) {
  test.describe(`${target.name} nested scroll positions (ST-9.5, AT-07)`, () => {
    async function dashboard(): Promise<RecorderHarness> {
      harness = await openRecorderTarget(`${target.url}/login`);
      harness.session.setArtifactsRoot(join(root, "previews"));
      harness.session.setCredentials({
        username: PRACTICE_ACCOUNT.email,
        password: PRACTICE_ACCOUNT.password,
      });
      const page = harness.page;
      await page.getByLabel("Email", { exact: true }).fill(PRACTICE_ACCOUNT.email);
      await page.getByLabel("Password", { exact: true }).fill(PRACTICE_ACCOUNT.password);
      await page.getByRole("button", { name: "Sign in" }).click();
      await page.getByRole("heading", { name: "Recent activity" }).waitFor();
      return harness;
    }

    test("records the scroll ancestors of a landmark inside a nested panel", async () => {
      const { page, session } = await dashboard();

      // Move both scrollers deliberately: the outer one far enough to reveal the
      // nested panel, then the nested panel itself.
      await page.getByRole("heading", { name: "Recent activity" }).scrollIntoViewIfNeeded();
      await page.locator("[aria-label='Feed details']").scrollIntoViewIfNeeded();
      await expect(page.getByRole("link", { name: "Detail 1 of 8" })).toBeVisible();
      await page.locator("[aria-label='Feed details']").evaluate((node) => {
        node.scrollTop = 50;
      });
      const outerAt = await page
        .locator("[aria-label='Activity feed']")
        .evaluate((node) => node.scrollTop);
      expect(outerAt).toBeGreaterThan(0);

      const checkpoint = await session.captureCheckpoint(page, { caption: "the feed" });

      // Recording left both positions exactly where QA put them (AT-07).
      const after = await page.evaluate(() => ({
        outer: document.querySelector("[aria-label='Activity feed']")?.scrollTop ?? -1,
        inner: document.querySelector("[aria-label='Feed details']")?.scrollTop ?? -1,
      }));
      expect(after).toEqual({ outer: outerAt, inner: 50 });

      // A landmark inside the panels carries its scroll ancestors, innermost first.
      const nested = checkpoint.landmarks.find((landmark) =>
        landmark.containers.some((container) => container.selector.includes("Feed details")),
      );
      expect(nested, JSON.stringify(checkpoint.landmarks.map((l) => l.target.name))).toBeDefined();
      expect(nested!.containers[0]?.selector).toContain("Feed details");
      expect(nested!.containers.at(-1)?.selector).toContain("Activity feed");
      // Container-relative bounds hold the placement inside the frame, not an offset.
      expect(Math.abs(nested!.containers[0]!.bounds.y)).toBeLessThan(400);
    });

    test("restores both scroll levels together without replaying an offset", async () => {
      const { page, session } = await dashboard();

      await page.getByRole("heading", { name: "Recent activity" }).scrollIntoViewIfNeeded();
      const inner = page.locator("[aria-label='Feed details']");
      await inner.scrollIntoViewIfNeeded();
      await expect(page.getByRole("link", { name: "Detail 1 of 8" })).toBeVisible();
      await inner.evaluate((node) => {
        node.scrollTop = 50;
      });

      const checkpoint = await session.captureCheckpoint(page, { caption: "the feed" });
      const recorded = await page.evaluate(() => ({
        page: window.scrollY,
        outer: document.querySelector("[aria-label='Activity feed']")?.scrollTop ?? -1,
        inner: document.querySelector("[aria-label='Feed details']")?.scrollTop ?? -1,
      }));
      expect(recorded.inner).toBeGreaterThan(0);

      // Reset every scroller, then let replay rebuild the view.
      await page.goto(`${target.url}/dashboard`);
      await page.getByRole("heading", { name: "Recent activity" }).waitFor();
      await page.evaluate(() => window.scrollTo(0, 0));
      const reset = await page.evaluate(() => ({
        outer: document.querySelector("[aria-label='Activity feed']")?.scrollTop ?? -1,
        inner: document.querySelector("[aria-label='Feed details']")?.scrollTop ?? -1,
      }));
      expect(reset).toEqual({ outer: 0, inner: 0 });

      const required: ScreenshotCheckpoint = {
        ...checkpoint,
        required: [{ role: "heading", name: "Recent activity" }],
      };
      const outcome = await restoreAndCapture(page, required, {
        path: join(root, "nested.png"),
        echoes: [],
      });

      expect(outcome.status, outcome.detail ?? "").not.toBe("failed");

      const restored = await page.evaluate(() => ({
        page: window.scrollY,
        outer: document.querySelector("[aria-label='Activity feed']")?.scrollTop ?? -1,
        inner: document.querySelector("[aria-label='Feed details']")?.scrollTop ?? -1,
      }));

      // Both nested levels moved back, and the heading is in the captured frame.
      expect(restored.inner).toBeGreaterThan(0);
      expect(restored.outer).toBeGreaterThan(0);
      const heading = await page.getByRole("heading", { name: "Recent activity" }).boundingBox();
      const viewport = await page.evaluate(() => window.innerHeight);
      expect(heading!.y).toBeGreaterThanOrEqual(0);
      expect(heading!.y + heading!.height).toBeLessThanOrEqual(viewport);
    });

    test("a panel that cannot scroll is left alone", async () => {
      const { page, session } = await dashboard();
      const checkpoint = await session.captureCheckpoint(page, { caption: "the dashboard" });

      // Make the inner panel short enough that it no longer scrolls.
      await page.locator("[aria-label='Feed details']").evaluate((node) => {
        (node as HTMLElement).style.maxHeight = "2000px";
      });

      const outcome = await restoreAndCapture(page, checkpoint, {
        path: join(root, "noscroll.png"),
        echoes: [],
      });

      expect(outcome.status).not.toBe("failed");
      expect(
        await page.locator("[aria-label='Feed details']").evaluate((node) => node.scrollTop),
      ).toBe(0);
    });
  });
}
