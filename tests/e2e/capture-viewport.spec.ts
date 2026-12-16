import { expect, test } from "@playwright/test";
import { CaptureSuppressed, captureViewport } from "@atomy/backend";
import { mkdtempSync, readFileSync, rmSync, existsSync } from "node:fs";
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
  root = mkdtempSync(join(tmpdir(), "atomy-shots-"));
});

test.afterEach(async () => {
  await harness?.stop();
  rmSync(root, { recursive: true, force: true });
});

for (const target of TARGETS) {
  test.describe(`${target.name} safe viewport capture (ST-9.1)`, () => {
    async function signedIn(): Promise<RecorderHarness> {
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
      await page.getByRole("heading", { name: "Dashboard" }).waitFor();
      await page.getByRole("heading", { name: "Recent activity" }).waitFor();
      return harness;
    }

    test("captures one checkpoint without moving the page", async () => {
      const { page, session } = await signedIn();
      await session.start(page);

      // Put both scrollers somewhere deliberate.
      await page.evaluate(() => window.scrollTo(0, 120));
      const feed = page.getByRole("region", { name: "Activity feed" });
      await feed.evaluate((node) => {
        node.scrollTop = 40;
      });
      const before = await page.evaluate(() => ({
        page: window.scrollY,
        feed: document.querySelector("[aria-label='Activity feed']")?.scrollTop ?? -1,
      }));

      const checkpoint = await session.captureCheckpoint(page, { caption: "the dashboard" });

      // SHOT-01: one checkpoint, and nothing moved.
      const shots = session.steps().filter((entry) => entry.step.kind === "screenshot");
      expect(shots).toHaveLength(1);
      const after = await page.evaluate(() => ({
        page: window.scrollY,
        feed: document.querySelector("[aria-label='Activity feed']")?.scrollTop ?? -1,
      }));
      expect(after).toEqual(before);

      // The preview is written locally and is not part of the step.
      const preview = session.previewFor(checkpoint.id);
      expect(preview).toBeDefined();
      expect(existsSync(preview!)).toBe(true);
      expect(readFileSync(preview!).byteLength).toBeGreaterThan(1000);
      expect(JSON.stringify(shots[0]!.step)).not.toContain(preview!);

      // The recorded scroll is kept for diagnostics only.
      expect(checkpoint.recordedScroll.y).toBe(before.page);
      expect(checkpoint.viewport.width).toBeGreaterThan(0);
    });

    test("masks the credential control and never captures a highlight", async () => {
      harness = await openRecorderTarget(`${target.url}/login`);
      harness.session.setArtifactsRoot(join(root, "previews"));
      harness.session.setCredentials({
        username: PRACTICE_ACCOUNT.email,
        password: PRACTICE_ACCOUNT.password,
      });
      const page = harness.page;
      await page.getByLabel("Password", { exact: true }).fill(PRACTICE_ACCOUNT.password);

      // Leave a highlight on screen, as inspection would.
      await harness.session.inspect(page);
      await page.getByRole("button", { name: "Sign in" }).hover();
      await expect(page.locator("[data-atomy-highlight]")).toBeVisible();

      const result = await captureViewport(page, {
        path: join(root, "login.png"),
        echoes: [PRACTICE_ACCOUNT.email, PRACTICE_ACCOUNT.password],
      });

      // The password control is masked, and no landmark carries a credential.
      expect(result.survey.maskSelectors).toContain("[data-atomy-mask]");
      expect(JSON.stringify(result.survey.landmarks)).not.toContain(PRACTICE_ACCOUNT.password);
      expect(JSON.stringify(result.survey.landmarks)).not.toContain(PRACTICE_ACCOUNT.email);

      // The highlight was suspended before the capture, so it is not a landmark.
      expect(
        result.survey.landmarks.some((landmark) => landmark.target.name?.includes("atomy")),
      ).toBe(false);
      expect(await page.locator("[data-atomy-highlight]").isVisible()).toBe(false);
      // The temporary mask markers are removed from the page afterwards.
      expect(await page.locator("[data-atomy-mask]").count()).toBe(0);
    });

    test("suppresses the capture when a required mask is missing", async () => {
      const { page } = await signedIn();

      await expect(
        captureViewport(page, {
          path: join(root, "unsafe.png"),
          echoes: [],
          requiredMasks: [{ name: "No Such Element" }],
        }),
      ).rejects.toBeInstanceOf(CaptureSuppressed);

      // Nothing unsafe was written.
      expect(existsSync(join(root, "unsafe.png"))).toBe(false);
    });

    test("restores the prior mode after a capture and after a failure", async () => {
      const { page, session } = await signedIn();
      await session.start(page);
      expect(session.mode).toBe("recording");

      await session.captureCheckpoint(page, { caption: "first" });
      expect(session.mode).toBe("recording");
      expect(await page.evaluate(() => window.__atomySetMode?.("record"))).toBe("record");

      // A suppressed capture must not leave the session in another mode.
      session.setArtifactsRoot("/dev/null/not-a-directory");
      await session.captureCheckpoint(page, { caption: "second" }).catch(() => undefined);
      expect(session.mode).toBe("recording");
    });

    test("collects bounded, uniquely locatable landmarks from the visible frame", async () => {
      const { page, session } = await signedIn();
      const checkpoint = await session.captureCheckpoint(page, { caption: "the dashboard" });

      expect(checkpoint.landmarks.length).toBeGreaterThan(2);
      expect(checkpoint.landmarks.length).toBeLessThanOrEqual(20);

      // Every landmark is unique by role and name.
      const keys = checkpoint.landmarks.map(
        (landmark) => `${landmark.target.role}|${landmark.target.name}`,
      );
      expect(new Set(keys).size).toBe(keys.length);

      // The fixed practice banner is marked, so it cannot establish a scroll position.
      const banner = checkpoint.landmarks.find((landmark) =>
        (landmark.target.name ?? "").includes("Practice environment"),
      );
      if (banner !== undefined) expect(banner.fixed).toBe(true);

      // The activity heading sits inside no scroller; a feed line sits inside one.
      const heading = checkpoint.landmarks.find(
        (landmark) => landmark.target.name === "Recent activity",
      );
      expect(heading).toBeDefined();
      expect(heading!.fixed).toBe(false);
    });
  });
}
