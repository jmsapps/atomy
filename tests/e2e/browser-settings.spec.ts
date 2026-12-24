import { expect, test } from "@playwright/test";
import { freezePlan } from "@atomy/core";
import { BrowserService, runCase } from "@atomy/backend";
import { saveStep, startEditor, type RunningEditor } from "../support/editor.js";
import { loginCase } from "../support/cases.js";
import { PRACTICE_ACCOUNT, VITE_URL } from "../support/practice.js";

let editor: RunningEditor | undefined;

test.afterEach(async () => {
  await editor?.stop();
  editor = undefined;
});

test.describe("opening a supported browser from an empty project (ST-5.1, BROWSER-01)", () => {
  test("opens in one activation with no destination chosen, and records nothing", async ({ page }) => {
    editor = await startEditor();
    await page.goto(editor.url);

    await expect(page.getByLabel("Target URL")).toHaveValue("");
    await page.getByRole("button", { name: "Open browser" }).click();
    await expect(page.getByText("Target open", { exact: true })).toBeVisible();

    const target = editor.controller.page;
    expect(target).not.toBeNull();

    // NAV-01: the start page is Atomy's own, so it approves no origin. No strip is
    // shown on it and nothing there can be captured.
    await expect(target!.getByRole("heading", { name: "Atomy" })).toBeVisible();
    await expect(target!.locator("[data-atomy-ui]")).toBeHidden();
    expect(editor.recorder.mode).toBe("idle");

    // Exploring from the start page creates no steps, and the page it reaches
    // becomes the destination a recording would start from.
    await target!.getByLabel("Address").fill(`${VITE_URL}/login`);
    await target!.getByRole("button", { name: "Go" }).click();
    await expect(target!.getByRole("heading", { name: "Sign in" })).toBeVisible();

    await expect.poll(() => editor!.controller.profile?.startUrl).toBe(`${VITE_URL}/login`);
    expect(editor.controller.isApproved(`${VITE_URL}/login`)).toBe(true);
    expect(editor.recorder.steps().every((entry) => entry.sequences.length === 0)).toBe(true);
    await expect(page.getByText(`${VITE_URL}/login`)).toBeVisible();
  });

  test("refuses an address the start page cannot open, and stays put", async ({ page }) => {
    editor = await startEditor();
    await page.goto(editor.url);
    await page.getByRole("button", { name: "Open browser" }).click();
    await expect(page.getByText("Target open", { exact: true })).toBeVisible();

    const target = editor.controller.page!;
    const before = target.url();

    for (const [address, problem] of [
      ["127.0.0.1:5174", "absolute address"],
      ["file:///etc/passwd", "absolute address"],
      ["http://qa:secret@127.0.0.1:5174/", "Remove the username and password"],
    ] as const) {
      await target.getByLabel("Address").fill(address);
      await target.getByRole("button", { name: "Go" }).click();
      await expect(target.getByRole("alert")).toContainText(problem);
      expect(target.url()).toBe(before);
    }
  });

  test("offers the project URL on the start page without overriding a saved start", async ({ page }) => {
    editor = await startEditor();
    await page.goto(editor.url);
    await page.getByRole("button", { name: "Library", exact: true }).click();

    await page.getByLabel("Project URL").fill(`${VITE_URL}/login`);
    await page.getByRole("button", { name: "Save project URL" }).click();
    await expect.poll(() => editor!.store.listWorkspaces()[0]?.startUrl).toBe(`${VITE_URL}/login`);

    await page.getByRole("button", { name: "Case", exact: true }).click();
    await page.getByRole("button", { name: "Open browser" }).click();
    await expect(page.getByText("Target open", { exact: true })).toBeVisible();

    const target = editor.controller.page!;
    await target.getByRole("button", { name: "Open the project URL" }).click();
    await expect(target.getByRole("heading", { name: "Sign in" })).toBeVisible();
    // NAV-01: choosing the project URL is navigation, not a recorded step.
    expect(editor.recorder.steps().every((entry) => entry.sequences.length === 0)).toBe(true);
  });

  test("refuses a project URL that is not an absolute http(s) destination", async ({ page }) => {
    editor = await startEditor();
    await page.goto(editor.url);
    await page.getByRole("button", { name: "Library", exact: true }).click();

    await page.getByLabel("Project URL").fill("javascript:alert(1)");
    await page.getByRole("button", { name: "Save project URL" }).click();

    const project = page.getByRole("region", { name: "Project" });
    await expect(project.getByRole("alert")).toContainText("http://");
    expect(editor.store.listWorkspaces()[0]?.startUrl).toBeNull();
  });
});

