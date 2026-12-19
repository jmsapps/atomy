import { expect, test } from "@playwright/test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { composeAgainstPage, restoreAndCapture } from "@atomy/backend";
import { defaultCheckpoint, type ScreenshotCheckpoint } from "@atomy/core";
import { PRACTICE_ACCOUNT, VITE_URL } from "../support/practice.js";
import { openRecorderTarget, type RecorderHarness } from "../support/recorder.js";

let harness: RecorderHarness;
let root: string;

/** PNG dimensions, read straight out of the IHDR chunk. */
function pngSize(file: string): { width: number; height: number } {
  const bytes = readFileSync(file);
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

function checkpoint(over: Partial<ScreenshotCheckpoint>): ScreenshotCheckpoint {
  return {
    ...defaultCheckpoint("shot-1", "the dashboard"),
    viewport: { width: 1280, height: 720 },
    recordedScroll: { x: 0, y: 0 },
    landmarks: [],
    ...over,
  } as ScreenshotCheckpoint;
}

async function dashboard(): Promise<RecorderHarness> {
  harness = await openRecorderTarget(`${VITE_URL}/login`);
  harness.session.setArtifactsRoot(join(root, "previews"));
  const page = harness.page;
  await page.getByLabel("Email", { exact: true }).fill(PRACTICE_ACCOUNT.email);
  await page.getByLabel("Password", { exact: true }).fill(PRACTICE_ACCOUNT.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.getByRole("heading", { name: "Recent activity" }).waitFor();
  return harness;
}

test.beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "atomy-custom-"));
});

test.afterEach(async () => {
  await harness?.stop();
  rmSync(root, { recursive: true, force: true });
});

test("Custom frames both required targets when they fit (ST-16.1, AT-08)", async () => {
  await dashboard();
  const outcome = await restoreAndCapture(
    harness.page,
    checkpoint({
      framing: "custom",
      scope: "viewport",
      required: [
        { role: "heading", name: "Overview" },
        { role: "heading", name: "Recent activity" },
      ],
      paddingPx: 16,
      alignment: "centered",
    }),
    { path: join(root, "both.png"), echoes: [] },
  );

  expect(outcome.status).toBe("ok");
  expect(existsSync(outcome.path!)).toBe(true);

  // Both targets really are inside the frame that was captured.
  const composed = await composeAgainstPage(
    harness.page,
    checkpoint({
      framing: "custom",
      scope: "viewport",
      required: [
        { role: "heading", name: "Overview" },
        { role: "heading", name: "Recent activity" },
      ],
      paddingPx: 16,
    }),
  );
  expect(composed.problem).toBeNull();
});

test("Custom reports impossible fit rather than splitting the frame (AT-08)", async () => {
  await dashboard();
  // Push the two targets farther apart than the viewport can hold.
  await harness.page.evaluate(() => {
    const overview = [...document.querySelectorAll("h2")].find(
      (node) => node.textContent?.trim() === "Overview",
    )!;
    (overview.parentElement as HTMLElement).style.marginBottom = "1400px";
  });

  const outcome = await restoreAndCapture(
    harness.page,
    checkpoint({
      framing: "custom",
      scope: "viewport",
      required: [
        { role: "heading", name: "Overview" },
        { role: "heading", name: "Recent activity" },
      ],
    }),
    { path: join(root, "apart.png"), echoes: [] },
  );

  expect(outcome.status).toBe("failed");
  expect(outcome.detail).toContain("cannot fit in one frame");
  expect(outcome.detail).toContain("requested");
  // SHOT-04: no image stands in for a failed single-frame constraint.
  expect(outcome.path).toBeNull();
  expect(existsSync(join(root, "apart.png"))).toBe(false);
});

test("Custom reports an obstruction instead of hiding it (AT-08, FW-05)", async () => {
  await dashboard();
  // A sticky banner covers the heading the checkpoint requires.
  await harness.page.evaluate(() => {
    const banner = document.createElement("div");
    banner.setAttribute("aria-label", "Release notice");
    banner.textContent = "Release notice";
    banner.style.cssText =
      "position:fixed;top:0;left:0;height:260px;width:100%;background:#fff;z-index:99";
    document.body.prepend(banner);
  });

  const outcome = await restoreAndCapture(
    harness.page,
    checkpoint({
      framing: "custom",
      scope: "viewport",
      required: [{ role: "heading", name: "Dashboard" }],
    }),
    { path: join(root, "covered.png"), echoes: [] },
  );

  expect(outcome.status).toBe("failed");
  expect(outcome.detail).toContain("covered by");
  expect(outcome.detail).toContain("Release notice");
  expect(outcome.path).toBeNull();
});

