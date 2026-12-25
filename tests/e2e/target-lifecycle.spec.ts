import { expect, test, type Page } from "@playwright/test";
import { BrowserService, RecorderSession, TargetController, bridgeFor } from "@atomy/backend";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { saveStep, startEditor, type RunningEditor } from "../support/editor.js";
import {
  editCase,
  goBack,
  openBrowserAt,
  openProject,
  openTool,
  seedCase,
  visibleStep,
} from "../support/manager.js";
import { freePort } from "../support/ports.js";
import { ALT_VITE_URL, VITE_URL, signIn } from "../support/practice.js";

async function setProjectUrl(page: Page, url: string): Promise<void> {
  await openTool(page, "Project details");
  await page.getByLabel("Project URL").fill(url);
  await page.getByRole("button", { name: "Save details" }).click();
}

function openBrowser(page: Page): Promise<void> {
  return page.getByRole("button", { name: "Open browser", exact: true }).click();
}

test.describe("target lifecycle", () => {
  let editor: RunningEditor;

  test.afterEach(async () => {
    await editor?.stop();
  });

  test("keeps the typed destination when it is invalid (FW-08)", async ({ page }) => {
    editor = await startEditor();
    await openProject(page, editor);

    for (const invalid of ["127.0.0.1:5174", "file:///etc/passwd", "javascript:alert(1)"]) {
      await setProjectUrl(page, invalid);
      const alert = page.getByRole("alert");
      await expect(alert).toBeVisible();
      await expect(alert).not.toHaveText("");
      await expect(page.getByLabel("Project URL")).toHaveValue(invalid);
      expect(editor.store.listWorkspaces()[0]?.startUrl ?? null).toBeNull();
      expect(editor.controller.page).toBeNull();
      await goBack(page);
    }
  });

  test("keeps the destination when it is unreachable (FW-08)", async ({ page }) => {
    editor = await startEditor();
    await openProject(page, editor);

    const unreachable = "http://127.0.0.1:9/never-listening";
    await setProjectUrl(page, unreachable);
    await expect(page.getByText("Saved.", { exact: true })).toBeVisible();
    await goBack(page);
    await openBrowser(page);
    await expect(page.locator("#editor-error")).toContainText(`Could not open ${unreachable}`);
    expect(editor.controller.page).toBeNull();

    await openTool(page, "Project details");
    await expect(page.getByLabel("Project URL")).toHaveValue(unreachable);
    await goBack(page);
    await setProjectUrl(page, `${VITE_URL}/login`);
    await expect(page.getByText("Saved.", { exact: true })).toBeVisible();
    await goBack(page);
    await openBrowser(page);
    await expect.poll(() => editor.controller.page?.url()).toBe(`${VITE_URL}/login`);
    await expect(page.locator("#editor-error")).toHaveCount(0);
  });

  test("starts with --url without opening anything, then opens on request (FW-08)", async ({ page }) => {
    editor = await startEditor({ prefillUrl: `${VITE_URL}/login` });
    await openProject(page, editor);
    expect(editor.controller.page).toBeNull();

    await openBrowser(page);
    await expect.poll(() => editor.controller.page?.url()).toBe(`${VITE_URL}/login`);
  });

  test("opens two separate windows and records nothing (FW-01)", async ({ page }) => {
    editor = await startEditor();
    await openProject(page, editor);
    await openBrowserAt(page, editor, `${VITE_URL}/login`);

    const target = editor.controller.page;
    expect(target).not.toBeNull();

    // Two windows: the editor page and the target page are different documents.
    expect(new URL(target!.url()).origin).toBe(VITE_URL);
    expect(page.url()).toContain(`127.0.0.1:${editor.port}`);

    // REC-01 replaces the POC's bare target: the compact strip is shown on an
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
    expect(editor.recorder.steps().every((entry) => entry.sequences.length === 0)).toBe(true);
  });

  test("closes the target and relaunches a different destination", async ({ page }) => {
    editor = await startEditor();
    await openProject(page, editor);
    await openBrowserAt(page, editor, `${ALT_VITE_URL}/login`);

    await editor.controller.page!.close();
    await expect.poll(() => editor.controller.page).toBeNull();

    await openBrowserAt(page, editor, `${VITE_URL}/login`);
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

interface ChromeState {
  readonly mounted: boolean;
  readonly visible: boolean;
  readonly hosts: number;
  readonly dock: string;
  readonly box: { readonly left: number; readonly top: number; readonly right: number; readonly bottom: number };
}

test.describe("one recorder through navigation (ST-23.1)", () => {
  let editor: RunningEditor;

  test.afterEach(async () => {
    await editor?.stop();
  });

  async function openTarget(): Promise<Page> {
    editor = await startEditor();
    await editor.controller.openTarget(`${VITE_URL}/login`);
    return editor.controller.page!;
  }

  const chromeState = (target: Page) => bridgeFor(target)!.call<ChromeState>("__atomyChromeState");
  const expectOneStrip = (target: Page) =>
    expect.poll(() => chromeState(target)).toMatchObject({ mounted: true, visible: true, hosts: 1 });
  const layout = (target: Page) =>
    target.evaluate(() => ({
      width: document.documentElement.clientWidth,
      height: document.documentElement.clientHeight,
      top: document.body.getBoundingClientRect().top,
      viewport: [window.innerWidth, window.innerHeight],
      scroll: window.scrollY,
    }));

  test("keeps one strip across removal, an in-app route, a reload and a new document", async () => {
    const target = await openTarget();
    await expectOneStrip(target);

    await target.evaluate(() => document.querySelector("[data-atomy-ui]")?.remove());
    await expectOneStrip(target);

    await signIn(target, VITE_URL);
    await expectOneStrip(target);
    await target.getByRole("button", { name: "Customers", exact: true }).click();
    await expectOneStrip(target);

    await target.reload();
    await expectOneStrip(target);
    await target.goto(`${VITE_URL}/login`);
    await expectOneStrip(target);
    expect(editor.recorder.steps().every((entry) => entry.sequences.length === 0)).toBe(true);
  });

  test("keeps one open panel and the recording through navigation", async () => {
    const target = await openTarget();
    const { panel } = editor;
    await panel.press("Record");
    await target.getByRole("button", { name: "Show recovery options" }).click();
    await panel.press("Expand recorder");
    await panel.waitForTitle("Recording");
    const session = editor.recorder.sessionId;

    await target.reload();
    await panel.waitForText("Select Show recovery options.");
    expect(editor.controller.desk!.panelOpen).toBe(true);
    expect(editor.recorder.sessionId).toBe(session);
    expect(editor.recorder.mode).toBe("recording");
    const panels = await target.context().browser()!.newBrowserCDPSession();
    const { targetInfos } = await panels.send("Target.getTargets");
    expect(targetInfos.filter((info) => info.url.endsWith("/panel.html"))).toHaveLength(1);

    await panel.click("Collapse panel");
    await expectOneStrip(target);
  });

  test("the panel and the strip never resize, scroll or record the application", async () => {
    const target = await openTarget();
    const { panel } = editor;
    await signIn(target, VITE_URL);
    await target.getByRole("heading", { name: "Recent activity" }).scrollIntoViewIfNeeded();
    const before = await layout(target);
    await panel.press("Record");
    const recorded = editor.recorder.steps().length;

    await panel.press("Expand recorder");
    await panel.waitForTitle("Recording");
    expect(await layout(target)).toEqual(before);
    await panel.click("Recorder options");
    await panel.choose("Strip position", "Right");
    await panel.click("Collapse panel");
    await expect.poll(async () => (await chromeState(target))?.dock).toBe("right");

    expect(await layout(target)).toEqual(before);
    expect(editor.recorder.steps()).toHaveLength(recorded);
  });

  test("works by keyboard alone, and Escape returns to the field in use", async () => {
    const target = await openTarget();
    const { panel } = editor;
    await panel.waitForButton("Record", "strip");
    await expectOneStrip(target);
    await target.getByLabel("Email", { exact: true }).focus();
    await target.keyboard.press("Alt+Shift+A");
    await expect.poll(async () => (await panel.read("strip")).focused).toBe("Record");
    expect(await target.evaluate(() => document.activeElement?.hasAttribute("data-atomy-ui"))).toBe(true);

    await editor.controller.desk!.host!.command("strip", "Input.dispatchKeyEvent", {
      type: "keyDown",
      key: "Escape",
      code: "Escape",
      windowsVirtualKeyCode: 27,
    });
    await expect.poll(() => target.evaluate(() => document.activeElement?.id)).toBe("email");
    expect(editor.recorder.mode).toBe("idle");
  });

  test("cancelling leaves the page untouched, and recording again starts clean", async () => {
    const target = await openTarget();
    const { panel } = editor;
    await panel.press("Record");
    await target.getByLabel("Email", { exact: true }).fill("qa@example.test");
    await target.keyboard.press("Tab");
    await expect.poll(() => editor.recorder.steps().length).toBeGreaterThan(1);

    await panel.press("Expand recorder");
    await panel.click("Cancel recording");
    await panel.waitForText("Everything recorded in it will be discarded.");
    await panel.click("Keep recording");
    expect(editor.recorder.mode).toBe("recording");
    await panel.click("Cancel recording");
    await editor.controller.desk!.host!.evaluate(
      "panel",
      `document.querySelector(".notice .danger").click()`,
    );
    await expect.poll(() => editor.recorder.mode).toBe("idle");

    const quiet = editor.recorder.steps().length;
    await target.getByLabel("Email", { exact: true }).fill("ignored@example.test");
    await target.keyboard.press("Tab");
    expect(editor.recorder.steps()).toHaveLength(quiet);

    await panel.press("Record");
    await target.getByRole("button", { name: "Show recovery options" }).click();
    await expect.poll(() => editor.recorder.pendingOperations).toBe(1);
  });

  test("keeps the strip and the open panel out of captured evidence", async () => {
    const target = await openTarget();
    const { panel } = editor;
    await target.evaluate(() => {
      const seen: string[] = [];
      (window as never as { seen: string[] }).seen = seen;
      const host = document.querySelector<HTMLElement>("[data-atomy-ui]")!;
      new MutationObserver(() => seen.push(host.style.visibility)).observe(host, { attributes: true });
    });
    const clean = await target.locator("body").boundingBox();
    await panel.press("Record");
    await panel.press("Expand recorder");
    await panel.waitForTitle("Recording");
    const checkpoint = await editor.recorder.captureCheckpoint(target, { caption: "login" });

    const image = readFileSync(editor.recorder.previewFor(checkpoint.id)!);
    expect([image.readUInt32BE(16), image.readUInt32BE(20)]).toEqual([1280, 720]);
    expect(await target.locator("body").boundingBox()).toEqual(clean);
    expect(await target.evaluate(() => (window as never as { seen: string[] }).seen)).toContain("hidden");

    await panel.click("Collapse panel");
    await expectOneStrip(target);
  });

  test("explains a panel that cannot start, and reopening the browser recovers", async ({ page }) => {
    const missing = new TargetController({
      browsers: new BrowserService({ settings: { authoring: "headless", replay: "headless" } }),
      recorder: new RecorderSession(),
      recorderExtension: "/nonexistent/recorder-extension",
    });
    await missing.openTarget(`${VITE_URL}/login`);
    expect(missing.snapshot().detail).toContain("Choose Open browser to try again.");
    await missing.dispose();

    editor = await startEditor();
    await openProject(page, editor);
    for (let attempt = 0; attempt < 2; attempt += 1) {
      await openBrowserAt(page, editor, `${VITE_URL}/login`);
      await editor.panel.waitForButton("Record", "strip");
      await expectOneStrip(editor.controller.page!);
      await editor.controller.page!.close();
      await expect.poll(() => editor.controller.page).toBeNull();
    }
  });

  test("a window closed while it is still opening is let go, and the next one opens", async () => {
    const browsers = new BrowserService({ settings: { authoring: "headless", replay: "headless" } });
    const controller = new TargetController({ browsers, recorder: new RecorderSession() });
    const desk = controller.desk!;
    const pageChanged = desk.pageChanged.bind(desk);
    const openWindow = browsers.openWindow.bind(browsers);
    let loaded = false;
    browsers.openWindow = async () => {
      const opened = await openWindow();
      const target = opened.context.pages()[0] ?? (await opened.context.newPage());
      const goto = target.goto.bind(target);
      target.goto = async (url, options) => {
        const response = await goto(url, options);
        loaded = true;
        return response;
      };
      return opened;
    };
    desk.pageChanged = async (target) => {
      await pageChanged(target);
      if (loaded) await target.close();
    };
    await controller.openTarget(`${VITE_URL}/login`);
    expect(controller.page).toBeNull();
    expect(controller.snapshot().state).toBe("closed");

    browsers.openWindow = openWindow;
    desk.pageChanged = pageChanged;
    await controller.openTarget(`${VITE_URL}/login`);
    expect(controller.snapshot().state).toBe("open");
    expect(controller.page!.isClosed()).toBe(false);
    await controller.dispose();
  });

  test("the manager says when the recording controls could not start", async ({ page }) => {
    editor = await startEditor({ recorderExtension: "/nonexistent/recorder-extension" });
    await openProject(page, editor);
    await openBrowserAt(page, editor, `${VITE_URL}/login`);
    await expect(page.getByText("Recording controls could not start.")).toBeVisible();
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
      seedCase(editor, { tcid: "DRAFT-001", name: "Kept draft", steps: [visibleStep("heading", "Sign in")] });
      editor.store.setWorkspaceStartUrl(editor.workspaceId, url);
      await openProject(page, editor);
      await editCase(page, "DRAFT-001");
      await page.locator("#step-instruction").fill("Unsaved draft");
      await goBack(page);
      await openBrowser(page);

      const refusal = page.locator("#editor-error");
      await expect(refusal).toContainText(`Could not open ${url}. The connection was refused.`, { timeout: 20_000 });
      await expect(refusal).toContainText("Check the address");
      await expect(refusal).toContainText("start the application");
      await expect(refusal).not.toContainText("net::");
      expect(editor.controller.page).toBeNull();
      expect(editor.recorder.mode).toBe("idle");

      stopServer = await serveLogin(port);
      await openBrowser(page);
      await expect.poll(() => editor.controller.page?.url(), { timeout: 20_000 }).toBe(url);
      await expect(refusal).toHaveCount(0);
      expect(editor.browsers.settings.channel).toBe(channel);
      await editCase(page, "DRAFT-001");
      await expect(page.locator("#step-instruction")).toHaveValue("Unsaved draft");
      await expect(page.locator("#unsaved-state")).toBeVisible();

      const target = editor.controller.page!;
      expect(target.context().pages()).toHaveLength(1);
      expect(target.context().browser()!.contexts()).toHaveLength(1);
      await editor.panel.press("Record");
      expect(editor.recorder.mode).toBe("recording");
      const before = editor.recorder.steps().length;
      await target.getByRole("button", { name: "Continue" }).click();
      await expect.poll(() => editor.recorder.steps().length).toBeGreaterThan(before);
    });
  }

  test("a browser chosen after the refusal is the one that opens", async ({ page }) => {
    const installed = new BrowserService();
    test.skip(!installed.installations.some((entry) => entry.channel === "chrome" && entry.available), "Google Chrome is not installed");
    editor = await startEditor();
    const port = await freePort();
    const url = `http://127.0.0.1:${port}/login`;
    editor.store.setWorkspaceStartUrl(editor.workspaceId, url);
    await openProject(page, editor);
    await openBrowser(page);
    await expect(page.locator("#editor-error")).toContainText(`Could not open ${url}`, { timeout: 20_000 });

    await page.getByRole("button", { name: "Settings" }).click();
    await page.locator("#browser-channel").selectOption("chrome");
    await page.getByLabel("Viewport width").fill("1024");
    await page.getByRole("button", { name: "Save settings" }).click();
    await expect.poll(() => editor.browsers.settings.channel).toBe("chrome");
    await goBack(page);
    stopServer = await serveLogin(port);
    await openBrowser(page);
    await expect.poll(() => editor.controller.page?.url(), { timeout: 20_000 }).toBe(url);
    const chrome = editor.browsers.installations.find((entry) => entry.channel === "chrome");
    expect(editor.controller.page!.context().browser()!.version()).toBe(chrome!.build);
    expect(editor.controller.page!.viewportSize()?.width).toBe(1024);
  });

  test("a refused reopen keeps every recorded step recoverable", async ({ page }) => {
    editor = await startEditor();
    const { panel } = editor;
    const port = await freePort();
    const url = `http://127.0.0.1:${port}/login`;
    stopServer = await serveLogin(port);
    await openProject(page, editor);
    await openBrowserAt(page, editor, url);
    await panel.press("Record");
    await editor.controller.page!.getByRole("button", { name: "Continue" }).click();
    await saveStep(editor, { instruction: "Continue to the next page." });

    await openBrowser(page);
    expect(editor.recorder.mode).toBe("recording");
    expect(editor.recorder.boundaries).toHaveLength(1);

    await editor.controller.page!.close();
    await expect.poll(() => editor.controller.page).toBeNull();
    await stopServer();
    stopServer = undefined;
    await openBrowser(page);
    await expect(page.locator("#editor-error")).toContainText(`Could not open ${url}`, { timeout: 20_000 });
    expect(editor.recorder.mode).toBe("idle");
    expect(editor.store.listRecordings(editor.workspaceId)).toHaveLength(1);

    stopServer = await serveLogin(port);
    await openBrowser(page);
    await expect.poll(() => editor.controller.page?.url()).toBe(url);
    await panel.press("Expand recorder");
    await panel.click("Recover");
    await panel.waitForText("1 · Continue to the next page.");
  });
});