test.describe("choosing the browser (ST-5.1, BROWSER-01)", () => {
  test("states detection, support and the configuration actually in use", async ({ page }) => {
    editor = await startEditor();
    await page.goto(editor.url);

    const panel = page.getByRole("region", { name: "Browser" });
    await expect(panel.getByRole("row", { name: /Chromium \(bundled\)/ })).toContainText("recording");
    await expect(panel.getByLabel("Browser", { exact: true })).toHaveValue("chromium");
    await expect(panel.getByLabel("Viewport width")).toHaveValue("1280");
    await expect(panel.getByLabel("Viewport height")).toHaveValue("720");
    await expect(page.locator("#browser-platform")).not.toBeEmpty();

    // BROWSER-01: recording and setup replay stay visible whatever replay is set to.
    await expect(page.locator("#browser-authoring")).toContainText("headed window");
  });

  test("opens the target at the configured viewport", async ({ page }) => {
    editor = await startEditor();
    await page.goto(editor.url);

    const panel = page.getByRole("region", { name: "Browser" });
    await panel.getByLabel("Viewport width").fill("1024");
    await panel.getByLabel("Viewport height").fill("640");
    await panel.getByRole("button", { name: "Use this browser" }).click();

    await page.getByLabel("Target URL").fill(`${VITE_URL}/login`);
    await page.getByRole("button", { name: "Open browser" }).click();
    await expect(page.getByText("Target open", { exact: true })).toBeVisible();

    expect(editor.controller.page!.viewportSize()).toEqual({ width: 1024, height: 640 });
  });

  test("refuses a viewport the browser cannot be given", async ({ page }) => {
    editor = await startEditor();
    await page.goto(editor.url);

    const panel = page.getByRole("region", { name: "Browser" });
    await panel.getByLabel("Viewport width").fill("12");
    await panel.getByRole("button", { name: "Use this browser" }).click();

    await expect(page.getByRole("alert").first()).toContainText("between 320 and 7680");
    expect(editor.browsers.settings.viewport).toEqual({ width: 1280, height: 720 });
  });

  test("never silently substitutes another browser for an unavailable one", async ({ page }) => {
    // A machine where only the bundled Chromium exists: no channel is installed.
    const browsers = new BrowserService({
      settings: { authoring: "headless", replay: "headless", channel: "msedge" },
      exists: () => false,
    });
    editor = await startEditor({ browsers });
    await page.goto(editor.url);

    await expect(page.locator("#browser-problem")).toContainText(
      "Microsoft Edge is not available on this machine.",
    );
    await expect(page.locator("#browser-problem")).toContainText("Chromium (bundled)");

    await page.getByLabel("Target URL").fill(`${VITE_URL}/login`);
    await page.getByRole("button", { name: "Open browser" }).click();

    // It refuses rather than opening something else.
    await expect(page.getByText("The target could not be opened", { exact: true })).toBeVisible();
    await expect(page.locator("#target-detail")).toContainText("Microsoft Edge is not available on this machine.");
    await expect(page.locator("#target-detail")).not.toContainText("connection was refused");
    expect(editor.controller.page).toBeNull();

    // Selection is explicit: choosing an available browser is what unblocks it.
    const panel = page.getByRole("region", { name: "Browser" });
    await panel.getByLabel("Browser", { exact: true }).selectOption("chromium");
    await panel.getByRole("button", { name: "Use this browser" }).click();
    await page.getByRole("button", { name: "Open browser" }).click();
    await expect(page.getByText("Target open", { exact: true })).toBeVisible();
    expect(new URL(editor.controller.page!.url()).origin).toBe(VITE_URL);
  });

  test("records the build and rendering profile the run actually used", async () => {
    editor = await startEditor();
    const plan = freezePlan(loginCase(), { baseUrl: VITE_URL, environmentLabel: "Practice" });

    const record = await runCase(plan, {
      credentials: { username: PRACTICE_ACCOUNT.email, password: PRACTICE_ACCOUNT.password },
      browsers: editor.browsers,
    });

    expect(record.outcome, record.reason ?? "").toBe("passed");
    expect(record.browser).toContain("chromium/");
    expect(record.browser).toContain("1280x720");
    expect(record.browser).toContain("headless");

    // BROWSER-01: it survives with the run, so a later comparison can tell
    // whether the two were even rendered the same way.
    const uuid = editor.store.createCase(editor.workspaceId, "BRW-001", "Browser profile");
    editor.store.recordRun({ ...record, caseUuid: uuid });
    const stored = editor.store.findRuns(editor.workspaceId, { caseUuid: uuid })[0];
    expect(stored?.browser).toBe(record.browser);
  });
});