test("the page is usable and unchanged after a failed preview (FW-05)", async () => {
  await dashboard();
  const before = await harness.page.evaluate(() => ({
    scrollY: window.scrollY,
    height: document.documentElement.scrollHeight,
  }));

  await restoreAndCapture(
    harness.page,
    checkpoint({
      framing: "custom",
      scope: "region",
      required: [{ role: "heading", name: "No Such Heading" }],
    }),
    { path: join(root, "missing.png"), echoes: [] },
  );

  // The application is exactly as it was, and still responds.
  expect(await harness.page.evaluate(() => ({
    scrollY: window.scrollY,
    height: document.documentElement.scrollHeight,
  }))).toEqual(before);
  await harness.page.getByRole("button", { name: "Customers" }).click();
  await expect(harness.page.getByRole("heading", { name: "Customers" })).toBeVisible();
});

test("an element scope crops to the element and its padding (ST-16.2)", async () => {
  await dashboard();
  const outcome = await restoreAndCapture(
    harness.page,
    checkpoint({
      framing: "custom",
      scope: "element",
      anchor: { role: "heading", name: "Overview" },
      paddingPx: 16,
    }),
    { path: join(root, "element.png"), echoes: [] },
  );

  expect(outcome.status).toBe("ok");
  const composed = await composeAgainstPage(
    harness.page,
    checkpoint({ framing: "custom", scope: "element", anchor: { role: "heading", name: "Overview" }, paddingPx: 16 }),
  );
  const size = pngSize(outcome.path!);
  // The real image is the composed crop, not the viewport.
  expect(size.width).toBe(Math.round(composed.crop!.width));
  expect(size.height).toBe(Math.round(composed.crop!.height));
  expect(size.height).toBeLessThan(720);
});

test("a region scope unions the required targets with one padding (ST-16.2)", async () => {
  await dashboard();
  const settings = {
    framing: "custom" as const,
    scope: "region" as const,
    required: [
      { role: "heading", name: "Overview" },
      { role: "heading", name: "Recent activity" },
    ],
    paddingPx: 16,
  };

  const composed = await composeAgainstPage(harness.page, checkpoint(settings));
  const outcome = await restoreAndCapture(harness.page, checkpoint(settings), {
    path: join(root, "region.png"),
    echoes: [],
  });

  expect(outcome.status).toBe("ok");
  const size = pngSize(outcome.path!);
  expect(size.width).toBe(Math.round(composed.crop!.width));
  expect(size.height).toBe(Math.round(composed.crop!.height));
});

test("a full page capture is taller than the viewport (ST-16.3)", async () => {
  await dashboard();
  const outcome = await restoreAndCapture(
    harness.page,
    checkpoint({ framing: "custom", scope: "fullPage" }),
    { path: join(root, "full.png"), echoes: [] },
  );

  expect(outcome.status).toBe("ok");
  const document_ = await harness.page.evaluate(() => document.documentElement.scrollHeight);
  expect(pngSize(outcome.path!).height).toBe(document_);
});

test("initial visibility fails without moving the page, and evidence may scroll (AT-10)", async () => {
  await dashboard();
  await harness.page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" as ScrollBehavior }));
  // Put a control far below the fold.
  await harness.page.evaluate(() => {
    const marker = document.createElement("button");
    marker.textContent = "Far below";
    marker.style.cssText = "margin-top:2000px";
    document.body.append(marker);
  });

  const before = await harness.page.evaluate(() => window.scrollY);
  const strict = await restoreAndCapture(
    harness.page,
    checkpoint({
      framing: "custom",
      scope: "viewport",
      required: [{ role: "button", name: "Far below" }],
      mustAlreadyBeInFrame: true,
    }),
    { path: join(root, "strict.png"), echoes: [] },
  );

  expect(strict.status).toBe("failed");
  expect(strict.detail).toContain("forbids scrolling");
  expect(strict.path).toBeNull();
  // AT-10: the page did not move.
  expect(await harness.page.evaluate(() => window.scrollY)).toBe(before);

  // A separate evidence checkpoint may scroll to the same control.
  const evidence = await restoreAndCapture(
    harness.page,
    checkpoint({
      framing: "custom",
      scope: "viewport",
      required: [{ role: "button", name: "Far below" }],
    }),
    { path: join(root, "evidence.png"), echoes: [] },
  );
  expect(evidence.status).toBe("ok");
  expect(existsSync(evidence.path!)).toBe(true);
  expect(await harness.page.evaluate(() => window.scrollY)).toBeGreaterThan(before);
});
