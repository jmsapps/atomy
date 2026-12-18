import { expect, test } from "@playwright/test";
import { startEditor, type RunningEditor } from "../support/editor.js";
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
      await page.getByRole("button", { name: "Open target" }).click();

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
    await page.getByRole("button", { name: "Open target" }).click();

    await expect(page.getByRole("alert")).toContainText("Could not open");
    await expect(field).toHaveValue(unreachable);
    await expect(page.getByText("The target could not be opened", { exact: true })).toBeVisible();

    // The draft survives, so a correction is one edit away.
    await field.fill(`${VITE_URL}/login`);
    await page.getByRole("button", { name: "Open target" }).click();
    await expect(page.getByText("Target open", { exact: true })).toBeVisible();
  });

  test("prefills --url without opening anything, then opens on request (FW-08)", async ({ page }) => {
    editor = await startEditor({ prefillUrl: `${VITE_URL}/login` });
    await page.goto(editor.url);

    await expect(page.getByLabel("Target URL")).toHaveValue(`${VITE_URL}/login`);
    // Prefilling is not opening: no window exists until QA asks for one.
    await expect(page.getByText("No target open", { exact: true })).toBeVisible();
    expect(editor.controller.page).toBeNull();

    await page.getByRole("button", { name: "Open target" }).click();
    await expect(page.getByText("Target open", { exact: true })).toBeVisible();
    expect(editor.controller.page).not.toBeNull();
  });

  test("opens two separate windows and records nothing (FW-01)", async ({ page }) => {
    editor = await startEditor();
    await page.goto(editor.url);
    await page.getByLabel("Target URL").fill(`${VITE_URL}/login`);
    await page.getByRole("button", { name: "Open target" }).click();
    await expect(page.getByText("Target open", { exact: true })).toBeVisible();

    const target = editor.controller.page;
    expect(target).not.toBeNull();

    // Two windows: the editor page and the target page are different documents.
    expect(new URL(target!.url()).origin).toBe(VITE_URL);
    expect(page.url()).toContain(`127.0.0.1:${editor.port}`);

    // The target carries no QA controls and no injected markup.
    const injected = await target!.evaluate(() => ({
      atomyElements: document.querySelectorAll("[id^='atomy'],[class*='atomy'],atomy-panel").length,
      initScripts: typeof (window as unknown as Record<string, unknown>)["__atomyRecorder"],
      bindings: typeof (window as unknown as Record<string, unknown>)["__atomyBinding"],
    }));
    expect(injected.atomyElements).toBe(0);
    expect(injected.initScripts).toBe("undefined");
    expect(injected.bindings).toBe("undefined");

    // The application still behaves normally and nothing is captured.
    await target!.getByRole("button", { name: "Show recovery options" }).click();
    await expect(target!.getByLabel("Recovery email")).toBeVisible();
    await expect(page.getByText("Target open", { exact: true })).toBeVisible();
  });

  test("closes the target and relaunches a different destination", async ({ page }) => {
    editor = await startEditor();
    await page.goto(editor.url);

    await page.getByLabel("Target URL").fill(`${ALT_VITE_URL}/login`);
    await page.getByRole("button", { name: "Open target" }).click();
    await expect(page.getByText("Target open", { exact: true })).toBeVisible();
    await expect(page.getByText(`${ALT_VITE_URL}/login`)).toBeVisible();

    await page.getByRole("button", { name: "Close target" }).click();
    await expect(page.getByText("No target open", { exact: true })).toBeVisible();
    expect(editor.controller.page).toBeNull();

    await page.getByLabel("Target URL").fill(`${VITE_URL}/login`);
    await page.getByRole("button", { name: "Open target" }).click();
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
