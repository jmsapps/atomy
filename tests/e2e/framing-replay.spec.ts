import { expect, test } from "@playwright/test";
import { freezePlan, type CaseDefinition, type ScreenshotCheckpoint } from "@atomy/core";
import { restoreAndCapture, runCase } from "@atomy/backend";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Page } from "playwright";
import { PRACTICE_ACCOUNT, PYSX_URL, VITE_URL } from "../support/practice.js";
import { openRecorderTarget, type RecorderHarness } from "../support/recorder.js";
import { loginCase } from "../support/cases.js";

const TARGETS = [
  { name: "PYSX", url: PYSX_URL },
  { name: "Vite React", url: VITE_URL },
] as const;

const CREDENTIALS = {
  username: PRACTICE_ACCOUNT.email,
  password: PRACTICE_ACCOUNT.password,
} as const;

let harness: RecorderHarness;
let root: string;

test.beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "atomy-framing-"));
});

test.afterEach(async () => {
  await harness?.stop();
  rmSync(root, { recursive: true, force: true });
});

/**
 * Set the practice variation through the target's own page. The Vite target keeps its
 * variations in that browser's storage, so a separate browser would not see them.
 */
async function setSpacing(page: Page, targetUrl: string, pixels: number): Promise<void> {
  await page.goto(`${targetUrl}/fixtures`);
  const field = page.getByLabel("Extra spacing above the heading (px)");
  await field.fill(String(pixels));
  await field.blur();
  await expect(field).toHaveValue(String(pixels));
  await page.waitForTimeout(400);
}

