import { expect, test } from "@playwright/test";
import { BrowserService } from "@atomy/backend";
import { createServer } from "node:http";
import { startEditor, type RunningEditor } from "../support/editor.js";
import { freePort } from "../support/ports.js";
import "../support/chrome-types.js";
import { ALT_VITE_URL, VITE_URL } from "../support/practice.js";

test.describe("target lifecycle", () => {
  let editor: RunningEditor;

  test.afterEach(async () => {
    await editor?.stop();
  });

  test("keeps unsaved setup input when the destination is invalid (FW-08)", async ({ page }) => {
    editor = await startEditor();
    await page.goto(editor.url);

    const field = page.getByLabel("Target URL");
    for (const invalid of ["127.0.0.1:5174", "file:///etc/passwd", "javascript:alert(1)"]) {
      await field.fill(invalid);
      await page.getByRole("button", { name: "Open browser" }).click();

      const alert = page.getByRole("alert");
      await expect(alert).toBeVisible();
      await expect(alert).not.toHaveText("");
      await expect(field).toHaveValue(invalid);
      await expect(page.getByText("No target open", { exact: true })).toBeVisible();
    }
  });

  test("keeps unsaved setup input when the destination is unreachable (FW-08)", async ({ page }) => {
    editor = await startEditor();
    await page.goto(editor.url);

    const unreachable = "http://127.0.0.1:9/never-listening";
    const field = page.getByLabel("Target URL");
    await field.fill(unreachable);
    await page.getByRole("button", { name: "Open browser" }).click();

    await expect(page.getByRole("alert")).toContainText("Could not open");
    await expect(field).toHaveValue(unreachable);
    await expect(page.getByText("The target could not be opened", { exact: true })).toBeVisible();

    // The draft survives, so a correction is one edit away.
    await field.fill(`${VITE_URL}/login`);
    await page.getByRole("button", { name: "Open browser" }).click();
    await expect(page.getByText("Target open", { exact: true })).toBeVisible();
  });

  test("prefills --url without opening anything, then opens on request (FW-08)", async ({ page }) => {
    editor = await startEditor({ prefillUrl: `${VITE_URL}/login` });
    await page.goto(editor.url);

    await expect(page.getByLabel("Target URL")).toHaveValue(`${VITE_URL}/login`);
    // Prefilling is not opening: no window exists until QA asks for one.
    await expect(page.getByText("No target open", { exact: true })).toBeVisible();
    expect(editor.controller.page).toBeNull();

    await page.getByRole("button", { name: "Open browser" }).click();
    await expect(page.getByText("Target open", { exact: true })).toBeVisible();
    expect(editor.controller.page).not.toBeNull();
  });

  test("opens two separate windows and records nothing (FW-01)", async ({ page }) => {
    editor = await startEditor();
    await page.goto(editor.url);
    await page.getByLabel("Target URL").fill(`${VITE_URL}/login`);
    await page.getByRole("button", { name: "Open browser" }).click();
    await expect(page.getByText("Target open", { exact: true })).toBeVisible();

    const target = editor.controller.page;
    expect(target).not.toBeNull();

    // Two windows: the editor page and the target page are different documents.
    expect(new URL(target!.url()).origin).toBe(VITE_URL);
    expect(page.url()).toContain(`127.0.0.1:${editor.port}`);

    // REC-01 replaces the POC's bare target: the compact strip is mounted on an
    // approved page from the moment it opens. What has not changed is that opening
    // records nothing, and that the strip is Atomy's, not the application's.
    const injected = await target!.evaluate(() => ({
      applicationMarkup: document.querySelectorAll("[id^='atomy'],[class*='atomy'],atomy-panel")
        .length,
      hosts: document.querySelectorAll("[data-atomy-ui]").length,
      reachable: document.querySelector("[data-atomy-ui]")?.shadowRoot ?? null,
      initScripts: typeof (window as unknown as Record<string, unknown>)["__atomyRecorder"],
      bindings: typeof (window as unknown as Record<string, unknown>)["__atomyBinding"],
    }));
    expect(injected.applicationMarkup).toBe(0);
    expect(injected.hosts).toBe(1);
    // The shadow root is closed, so page script cannot reach into the strip.
    expect(injected.reachable).toBeNull();
    expect(injected.initScripts).toBe("undefined");
    expect(injected.bindings).toBe("undefined");
    expect(editor.recorder.mode).toBe("idle");
    // Only the seeded start remains; nothing was captured from the page.
    expect(editor.recorder.steps().every((entry) => entry.sequences.length === 0)).toBe(true);

    // The application still behaves normally and nothing is captured.
    await target!.getByRole("button", { name: "Show recovery options" }).click();
    await expect(target!.getByLabel("Recovery email")).toBeVisible();
    await expect(page.getByText("Target open", { exact: true })).toBeVisible();
  });

  test("closes the target and relaunches a different destination", async ({ page }) => {
    editor = await startEditor();
    await page.goto(editor.url);

    await page.getByLabel("Target URL").fill(`${ALT_VITE_URL}/login`);
    await page.getByRole("button", { name: "Open browser" }).click();
    await expect(page.getByText("Target open", { exact: true })).toBeVisible();
    await expect(page.getByText(`${ALT_VITE_URL}/login`)).toBeVisible();

    await page.getByRole("button", { name: "Close target" }).click();
    await expect(page.getByText("No target open", { exact: true })).toBeVisible();
    expect(editor.controller.page).toBeNull();

    await page.getByLabel("Target URL").fill(`${VITE_URL}/login`);
    await page.getByRole("button", { name: "Open browser" }).click();
    await expect(page.getByText("Target open", { exact: true })).toBeVisible();
    expect(new URL(editor.controller.page!.url()).origin).toBe(VITE_URL);
  });

  test("stops every owned service when the editor stops", async () => {
    editor = await startEditor();
    const port = editor.port;

    await editor.controller.openTarget(`${VITE_URL}/login`);
    expect(editor.controller.page).not.toBeNull();

    await editor.stop();

    expect(editor.controller.page).toBeNull();
    await expect(fetch(`http://127.0.0.1:${port}/session?token=${editor.token}`)).rejects.toThrow();
  });
});

