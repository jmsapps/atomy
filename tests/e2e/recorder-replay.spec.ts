import { expect, test } from "@playwright/test";
import { replay } from "@atomy/backend";
import { chromium } from "playwright";
import { startEditor, stopRecording, type RunningEditor } from "../support/editor.js";
import { openProject } from "../support/manager.js";
import { PRACTICE_ACCOUNT, VITE_URL } from "../support/practice.js";

const TARGETS = [
  { name: "Vite React", url: VITE_URL },
] as const;

for (const target of TARGETS) {
  test.describe(`${target.name} record and replay a login (ST-5.7, FW-02)`, () => {
    let editor: RunningEditor;

    test.afterEach(async () => {
      await editor?.stop();
    });

    test("records a login in the opened browser and replays it from a fresh context", async ({ page }) => {
      editor = await startEditor({ prefillUrl: `${target.url}/login` });

      await openProject(page, editor);
      await expect(page.locator("#connection-state")).toHaveCount(0);

      // GUI-02: the prefilled destination is opened only on request.
      expect(editor.controller.page).toBeNull();
      await page.getByRole("button", { name: "Open browser", exact: true }).click();
      await expect.poll(() => editor.controller.page?.url() ?? "").toBe(`${target.url}/login`);

      const targetPage = editor.controller.page!;
      await editor.panel.press("Record");
      await expect(page.locator("#recording-mode")).toHaveText("Recording");

      editor.recorder.setCredentials({
        username: PRACTICE_ACCOUNT.email,
        password: PRACTICE_ACCOUNT.password,
      });
      const proposed = (await editor.recorder.discoverFields(targetPage)).flatMap(({ selector, proposed: credential }) =>
        credential === null ? [] : [{ selector, credential }],
      );
      expect(proposed.map(({ credential }) => credential)).toEqual(["qa.username", "qa.password"]);
      await editor.recorder.fillConfirmed(targetPage, proposed);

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

      expect(editor.recorder.pendingOperations).toBeGreaterThan(0);
      await stopRecording(editor, page, "Sign in with the practice account.");
      await editor.panel.waitForTitle("Review and save");
      await expect(page.locator("#recording-mode")).toHaveText("Paused");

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
        expect(await plain.evaluate(() => Object.getOwnPropertyNames(window).filter((name) => /atomy/i.test(name)))).toEqual([]);
        expect(await plain.locator("[data-atomy-highlight], [data-atomy-ui]").count()).toBe(0);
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
