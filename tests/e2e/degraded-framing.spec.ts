import { expect, test } from "@playwright/test";
import { restoreAndCapture } from "@atomy/backend";
import type { Landmark, ScreenshotCheckpoint } from "@atomy/core";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PRACTICE_ACCOUNT, PYSX_URL, VITE_URL } from "../support/practice.js";
import { openRecorderTarget, type RecorderHarness } from "../support/recorder.js";

const TARGETS = [
  { name: "PYSX", url: PYSX_URL },
  { name: "Vite React", url: VITE_URL },
] as const;

/** Four landmarks that all exist on the signed-in dashboard. */
const FOUR = ["Dashboard", "Overview", "Recent activity", "Refresh activity"] as const;

let harness: RecorderHarness;
let root: string;

test.beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "atomy-degraded-"));
});

test.afterEach(async () => {
  await harness?.stop();
  rmSync(root, { recursive: true, force: true });
});

for (const target of TARGETS) {
  test.describe(`${target.name} degraded framing (ST-9.6, AT-23)`, () => {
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

    /** A checkpoint whose four optional landmarks are the ones named above. */
    async function fourLandmarkCheckpoint(): Promise<ScreenshotCheckpoint> {
      const captured = await harness.session.captureCheckpoint(harness.page, {
        caption: "the dashboard",
      });
      const chosen: Landmark[] = FOUR.map((name) => {
        const found = captured.landmarks.find((landmark) => landmark.target.name === name);
        expect(found, `${name} should be a detected landmark`).toBeDefined();
        return { ...found!, fixed: false, removed: false, required: false };
      });
      return { ...captured, landmarks: chosen };
    }

    /** Hide the first `count` landmarks, so exactly 4 − count remain matchable. */
    async function hide(count: number): Promise<void> {
      const names = FOUR.slice(0, count);
      await harness.page.evaluate((hidden) => {
        for (const name of hidden) {
          for (const node of document.querySelectorAll("h1, h2, h3, button, a")) {
            if ((node.textContent ?? "").trim() === name) node.remove();
          }
        }
      }, names as unknown as string[]);
    }

    for (const [removed, remaining, status] of [
      [0, 4, "ok"],
      [1, 3, "ok"],
      [2, 2, "ok"],
      [3, 1, "changed"],
      [4, 0, "unavailable"],
    ] as const) {
      test(`reads ${remaining} of four as ${status}`, async () => {
        await dashboard();
        const checkpoint = await fourLandmarkCheckpoint();
        await hide(removed);

        const outcome = await restoreAndCapture(harness.page, checkpoint, {
          path: join(root, `remaining-${remaining}.png`),
          echoes: [],
        });

        expect(outcome.saved).toBe(4);
        expect(outcome.matched).toBe(remaining);
        expect(outcome.status).toBe(status);

        if (status === "changed") {
          // SHOT-04: a warning, with the count and the missing labels.
          expect(outcome.detail).toContain("Framing changed");
          expect(outcome.detail).toContain("1 of 4");
          expect(outcome.missing).toHaveLength(3);
          expect(outcome.path).not.toBeNull();
        }
        if (status === "unavailable") {
          expect(outcome.detail).toContain("Framing unavailable");
          expect(outcome.path).toBeNull();
        }
        if (status === "ok") {
          expect(outcome.detail).toBeNull();
          expect(outcome.path).not.toBeNull();
        }
      });
    }

    test("a warning never turns into a failure, and a missing required target always fails", async () => {
      await dashboard();
      const checkpoint = await fourLandmarkCheckpoint();

      // One of four: a warning, but the image is still written.
      await hide(3);
      const warned = await restoreAndCapture(harness.page, checkpoint, {
        path: join(root, "warned.png"),
        echoes: [],
      });
      expect(warned.status).toBe("changed");
      expect(existsSync(warned.path!)).toBe(true);

      // The same degraded frame, but now one landmark is required and gone.
      const withRequired: ScreenshotCheckpoint = {
        ...checkpoint,
        required: [{ role: "heading", name: "Dashboard" }],
      };
      const failed = await restoreAndCapture(harness.page, withRequired, {
        path: join(root, "required.png"),
        echoes: [],
      });
      expect(failed.status).toBe("failed");
      expect(failed.detail).toContain("Dashboard");
      expect(failed.path).toBeNull();
      expect(existsSync(join(root, "required.png"))).toBe(false);
    });
  });
}