test.describe("one recorder strip through navigation (ST-2.2)", () => {
  let editor: RunningEditor;

  test.afterEach(async () => {
    await editor?.stop();
  });

  async function openTarget(page: import("@playwright/test").Page): Promise<void> {
    editor = await startEditor();
    await page.goto(editor.url);
    await page.getByLabel("Target URL").fill(`${VITE_URL}/login`);
    await page.getByRole("button", { name: "Open browser" }).click();
    await expect(page.getByText("Target open", { exact: true })).toBeVisible();
  }

  const chromeState = async (target: import("@playwright/test").Page) =>
    target.evaluate(() => window.__atomyChromeState?.());

  test("keeps exactly one strip across a rerender and a document replacement", async ({ page }) => {
    await openTarget(page);
    const target = editor.controller.page!;

    expect(await chromeState(target)).toMatchObject({ mounted: true, hosts: 1, reachable: false });

    // A framework rerender that detaches the strip must not leave the page without
    // one, and must not produce a second.
    await target.evaluate(() => {
      document.querySelector("[data-atomy-ui]")?.remove();
    });
    await expect.poll(async () => (await chromeState(target))?.hosts).toBe(1);

    // An in-app route change keeps the same document.
    await target.getByRole("button", { name: "Sign in" }).click().catch(() => undefined);
    await expect.poll(async () => (await chromeState(target))?.hosts).toBe(1);

    // A full document replacement reinstalls the instrumentation from scratch.
    await target.goto(`${VITE_URL}/login`, { waitUntil: "domcontentloaded" });
    await expect.poll(async () => (await chromeState(target))?.hosts).toBe(1);
  });

  test("records one event per action after a remount, and nothing from the strip", async ({
    page,
  }) => {
    await openTarget(page);
    const target = editor.controller.page!;
    await editor.recorder.start(target);

    await target.evaluate(() => {
      document.querySelector("[data-atomy-ui]")?.remove();
    });
    await expect.poll(async () => (await chromeState(target))?.hosts).toBe(1);

    const before = editor.recorder.steps().length;
    await target.getByLabel("Email", { exact: true }).fill("qa@example.test");
    await target.getByRole("button", { name: "Sign in" }).click();

    await expect.poll(() => editor.recorder.steps().length).toBeGreaterThan(before);
    const afterApplication = editor.recorder.steps().length;

    // REC-01: using the strip is not an application interaction.
    await target.evaluate(() => {
      const host = document.querySelector("[data-atomy-ui]") as HTMLElement | null;
      host?.dispatchEvent(new MouseEvent("click", { bubbles: true, composed: true }));
    });
    expect(editor.recorder.steps()).toHaveLength(afterApplication);

    const recorded = JSON.stringify(editor.recorder.steps());
    expect(recorded).not.toContain("Atomy recorder");
    expect(recorded).not.toContain("Take Screenshot");
    expect(recorded).not.toContain("Save Step");

    await editor.recorder.cancel(target);
  });

  test("moves the strip to another edge without resizing the application", async ({ page }) => {
    await openTarget(page);
    const target = editor.controller.page!;

    const viewportBefore = await target.evaluate(() => ({
      width: document.documentElement.clientWidth,
      height: document.documentElement.clientHeight,
      bodyTop: document.body.getBoundingClientRect().top,
    }));
    expect((await chromeState(target))?.dock).toBe("top");

    await target.evaluate(() => window.__atomySetMode?.("idle"));
    await target.keyboard.press("Alt+Shift+A");
    const focused = await target.evaluate(() => document.activeElement?.getAttribute("data-atomy-ui"));
    expect(focused).toBe("");

    // Expand, then dock to the next edge, entirely by keyboard.
    await target.keyboard.press("Tab");
    await target.keyboard.press("Tab");
    await target.keyboard.press("Enter");
    await expect.poll(async () => (await chromeState(target))?.expanded).toBe(true);

    await target.evaluate(() => {
      const host = document.querySelector("[data-atomy-ui]");
      return host;
    });
    await target.keyboard.press("Tab");
    await target.keyboard.press("Tab");
    await target.keyboard.press("Enter");

    const viewportAfter = await target.evaluate(() => ({
      width: document.documentElement.clientWidth,
      height: document.documentElement.clientHeight,
      bodyTop: document.body.getBoundingClientRect().top,
    }));
    expect(viewportAfter).toEqual(viewportBefore);
  });

  test("takes the strip and its listeners down on cancel, then records again", async ({ page }) => {
    await openTarget(page);
    const target = editor.controller.page!;

    await editor.recorder.start(target);
    await target.getByLabel("Email", { exact: true }).fill("qa@example.test");
    // REC-02: a pending edit is flushed when focus leaves the control.
    await target.keyboard.press("Tab");
    await expect.poll(() => editor.recorder.steps().length).toBeGreaterThan(1);

    await editor.recorder.cancel(target);
    expect(editor.recorder.mode).toBe("idle");

    await target.evaluate(() => window.__atomyTeardown?.());
    expect(await target.evaluate(() => document.querySelectorAll("[data-atomy-ui]").length)).toBe(0);

    // With the observers gone, the application is untouched by Atomy.
    const quiet = editor.recorder.steps().length;
    await target.getByLabel("Email", { exact: true }).fill("ignored@example.test");
    await target.keyboard.press("Tab");
    expect(editor.recorder.steps()).toHaveLength(quiet);

    // A fresh document reinstalls one strip and recording works again.
    await target.goto(`${VITE_URL}/login`, { waitUntil: "domcontentloaded" });
    await expect.poll(async () => (await chromeState(target))?.hosts).toBe(1);

    await editor.recorder.start(target);
    const resumed = editor.recorder.steps().length;
    await target.getByRole("button", { name: "Sign in" }).click();
    await expect.poll(() => editor.recorder.steps().length).toBeGreaterThan(resumed);

    await editor.recorder.cancel(target);
  });

  test("keeps the strip out of captured evidence", async ({ page }) => {
    await openTarget(page);
    const target = editor.controller.page!;
    await editor.recorder.start(target);

    let visibleDuringCapture: boolean | undefined;
    await target.exposeFunction("__probeChrome", (visible: boolean) => {
      visibleDuringCapture = visible;
    });

    await editor.recorder.captureCheckpoint(target, { caption: "login" });

    // The strip is restored afterwards, and the capture path hid it first.
    await expect.poll(async () => (await chromeState(target))?.mounted).toBe(true);
    expect(
      await target.evaluate(
        () => (document.querySelector("[data-atomy-ui]") as HTMLElement | null)?.style.display,
      ),
    ).toBe("");
    expect(visibleDuringCapture).toBeUndefined();

    await editor.recorder.cancel(target);
  });
});