test.describe("recorder controls follow the recording (ST-5.1, REC-01, MVP-24)", () => {
  test("locks Case or Block from Record until the recording is saved or discarded", async ({ page }) => {
    editor = await startEditor();
    await page.goto(editor.url);
    await page.getByLabel("Target URL").fill(`${VITE_URL}/login`);
    await page.getByRole("button", { name: "Open browser" }).click();
    await expect(page.getByText("Target open", { exact: true })).toBeVisible();

    const kind = page.getByLabel("Recording kind");
    await expect(kind).toBeEnabled();
    await kind.selectOption("block");
    await expect.poll(() => editor!.recorder.kind).toBe("block");

    await page.getByRole("button", { name: "Record", exact: true }).click();
    await expect.poll(() => editor!.recorder.mode).toBe("recording");
    await expect(kind).toBeDisabled();

    // Stopping is not deciding: the choice stays locked while the recording waits.
    await editor.controller.page!.getByRole("button", { name: "Show recovery options" }).click();
    await saveStep(editor, { instruction: "Show the recovery options." });
    await page.getByRole("button", { name: "Finish", exact: true }).click();
    await editor.panel.waitForTitle("Save block");
    await expect(kind).toBeDisabled();
    expect(editor.recorder.setKind("case")).toBe(false);
    expect(editor.recorder.kind).toBe("block");

    await editor.panel.click("Discard");
    await editor.panel.click("Discard recording");
    await expect(kind).toBeEnabled();
  });

  test("offers only the controls the current mode can act on", async ({ page }) => {
    editor = await startEditor();
    await page.goto(editor.url);
    await page.getByLabel("Target URL").fill(`${VITE_URL}/login`);
    await page.getByRole("button", { name: "Open browser" }).click();
    await expect(page.getByText("Target open", { exact: true })).toBeVisible();

    const record = page.getByRole("button", { name: "Record", exact: true });
    const pause = page.getByRole("button", { name: "Pause", exact: true });
    const finish = page.getByRole("button", { name: "Finish", exact: true });
    const cancel = page.getByRole("button", { name: "Cancel recording" });

    await expect(record).toBeEnabled();
    await expect(pause).toBeDisabled();
    await expect(finish).toBeDisabled();
    await expect(cancel).toBeDisabled();

    await record.click();
    await expect.poll(() => editor!.recorder.mode).toBe("recording");
    await expect(pause).toBeEnabled();
    await expect(finish).toBeEnabled();
    await expect(cancel).toBeEnabled();

    await pause.click();
    await expect.poll(() => editor!.recorder.mode).toBe("paused");
    await expect(page.getByRole("button", { name: "Resume", exact: true })).toBeEnabled();
    await expect(pause).toBeDisabled();
    await expect(finish).toBeEnabled();

    // REC-01: the page's own strip offers the same choices.
    const { buttons } = await editor.panel.read("strip");
    expect(buttons.map((button) => button.name)).toEqual(["Resume", "Stop", "Expand recorder"]);

    await page.getByRole("button", { name: "Cancel recording" }).click();
    await expect.poll(() => editor!.recorder.mode).toBe("idle");
    await expect(pause).toBeDisabled();
    await expect(finish).toBeDisabled();
  });
});