for (const target of TARGETS) {
  test.describe(`${target.name} restoring placement (ST-9.4)`, () => {
    async function dashboard(): Promise<RecorderHarness> {
      harness = await openRecorderTarget(`${target.url}/login`);
      harness.session.setArtifactsRoot(join(root, "previews"));
      harness.session.setCredentials(CREDENTIALS);
      const page = harness.page;
      await page.getByLabel("Email", { exact: true }).fill(PRACTICE_ACCOUNT.email);
      await page.getByLabel("Password", { exact: true }).fill(PRACTICE_ACCOUNT.password);
      await page.getByRole("button", { name: "Sign in" }).click();
      await page.getByRole("heading", { name: "Recent activity" }).waitFor();
      return harness;
    }

    test("re-frames the intended group after content shifts by 600 px", async () => {
      const { page, session } = await dashboard();
      // Record the checkpoint with the heading in view.
      await page.getByRole("heading", { name: "Recent activity" }).scrollIntoViewIfNeeded();
      const checkpoint = await session.captureCheckpoint(page, { caption: "the activity panel" });
      const required: ScreenshotCheckpoint = {
        ...checkpoint,
        required: [{ role: "heading", name: "Recent activity" }],
      };
      const recordedAt = await page.evaluate(() => window.scrollY);

      // Shift the page content down and reload the target.
      await setSpacing(page, target.url, 600);
      await page.goto(`${target.url}/dashboard`);
      await page.getByRole("heading", { name: "Recent activity" }).waitFor();
      await page.evaluate(() => window.scrollTo(0, 0));

      const outcome = await restoreAndCapture(page, required, {
        path: join(root, "reframed.png"),
        echoes: [PRACTICE_ACCOUNT.email, PRACTICE_ACCOUNT.password],
      });

      expect(outcome.status, outcome.detail ?? "").not.toBe("failed");
      expect(outcome.path).not.toBeNull();
      expect(existsSync(outcome.path!)).toBe(true);

      // The required heading really is inside the captured frame.
      const box = await page.getByRole("heading", { name: "Recent activity" }).boundingBox();
      const viewport = await page.evaluate(() => window.innerHeight);
      expect(box!.y).toBeGreaterThanOrEqual(0);
      expect(box!.y + box!.height).toBeLessThanOrEqual(viewport);

      // It got there by measuring, not by replaying the recorded offset.
      expect(outcome.scrolledTo.y).not.toBe(recordedAt);
      expect(outcome.scrolledTo.y).toBeGreaterThan(0);

      await setSpacing(page, target.url, 0);
    });

    test("reports Framing unavailable when no candidate remains", async () => {
      const { page, session } = await dashboard();
      const checkpoint = await session.captureCheckpoint(page, { caption: "the dashboard" });

      // A checkpoint whose landmarks exist nowhere on the page.
      const orphaned: ScreenshotCheckpoint = {
        ...checkpoint,
        landmarks: checkpoint.landmarks.map((landmark, index) => ({
          ...landmark,
          target: { role: "heading", name: `Nothing ${index}` },
          fixed: false,
          removed: false,
        })),
      };

      const outcome = await restoreAndCapture(page, orphaned, {
        path: join(root, "unavailable.png"),
        echoes: [],
      });

      expect(outcome.status).toBe("unavailable");
      expect(outcome.detail).toContain("Framing unavailable");
      expect(outcome.path).toBeNull();
      expect(existsSync(join(root, "unavailable.png"))).toBe(false);
    });

    test("initial-visibility mode never scrolls the page", async () => {
      const { page, session } = await dashboard();
      await page.evaluate(() => window.scrollTo(0, 0));
      const checkpoint = await session.captureCheckpoint(page, { caption: "the top" });

      // Require something far below, with scrolling forbidden.
      const strict: ScreenshotCheckpoint = {
        ...checkpoint,
        mustAlreadyBeInFrame: true,
        required: [{ role: "heading", name: "Recent activity" }],
      };
      await page.evaluate(() => window.scrollTo(0, 0));
      const before = await page.evaluate(() => window.scrollY);

      const outcome = await restoreAndCapture(page, strict, {
        path: join(root, "strict.png"),
        echoes: [],
      });

      const after = await page.evaluate(() => window.scrollY);
      expect(after).toBe(before);
      if (outcome.status === "failed") {
        expect(outcome.detail).toContain("forbids scrolling");
        expect(outcome.path).toBeNull();
      }
    });

    test("a missing required target fails rather than capturing anyway", async () => {
      const { page, session } = await dashboard();
      const checkpoint = await session.captureCheckpoint(page, { caption: "the dashboard" });
      const impossible: ScreenshotCheckpoint = {
        ...checkpoint,
        required: [{ role: "heading", name: "No Such Heading" }],
      };

      const outcome = await restoreAndCapture(page, impossible, {
        path: join(root, "missing.png"),
        echoes: [],
      });

      expect(outcome.status).toBe("failed");
      expect(outcome.detail).toContain("No Such Heading");
      expect(outcome.path).toBeNull();
      expect(existsSync(join(root, "missing.png"))).toBe(false);
    });

    test("a run records the checkpoint result with its framing detail", async () => {
      const { page, session } = await dashboard();
      await page.getByRole("heading", { name: "Recent activity" }).scrollIntoViewIfNeeded();
      const checkpoint = await session.captureCheckpoint(page, { caption: "the activity panel" });

      const base = loginCase();
      const withShot: CaseDefinition = {
        ...base,
        sections: [
          ...base.sections,
          {
            id: "evidence",
            name: "Evidence",
            steps: [{ id: "shot", kind: "screenshot", enabled: true, caption: "the activity panel", checkpoint }],
          },
        ],
      };

      const record = await runCase(freezePlan(withShot, { baseUrl: target.url }), {
        credentials: CREDENTIALS,
        headless: true,
        timeoutMs: 8000,
        artifactsRoot: join(root, "runs"),
      });

      const shot = record.steps.find((step) => step.stepId === "shot");
      expect(shot).toBeDefined();
      expect(shot!.observed).toMatch(/\d+ of \d+ in frame/);
      // Evidence alone cannot carry a pass, but it did not fail either.
      expect(shot!.status).toBe("passed");
      expect(record.outcome, record.reason ?? "").toBe("passed");
    });
  });
}