async function serveLogin(port: number): Promise<() => Promise<void>> {
  const server = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "text/html" }).end("<!doctype html><title>Practice</title><h1>Sign in</h1><button type=button>Continue</button>");
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
  return async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  };
}

test.describe("a refused connection (ST-22.5)", () => {
  let editor: RunningEditor;
  let stopServer: (() => Promise<void>) | undefined;

  test.afterEach(async () => {
    await editor?.stop();
    await stopServer?.();
    stopServer = undefined;
  });

  for (const { channel, name, installed } of [
    { channel: "chromium", name: "headed bundled Chromium", installed: true },
    { channel: "chrome", name: "headed Google Chrome", installed: new BrowserService().installations.some((entry) => entry.channel === "chrome" && entry.available) },
  ] as const) {
    test(`${name} explains the refusal and opens on retry`, async ({ page }) => {
      test.skip(!installed, `${name} is not installed`);
      const browsers = new BrowserService({ settings: { authoring: "headed", replay: "headless", channel } });
      editor = await startEditor({ browsers });
      const port = await freePort();
      const url = `http://127.0.0.1:${port}/login`;
      await page.goto(editor.url);
      await page.getByLabel("Case title").fill("Unsaved draft");
      await page.getByLabel("Target URL").fill(url);
      await page.getByRole("button", { name: "Open browser" }).click();

      const detail = page.locator("#target-detail");
      await expect(detail).toContainText(`Could not open ${url}. The connection was refused.`, { timeout: 20_000 });
      await expect(detail).toContainText("Check the address");
      await expect(detail).toContainText("start the application");
      await expect(detail).not.toContainText("net::");
      expect(editor.controller.page).toBeNull();
      expect(editor.recorder.mode).toBe("idle");
      await expect(page.getByRole("button", { name: "Record", exact: true })).toBeDisabled();

      stopServer = await serveLogin(port);
      await page.getByRole("button", { name: "Open browser" }).click();
      await expect(page.getByText("Target open", { exact: true })).toBeVisible({ timeout: 20_000 });
      await expect(detail).toHaveCount(0);
      await expect(page.getByLabel("Target URL")).toHaveValue(url);
      await expect(page.getByLabel("Case title")).toHaveValue("Unsaved draft");
      expect(editor.browsers.settings.channel).toBe(channel);

      const target = editor.controller.page!;
      expect(target.context().pages()).toHaveLength(1);
      expect(target.context().browser()!.contexts()).toHaveLength(1);
      await page.getByRole("button", { name: "Record", exact: true }).click();
      await expect.poll(() => editor.recorder.mode).toBe("recording");
      const before = editor.recorder.steps().length;
      await target.getByRole("button", { name: "Continue" }).click();
      await expect.poll(() => editor.recorder.steps().length).toBeGreaterThan(before);
      await page.getByRole("button", { name: "Finish", exact: true }).click();
    });
  }

  test("a browser chosen after the refusal is the one that opens", async ({ page }) => {
    const installed = new BrowserService();
    test.skip(!installed.installations.some((entry) => entry.channel === "chrome" && entry.available), "Google Chrome is not installed");
    editor = await startEditor();
    const port = await freePort();
    await page.goto(editor.url);
    await page.getByLabel("Target URL").fill(`http://127.0.0.1:${port}/login`);
    await page.getByRole("button", { name: "Open browser" }).click();
    await expect(page.getByText("The target could not be opened", { exact: true })).toBeVisible();

    const panel = page.getByRole("region", { name: "Browser" });
    await panel.getByLabel("Browser", { exact: true }).selectOption("chrome");
    await panel.getByLabel("Viewport width").fill("1024");
    await panel.getByRole("button", { name: "Use this browser" }).click();
    await expect.poll(() => editor.browsers.settings.channel).toBe("chrome");
    stopServer = await serveLogin(port);
    await page.getByRole("button", { name: "Open browser" }).click();
    await expect(page.getByText("Target open", { exact: true })).toBeVisible({ timeout: 20_000 });
    const chrome = editor.browsers.installations.find((entry) => entry.channel === "chrome");
    expect(editor.controller.page!.context().browser()!.version()).toBe(chrome!.build);
    expect(editor.controller.page!.viewportSize()?.width).toBe(1024);
  });

  test("a refused reopen ends the recording and keeps what it captured", async ({ page }) => {
    editor = await startEditor();
    const port = await freePort();
    const url = `http://127.0.0.1:${port}/login`;
    stopServer = await serveLogin(port);
    await page.goto(editor.url);
    await page.getByLabel("Target URL").fill(url);
    await page.getByRole("button", { name: "Open browser" }).click();
    await expect(page.getByText("Target open", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Record", exact: true }).click();
    await expect.poll(() => editor.recorder.mode).toBe("recording");
    const empty = editor.recorder.steps().length;
    await editor.controller.page!.getByRole("button", { name: "Continue" }).click();
    await expect.poll(() => editor.recorder.steps().length).toBeGreaterThan(empty);
    const captured = JSON.stringify(editor.recorder.steps());

    await stopServer();
    stopServer = undefined;
    await page.getByRole("button", { name: "Open browser" }).click();
    await expect(page.locator("#target-detail")).toContainText("The connection was refused.");
    expect(editor.recorder.mode).toBe("stopped");
    expect(JSON.stringify(editor.recorder.steps())).toBe(captured);
    await expect(page.getByRole("button", { name: "Pause", exact: true })).toBeDisabled();
    await expect(page.getByRole("alert")).toHaveText(`Could not open ${url}`);
    await page.getByRole("button", { name: "Discard", exact: true }).click();
    await expect(page.getByLabel("Recording kind")).toBeEnabled();
  });
});
