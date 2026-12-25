import { expect, test, type Page } from "@playwright/test";
import { freezePlan } from "@atomy/core";
import { BrowserService, runCase } from "@atomy/backend";
import { saveStep, startEditor, type RunningEditor } from "../support/editor.js";
import { loginCase } from "../support/cases.js";
import { goBack, openBrowserAt, openProject, openTool } from "../support/manager.js";
import { ALT_VITE_URL, PRACTICE_ACCOUNT, VITE_URL } from "../support/practice.js";

let editor: RunningEditor | undefined;

test.afterEach(async () => {
  await editor?.stop();
  editor = undefined;
});

async function openStartPage(page: Page, running: RunningEditor): Promise<Page> {
  await openProject(page, running);
  await page.getByRole("button", { name: "Open browser", exact: true }).click();
  await expect.poll(() => running.controller.page?.url() ?? "").toContain("/start");
  return running.controller.page!;
}

async function openSettings(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await expect(page.getByRole("region", { name: "Browser" })).toBeVisible();
}

test.describe("opening a supported browser from an empty project (ST-5.1, BROWSER-01)", () => {
  test("opens in one activation with no destination chosen, and records nothing", async ({ page }) => {
    editor = await startEditor();
    const target = await openStartPage(page, editor);

    await expect(target.getByRole("heading", { name: "Atomy" })).toBeVisible();
    await expect(target.locator("[data-atomy-ui]")).toBeHidden();
    expect(editor.recorder.mode).toBe("idle");

    await target.getByLabel("Address").fill(`${VITE_URL}/login`);
    await target.getByRole("button", { name: "Go" }).click();
    await expect(target.getByRole("heading", { name: "Sign in" })).toBeVisible();

    await expect.poll(() => editor!.controller.profile?.startUrl).toBe(`${VITE_URL}/login`);
    expect(editor.controller.isApproved(`${VITE_URL}/login`)).toBe(true);
    expect(editor.recorder.steps().every((entry) => entry.sequences.length === 0)).toBe(true);
    await expect(page.locator("#recording-mode")).toHaveCount(0);
    await expect(page.getByText("No cases yet")).toBeVisible();
  });

  test("refuses an address the start page cannot open, and stays put", async ({ page }) => {
    editor = await startEditor();
    const target = await openStartPage(page, editor);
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

  test("opens at the project URL without recording it or changing a saved start", async ({ page }) => {
    editor = await startEditor();
    const uuid = editor.store.createCase(editor.workspaceId, "NAV-001", "Own destination");
    editor.store.saveSnapshot(uuid, loginCase({ uuid, tcid: "NAV-001" }), { expectedActiveRevisionId: null });
    const saved = editor.store.readActive(uuid);
    await openProject(page, editor);
    await openTool(page, "Project details");
    await page.getByLabel("Project URL").fill(`${VITE_URL}/login`);
    await page.getByRole("button", { name: "Save details" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Saved." })).toBeVisible();
    expect(editor.store.listWorkspaces()[0]?.startUrl).toBe(`${VITE_URL}/login`);

    await goBack(page);
    await page.getByRole("button", { name: "Open browser", exact: true }).click();
    await expect.poll(() => editor!.controller.page?.url()).toBe(`${VITE_URL}/login`);
    await expect(editor.controller.page!.getByRole("heading", { name: "Sign in" })).toBeVisible();
    expect(editor.recorder.steps().every((entry) => entry.sequences.length === 0)).toBe(true);
    expect(editor.store.readActive(uuid)).toEqual(saved);
  });

  test("refuses a project URL that is not an absolute http(s) destination", async ({ page }) => {
    editor = await startEditor();
    await openProject(page, editor);
    await openTool(page, "Project details");
    await page.getByLabel("Project URL").fill("javascript:alert(1)");
    await page.getByRole("button", { name: "Save details" }).click();

    await expect(page.getByRole("alert")).toContainText("http://");
    await expect(page.getByLabel("Project URL")).toHaveValue("javascript:alert(1)");
    expect(editor.store.listWorkspaces()[0]?.startUrl).toBeNull();
  });
});

test.describe("choosing the browser (ST-5.1, BROWSER-01)", () => {
  test("states detection, support and the configuration actually in use", async ({ page }) => {
    editor = await startEditor();
    await page.goto(editor.url);
    await openSettings(page);

    const panel = page.getByRole("region", { name: "Browser" });
    await expect(panel.locator("#browser-channel")).toHaveValue("chromium");
    await expect(panel.locator("#browser-channel").locator("option:checked")).toHaveText("Chromium (bundled)");
    await expect(panel.locator("#browser-support")).toContainText("recording");
    await expect(panel.getByLabel("Viewport width")).toHaveValue("1280");
    await expect(panel.getByLabel("Viewport height")).toHaveValue("720");
    await expect(panel.locator("label", { hasText: /^Replay/ }).locator("select")).toHaveValue("headless");
    await expect(panel).toContainText("Recording and setup always open a visible window.");
  });

  test("opens the target at the configured viewport, in every project", async ({ page }) => {
    editor = await startEditor();
    const other = editor.store.createWorkspace("Second").id;
    editor.store.setWorkspaceStartUrl(other, `${VITE_URL}/login`);
    await openProject(page, editor);
    await openSettings(page);

    const panel = page.getByRole("region", { name: "Browser" });
    await panel.getByLabel("Viewport width").fill("1024");
    await panel.getByLabel("Viewport height").fill("640");
    await panel.getByRole("button", { name: "Save settings" }).click();
    await expect(panel.getByRole("status")).toHaveText("Saved.");

    await goBack(page);
    await openBrowserAt(page, editor, `${VITE_URL}/login`);
    expect(editor.controller.page!.viewportSize()).toEqual({ width: 1024, height: 640 });

    await editor.controller.closeTarget();
    await goBack(page);
    await page.getByRole("button", { name: "Open Second" }).click();
    await page.getByRole("button", { name: "Open browser", exact: true }).click();
    await expect.poll(() => editor!.controller.page?.viewportSize()).toEqual({ width: 1024, height: 640 });
    await openSettings(page);
    await expect(panel.getByLabel("Viewport width")).toHaveValue("1024");
  });

  test("refuses a viewport the browser cannot be given", async ({ page }) => {
    editor = await startEditor();
    await page.goto(editor.url);
    await openSettings(page);

    const panel = page.getByRole("region", { name: "Browser" });
    await panel.getByLabel("Viewport width").fill("12");
    await panel.getByRole("button", { name: "Save settings" }).click();

    await expect(page.getByRole("alert").first()).toContainText("between 320 and 7680");
    await expect(panel.getByLabel("Viewport width")).toHaveValue("12");
    expect(editor.browsers.settings.viewport).toEqual({ width: 1280, height: 720 });
  });

  test("never silently substitutes another browser for an unavailable one", async ({ page }) => {
    const browsers = new BrowserService({
      settings: { authoring: "headless", replay: "headless", channel: "msedge" },
      exists: () => false,
    });
    editor = await startEditor({ browsers });
    editor.store.setWorkspaceStartUrl(editor.workspaceId, `${VITE_URL}/login`);
    await openProject(page, editor);
    await page.getByRole("button", { name: "Open browser", exact: true }).click();
    const refusal = page.getByRole("alert");
    await expect(refusal).toContainText("Microsoft Edge is not available on this machine.");
    await expect(refusal).not.toContainText("connection was refused");
    expect(editor.controller.page).toBeNull();

    await openSettings(page);
    await expect(page.locator("#browser-problem")).toContainText("Microsoft Edge is not available on this machine.");
    await expect(page.locator("#browser-problem")).toContainText("Chromium (bundled)");
    await expect(page.locator("#browser-channel")).toHaveValue("msedge");

    await page.locator("#browser-channel").selectOption("chromium");
    await page.getByRole("button", { name: "Save settings" }).click();
    await expect(page.locator("#browser-problem")).toHaveCount(0);
    await goBack(page);
    await page.getByRole("button", { name: "Open browser", exact: true }).click();
    await expect.poll(() => editor!.controller.page?.url() ?? "").toBe(`${VITE_URL}/login`);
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
    const { panel } = editor;
    await openProject(page, editor);
    await openBrowserAt(page, editor, `${VITE_URL}/login`);
    const stripControls = async () => (await panel.read("strip")).controls.map((control) => control.name);

    await panel.choose("Record as", "Block", "strip");
    await expect.poll(() => editor!.recorder.kind).toBe("block");
    await panel.press("Record");
    await panel.waitForButton("Stop", "strip");
    expect(await stripControls()).not.toContain("Record as");
    expect(editor.recorder.setKind("case")).toBe(false);

    await editor.controller.page!.getByRole("button", { name: "Show recovery options" }).click();
    await saveStep(editor, { instruction: "Show the recovery options." });
    await panel.press("Stop");
    await panel.waitForTitle("Save block");
    expect(await stripControls()).not.toContain("Record as");
    expect(editor.recorder.setKind("case")).toBe(false);
    expect(editor.recorder.kind).toBe("block");

    await panel.click("Discard");
    await panel.click("Discard recording");
    await expect.poll(stripControls).toContain("Record as");
    expect(editor.recorder.setKind("case")).toBe(true);
  });

  test("offers only the controls the current mode can act on", async ({ page }) => {
    editor = await startEditor();
    const { panel } = editor;
    await openProject(page, editor);
    await openBrowserAt(page, editor, `${VITE_URL}/login`);
    const offered = async () => (await panel.read("strip")).buttons.map((button) => button.name);

    await panel.waitForButton("Record", "strip");
    for (const name of ["Resume", "Stop", "Save Step"]) expect(await offered()).not.toContain(name);

    await panel.press("Record");
    await expect.poll(() => editor!.recorder.mode).toBe("recording");
    await panel.waitForButton("Stop", "strip");
    expect(await offered()).not.toContain("Record");
    expect(await offered()).not.toContain("Resume");

    await editor.controller.page!.goto(`${ALT_VITE_URL}/login`);
    await expect.poll(() => editor!.recorder.mode).toBe("paused");
    await expect.poll(offered).toEqual(["Resume", "Stop", "Expand recorder"]);
    await expect(page.locator("#recording-mode")).toHaveText("Paused");

    await panel.press("Stop");
    await panel.waitForTitle("Finish this step?");
    await panel.click("Discard these operations");
    await panel.waitForTitle("Nothing recorded");
    await panel.click("Discard");
    await expect.poll(() => editor!.recorder.mode).toBe("idle");
    await panel.waitForButton("Record", "strip");
    expect(await offered()).not.toContain("Stop");
    await expect(page.locator("#recording-mode")).toHaveCount(0);
  });
});
