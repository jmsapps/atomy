import { expect, test } from "@playwright/test";
import { bridgeFor, captureViewport } from "@atomy/backend";
import { mkdtempSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PRACTICE_ACCOUNT, VITE_URL } from "../support/practice.js";
import { openRecorderTarget, type RecorderHarness } from "../support/recorder.js";

const TARGETS = [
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

    test("previews the screen without moving the page", async () => {
      const { page, session } = await signedIn();
      await session.start(page);

      await page.evaluate(() => window.scrollTo(0, 120));
      const feed = page.getByRole("region", { name: "Activity feed" });
      await feed.evaluate((node) => {
        node.scrollTop = 40;
      });
      const positions = () =>
        page.evaluate(() => ({
          page: window.scrollY,
          feed: document.querySelector("[aria-label='Activity feed']")?.scrollTop ?? -1,
        }));
      const before = await positions();
      const steps = session.steps().length;

      const preview = await session.preview(page, 1, { area: "viewport" });

      expect(await positions()).toEqual(before);
      expect(readFileSync(preview).byteLength).toBeGreaterThan(1000);
      expect(session.steps()).toHaveLength(steps);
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

      await captureViewport(page, {
        path: join(root, "login.png"),
        echoes: [PRACTICE_ACCOUNT.email, PRACTICE_ACCOUNT.password],
      });

      expect(await page.locator("[data-atomy-highlight]").isVisible()).toBe(false);
      // The temporary mask markers are removed from the page afterwards.
      expect(await page.locator("[data-atomy-mask]").count()).toBe(0);
    });

    test("masks a leaf echo of a bound value, and suppresses one it cannot mask (MVP-12)", async () => {
      const { page } = await signedIn();

      // A value echoed into a leaf is masked by locator, so the capture is safe.
      await captureViewport(page, {
        path: join(root, "masked-echo.png"),
        echoes: [PRACTICE_ACCOUNT.email],
      });
      expect(existsSync(join(root, "masked-echo.png"))).toBe(true);

      // OPS-01 / MVP-12: the same value split across an element that has children
      // of its own cannot be masked without hiding unrelated content, so the
      // capture is suppressed rather than written.
      await page.goto(`${target.url}/dashboard?splitAccountEcho=yes`);
      await page.locator("#account-echo").waitFor();

      await expect(
        captureViewport(page, {
          path: join(root, "unmaskable.png"),
          echoes: [PRACTICE_ACCOUNT.password],
        }),
      ).rejects.toThrow(/could not be hidden from the picture/);
      expect(existsSync(join(root, "unmaskable.png"))).toBe(false);
      // The markers it did place are cleaned up either way.
      expect(await page.locator("[data-atomy-mask]").count()).toBe(0);
    });

    test("restores the prior mode after a capture and after a failure", async () => {
      const { page, session } = await signedIn();
      await session.start(page);
      expect(session.mode).toBe("recording");

      await session.preview(page, 1, { area: "viewport" });
      expect(session.mode).toBe("recording");
      expect(await bridgeFor(page)!.call("__atomySetMode", "record")).toBe("record");

      // A suppressed capture must not leave the session in another mode.
      session.setArtifactsRoot("/dev/null/not-a-directory");
      await expect(session.preview(page, 2, { area: "viewport" })).rejects.toThrow();
      expect(session.mode).toBe("recording");
    });
  });
}
