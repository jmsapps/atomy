import { expect, test, type Page } from "@playwright/test";
import { startEditor, type RunningEditor } from "../support/editor.js";
import { PRACTICE_ACCOUNT, ALT_VITE_URL, VITE_URL } from "../support/practice.js";

const TARGETS = [
  { name: "Vite React", url: VITE_URL },
] as const;

async function openTarget(page: Page, url: string): Promise<void> {
  await page.getByLabel("Target URL").fill(url);
  await page.getByRole("button", { name: "Open browser" }).click();
  await expect(page.getByText("Target open", { exact: true })).toBeVisible();
}

async function setCredentials(page: Page): Promise<void> {
  await page.getByLabel("Username / Email").fill(PRACTICE_ACCOUNT.email);
  await page.getByLabel("Password", { exact: true }).fill(PRACTICE_ACCOUNT.password);
  await page.getByRole("button", { name: "Use these credentials" }).click();
  await expect(page.getByText("Set for this session")).toBeVisible();
}

for (const target of TARGETS) {
  test.describe(`${target.name} confirmed login fills (ST-5.3)`, () => {
    let editor: RunningEditor;

    test.afterEach(async () => {
      await editor?.stop();
    });

    test("fills exactly the confirmed fields and never submits (FORM-03)", async ({ page }) => {
      editor = await startEditor();
      await page.goto(editor.url);
      await setCredentials(page);
      await openTarget(page, `${target.url}/login`);
      await page.getByRole("button", { name: "Record", exact: true }).click();

      await page.getByRole("button", { name: "Find form fields" }).click();
      const fields = page.getByRole("table", { name: /Controls grouped/ });
      await expect(fields).toBeVisible();

      // FORM-02: a password control is always bound to the session password, and the
      // sole email field in a login form is proposed as the session username.
      const rowFor = (label: string) =>
        page.getByRole("row").filter({ has: page.getByRole("checkbox", { name: `Confirm ${label}` }) });
      await expect(rowFor("Email")).toContainText("qa.username");
      await expect(rowFor("Password")).toContainText("qa.password");

      await page.getByRole("checkbox", { name: "Confirm Email" }).check();
      await page.getByRole("checkbox", { name: "Confirm Password" }).check();
      await page.getByRole("button", { name: "Fill selected fields" }).click();

      const targetPage = editor.controller.page!;
      await expect(targetPage.getByLabel("Email", { exact: true })).toHaveValue(
        PRACTICE_ACCOUNT.email,
      );
      await expect(targetPage.getByLabel("Password", { exact: true })).toHaveValue(
        PRACTICE_ACCOUNT.password,
      );

      // Never submitted: the target is still on the sign-in page.
      await expect(targetPage).toHaveURL(`${target.url}/login`);
      await expect(targetPage.getByRole("heading", { name: "Sign in" })).toBeVisible();

      // Exactly two bindings, both by alias, with no credential text anywhere.
      const steps = editor.recorder.steps();
      const fills = steps.filter((entry) => entry.step.action === "fill");
      expect(fills).toHaveLength(2);
      const serialized = JSON.stringify(steps);
      expect(serialized).not.toContain(PRACTICE_ACCOUNT.password);
      expect(serialized).not.toContain(PRACTICE_ACCOUNT.email);
      expect(serialized).toContain("qa.password");
    });

    test("refuses to fill after the origin changes", async ({ page }) => {
      editor = await startEditor();
      await page.goto(editor.url);
      await setCredentials(page);
      await openTarget(page, `${target.url}/login`);
      await page.getByRole("button", { name: "Record", exact: true }).click();
      await page.getByRole("button", { name: "Find form fields" }).click();
      await page.getByRole("checkbox", { name: "Confirm Email" }).check();

      const other = ALT_VITE_URL;
      await editor.controller.page!.goto(`${other}/login`);

      await page.getByRole("button", { name: "Fill selected fields" }).click();
      await expect(page.getByRole("alert")).toContainText("outside the approved origins");

      const otherPage = editor.controller.page!;
      await expect(otherPage.getByLabel("Email", { exact: true })).toHaveValue("");
    });

    test("clearing credentials blocks any further fill (FORM-05)", async ({ page }) => {
      editor = await startEditor();
      await page.goto(editor.url);
      await setCredentials(page);
      await openTarget(page, `${target.url}/login`);
      await page.getByRole("button", { name: "Record", exact: true }).click();
      await page.getByRole("button", { name: "Find form fields" }).click();
      await page.getByRole("checkbox", { name: "Confirm Email" }).check();

      await page.getByRole("button", { name: "Clear credentials" }).click();
      await expect(page.getByText("Not set")).toBeVisible();
      await expect(page.getByRole("button", { name: "Fill selected fields" })).toBeDisabled();

      await expect(editor.controller.page!.getByLabel("Email", { exact: true })).toHaveValue("");
    });

    test("never offers a hidden, disabled or read-only control (FORM-02)", async ({ page }) => {
      editor = await startEditor();
      await page.goto(editor.url);
      await openTarget(page, `${target.url}/login`);
      await page.getByRole("button", { name: "Record", exact: true }).click();
      await editor.controller.page!.getByRole("button", { name: "Show recovery options" }).click();
      await page.getByRole("button", { name: "Find form fields" }).click();

      const rowFor = (label: string) =>
        page.getByRole("row").filter({ has: page.getByRole("checkbox", { name: `Confirm ${label}` }) });

      await expect(rowFor("#form-token")).toContainText("hidden");
      await expect(page.getByRole("checkbox", { name: "Confirm #form-token" })).toBeDisabled();
      await expect(rowFor("Recovery reference")).toContainText("read-only");
      await expect(page.getByRole("checkbox", { name: "Confirm Recovery reference" })).toBeDisabled();
    });
  });

  test.describe(`${target.name} inspection without acting (ST-5.5)`, () => {
    let editor: RunningEditor;

    test.afterEach(async () => {
      await editor?.stop();
    });

    test("inspecting a control highlights it without activating it (FW-03)", async ({ page }) => {
      editor = await startEditor();
      await page.goto(editor.url);
      await openTarget(page, `${target.url}/login`);

      const targetPage = editor.controller.page!;
      await page.getByRole("button", { name: "Record", exact: true }).click();

      // Sign in on the target, so inspection runs against a signed-in page.
      await targetPage.getByLabel("Email", { exact: true }).fill(PRACTICE_ACCOUNT.email);
      await targetPage.getByLabel("Password", { exact: true }).fill(PRACTICE_ACCOUNT.password);
      await targetPage.getByRole("button", { name: "Sign in" }).click();
      await targetPage.getByRole("heading", { name: "Dashboard" }).waitFor();

      await expect.poll(() => editor.recorder.steps().length).toBeGreaterThan(2);
      const before = editor.recorder.steps().length;

      // Inspect mode: hovering highlights, and the click is consumed.
      await page.getByRole("button", { name: "Inspect" }).click();
      await targetPage.getByRole("button", { name: "Account menu" }).hover();
      await expect(targetPage.locator("[data-atomy-highlight]")).toBeVisible();
      await targetPage.getByRole("button", { name: "Account menu" }).click();

      // The menu did not open and no step was created.
      await expect(targetPage.getByRole("menu")).toHaveCount(0);
      expect(editor.recorder.steps()).toHaveLength(before);

      // Back in record mode the same control behaves normally, exactly once.
      await page.getByRole("button", { name: "Record", exact: true }).click();
      await targetPage.getByRole("button", { name: "Account menu" }).click();
      await expect(targetPage.getByRole("menu")).toBeVisible();
      await expect.poll(() => editor.recorder.steps().length).toBe(before + 1);
    });

    test("leaves the page usable and its banners intact after inspection", async ({ page }) => {
      editor = await startEditor();
      await page.goto(editor.url);
      await openTarget(page, `${target.url}/login`);
      const targetPage = editor.controller.page!;

      const bannerBefore = await targetPage.locator("#practice-banner").boundingBox();

      await page.getByRole("button", { name: "Inspect" }).click();
      await targetPage.getByRole("button", { name: "Sign in" }).hover();
      await expect(targetPage.locator("[data-atomy-highlight]")).toBeVisible();

      // Escape cancels the selection and clears the highlight.
      await targetPage.keyboard.press("Escape");
      await expect(targetPage.locator("[data-atomy-highlight]")).toBeHidden();

      const bannerAfter = await targetPage.locator("#practice-banner").boundingBox();
      expect(bannerAfter!.y).toBeCloseTo(bannerBefore!.y, 0);
      expect(bannerAfter!.height).toBeCloseTo(bannerBefore!.height, 0);

      await page.getByRole("button", { name: "Record", exact: true }).click();
      await targetPage.getByRole("button", { name: "Show recovery options" }).click();
      await expect(targetPage.getByLabel("Recovery email")).toBeVisible();
    });
  });
}
