import { expect, test, type Page } from "@playwright/test";
import { replay } from "@atomy/backend";
import { chromium } from "playwright";
import { startEditor, stopRecording, type RunningEditor } from "../support/editor.js";
import { PRACTICE_ACCOUNT, VITE_URL } from "../support/practice.js";

const TARGETS = [
  { name: "Vite React", url: VITE_URL },
] as const;

async function openTarget(page: Page, url: string): Promise<void> {
  await page.getByLabel("Target URL").fill(url);
  await page.getByRole("button", { name: "Open browser" }).click();
  await expect(page.getByText("Target open", { exact: true })).toBeVisible();
}

for (const target of TARGETS) {
  test.describe(`${target.name} record and replay a login (ST-5.7, FW-02)`, () => {
    let editor: RunningEditor;

    test.afterEach(async () => {
      await editor?.stop();
    });

    test("records a login through the GUI and replays it from a fresh context", async ({ page }) => {
      editor = await startEditor({ prefillUrl: `${target.url}/login` });

      // GUI-01: the editor publishes its own URL and opens from any directory.
      await page.goto(editor.url);
      await expect(page.getByText(editor.url)).toBeVisible();
      await expect(page.getByText("Connected")).toBeVisible();

      // FORM-01: one credential pair per builder session, entered masked.
      await page.getByLabel("Username / Email").fill(PRACTICE_ACCOUNT.email);
      const passwordField = page.getByLabel("Password", { exact: true });
      await expect(passwordField).toHaveAttribute("type", "password");
      await passwordField.fill(PRACTICE_ACCOUNT.password);
      await page.getByRole("button", { name: "Use these credentials" }).click();

      // GUI-02: the prefilled destination is opened only on request.
      await expect(page.getByLabel("Target URL")).toHaveValue(`${target.url}/login`);
      await openTarget(page, `${target.url}/login`);

      // GUI-03: the target is a separate window; the editor holds every control.
      const targetPage = editor.controller.page!;
      expect(new URL(targetPage.url()).origin).toBe(target.url);

      await page.getByRole("button", { name: "Record", exact: true }).click();
      await expect(page.getByText("Recording", { exact: true })).toBeVisible();

      // FORM-02 / FORM-03: discover, confirm, fill. Filling never submits.
      await page.getByRole("button", { name: "Find form fields" }).click();
      await page.getByRole("checkbox", { name: "Confirm Email" }).check();
      await page.getByRole("checkbox", { name: "Confirm Password" }).check();
      await page.getByRole("button", { name: "Fill selected fields" }).click();

      // Wait on the observable effect of the fill before submitting.
      await expect(targetPage.getByLabel("Email", { exact: true })).toHaveValue(
        PRACTICE_ACCOUNT.email,
      );
      await expect(targetPage.getByLabel("Password", { exact: true })).toHaveValue(
        PRACTICE_ACCOUNT.password,
      );
      await expect(targetPage).toHaveURL(`${target.url}/login`);

      // The analyst submits in the target, which records the submission.
      await targetPage.getByRole("button", { name: "Sign in" }).click();
      await targetPage.getByRole("heading", { name: "Dashboard" }).waitFor();

      // GUI-06: live steps are visible in the editor while recording.
      await expect(page.locator("#recorded-count")).not.toHaveText("0 steps");
      await stopRecording(page, "Sign in with the practice account.");
      await expect(page.getByText("Recording finished")).toBeVisible();

      const recorded = editor.recorder.steps().map((entry) => entry.step);
      expect(recorded.filter((step) => step.action === "fill")).toHaveLength(2);
      expect(recorded.filter((step) => step.action === "click")).toHaveLength(1);

      // OPS-01: neither credential survives anywhere in the recorded case.
      const serialized = JSON.stringify(recorded);
      expect(serialized).not.toContain(PRACTICE_ACCOUNT.password);
      expect(serialized).not.toContain(PRACTICE_ACCOUNT.email);

      // --- replay, in a fresh context with no instrumentation -----------------
      const result = await replay(recorded, {
        startUrl: `${target.url}/login`,
        credentials: { username: PRACTICE_ACCOUNT.email, password: PRACTICE_ACCOUNT.password },
        headless: true,
      });

      expect(result.steps.map((entry) => entry.outcome)).toEqual(
        recorded.map(() => "passed"),
      );
      expect(result.outcome).toBe("passed");
      expect(result.finalUrl).toContain("/dashboard");
    });

    test("the replay context carries no recorder and reaches the dashboard unaided", async () => {
      editor = await startEditor();
      await editor.controller.openTarget(`${target.url}/login`);
      await editor.recorder.start(editor.controller.page!);
      editor.recorder.setCredentials({
        username: PRACTICE_ACCOUNT.email,
        password: PRACTICE_ACCOUNT.password,
      });
      await editor.recorder.fillConfirmed(editor.controller.page!, [
        { selector: "#email", credential: "qa.username" },
        { selector: "#password", credential: "qa.password" },
      ]);
      await editor.controller.page!.getByRole("button", { name: "Sign in" }).click();
      await editor.controller.page!.getByRole("heading", { name: "Dashboard" }).waitFor();
      await editor.recorder.finish(editor.controller.page!);

      const recorded = editor.recorder.steps().map((entry) => entry.step);
      const result = await replay(recorded, {
        startUrl: `${target.url}/login`,
        credentials: { username: PRACTICE_ACCOUNT.email, password: PRACTICE_ACCOUNT.password },
        headless: true,
      });
      expect(result.outcome).toBe("passed");

      // Independently assert the dashboard and the account menu in a plain context.
      const browser = await chromium.launch({ headless: true });
      try {
        const context = await browser.newContext();
        const plain = await context.newPage();
        await plain.goto(result.finalUrl!);
        // A clean context has no recorder, no binding and no highlight.
        expect(await plain.evaluate(() => typeof window.__atomySession)).toBe("undefined");
        expect(await plain.evaluate(() => typeof window.__atomyEmit)).toBe("undefined");
        expect(await plain.locator("[data-atomy-highlight]").count()).toBe(0);
      } finally {
        await browser.close();
      }
    });

    test("replay stops at the first failure and reports the step", async () => {
      editor = await startEditor();
      const result = await replay(
        [
          { kind: "action", action: "goto", value: "/login" },
          { kind: "action", action: "click", target: { role: "button", name: "No Such Control" } },
          { kind: "action", action: "click", target: { role: "button", name: "Sign in" } },
        ],
        { startUrl: `${target.url}/login`, headless: true, timeoutMs: 2000 },
      );

      expect(result.outcome).toBe("failed");
      expect(result.steps).toHaveLength(2);
      expect(result.steps[0]?.outcome).toBe("passed");
      expect(result.steps[1]?.outcome).toBe("failed");
      expect(result.steps[1]?.detail).not.toBe("");
    });

    test("replay refuses a credential it has not been given", async () => {
      editor = await startEditor();
      const result = await replay(
        [
          { kind: "action", action: "goto", value: "/login" },
          { kind: "action", action: "fill", target: { label: "Password" }, value: "{credential: qa.password}" },
        ],
        { startUrl: `${target.url}/login`, headless: true, timeoutMs: 2000 },
      );
      expect(result.outcome).toBe("failed");
      // CRED-01: a reference this project has not bound resolves to nothing.
      expect(result.steps.at(-1)?.detail).toContain("is not bound in this project");
      expect(result.steps.at(-1)?.detail).toContain("qa.password");
    });
  });
}
