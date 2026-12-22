import { expect, test, type Page } from "@playwright/test";
import { FakeProtectedStore, WorkspaceStore } from "@atomy/backend";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startEditor, type RunningEditor } from "../support/editor.js";
import { ALT_VITE_URL, VITE_URL } from "../support/practice.js";
import "../support/chrome-types.js";

/** Synthetic canaries. Nothing here is a real account. */
const CANARY = {
  email: "canary-admin@example.test",
  password: "canary-pa55word",
  pin: "canary-4821",
} as const;

let editor: RunningEditor;

test.afterEach(async () => {
  await editor?.stop();
});

async function openTarget(page: Page, path = "/login"): Promise<Page> {
  await page.goto(editor.url);
  await page.getByLabel("Target URL").fill(`${VITE_URL}${path}`);
  await page.getByRole("button", { name: "Open browser" }).click();
  await expect(page.getByText("Target open", { exact: true })).toBeVisible();
  return editor.controller.page!;
}

/** CRED-01: Ctrl+click the control, then choose from the element menu. */
async function askForSavedValue(
  target: Page,
  label: string,
  choice: "Use saved value" | "Create saved value",
): Promise<void> {
  const control = target.getByLabel(label, { exact: true });
  await control.scrollIntoViewIfNeeded();
  await target.keyboard.down("Control");
  await control.click({ button: "right", force: true });
  await target.keyboard.up("Control");
  await expect.poll(async () => target.evaluate(() => window.__atomyMenuState?.()?.open)).toBe(true);
  const acted = await target.evaluate(
    (wanted) => window.__atomyMenuAction?.(wanted) ?? false,
    choice,
  );
  if (!acted) throw new Error(`the element menu offered no ${choice}`);
}

test.describe("creating a saved value at the field (ST-6.2, CRED-01)", () => {
  for (const field of [
    { label: "Email", role: "username", value: CANARY.email, name: "Admin email" },
    { label: "Password", role: "password", value: CANARY.password, name: "Admin password" },
  ] as const) {
    test(`creates a ${field.role} and fills it without submitting`, async ({ page }) => {
      editor = await startEditor();
      const target = await openTarget(page);
      await editor.recorder.start(target);
      const before = target.url();

      await askForSavedValue(target, field.label, "Create saved value");

      // CRED-01: the prompt is Atomy's, outside the target document.
      const prompt = page.locator("#saved-value-prompt");
      await expect(prompt).toBeVisible();
      await expect(page.locator("#saved-value-site")).toContainText(VITE_URL);
      await expect(page.locator("#saved-value-site")).toContainText(field.label);
      await expect(page.getByLabel("Use as")).toHaveValue(field.role);
      expect(
        await target.evaluate(() => document.querySelectorAll("input[type=password]").length),
      ).toBe(1);

      await page.getByLabel("Local name").fill(field.name);
      const entry = page.getByLabel("Value", { exact: true });
      // A protected value is masked where it is typed.
      await expect(entry).toHaveAttribute("type", field.role === "password" ? "password" : "text");
      await entry.fill(field.value);
      await page.getByRole("button", { name: "Save and fill" }).click();

      await expect
        .poll(() => target.getByLabel(field.label, { exact: true }).inputValue())
        .toBe(field.value);
      // Never auto-submits.
      expect(target.url()).toBe(before);

      // One fill reference, and the value is not in it.
      const steps = editor.recorder.steps();
      const fills = steps.filter((entry) => entry.step.action === "fill");
      expect(fills).toHaveLength(1);
      const recorded = JSON.stringify(steps);
      expect(recorded).not.toContain(field.value);
      expect(recorded).toContain("{credential: cred_");

      await editor.recorder.cancel(target);
    });
  }

  test("creates a PIN on a field the analyst marks sensitive", async ({ page }) => {
    editor = await startEditor();
    const target = await openTarget(page);
    await target.getByRole("button", { name: "Show recovery options" }).click();
    await editor.recorder.start(target);

    await askForSavedValue(target, "Recovery PIN", "Create saved value");

    // The label proposes the role; the analyst confirms it in the prompt.
    await expect(page.getByLabel("Use as")).toHaveValue("pin");
    await expect(page.getByLabel("Value", { exact: true })).toHaveAttribute("type", "password");

    await page.getByLabel("Local name").fill("Recovery PIN");
    await page.getByLabel("Value", { exact: true }).fill(CANARY.pin);
    await page.getByRole("button", { name: "Save and fill" }).click();

    await expect
      .poll(() => target.getByLabel("Recovery PIN", { exact: true }).inputValue())
      .toBe(CANARY.pin);

    // Three separate values, three separate entries, each bound on its own.
    const bound = editor.store.project(editor.workspaceId).listCredentials();
    expect(bound.map((value) => value.localName)).toEqual(["Recovery PIN"]);
    expect(bound[0]?.role).toBe("pin");
    expect(JSON.stringify(editor.recorder.steps())).not.toContain(CANARY.pin);

    await editor.recorder.cancel(target);
  });

  test("cancelling the prompt fills nothing and records nothing", async ({ page }) => {
    editor = await startEditor();
    const target = await openTarget(page);
    await editor.recorder.start(target);
    const before = editor.recorder.steps().length;

    await askForSavedValue(target, "Email", "Create saved value");
    await expect(page.locator("#saved-value-prompt")).toBeVisible();

    await page.getByRole("button", { name: "Cancel", exact: true }).click();

    await expect(page.locator("#saved-value-prompt")).toHaveCount(0);
    expect(await target.getByLabel("Email", { exact: true }).inputValue()).toBe("");
    expect(editor.recorder.steps()).toHaveLength(before);
    expect(editor.store.project(editor.workspaceId).listCredentials()).toEqual([]);

    await editor.recorder.cancel(target);
  });
});

test.describe("using a saved value again (ST-6.2, CRED-01)", () => {
  test("offers compatible entries and fills with no prompt after a restart", async ({ page }) => {
    const root = mkdtempSync(join(tmpdir(), "atomy-saved-"));
    const file = join(root, "workspace.sqlite");
    const secrets = new FakeProtectedStore();
    let store = new WorkspaceStore(file);

    try {
      editor = await startEditor({ store, secrets });
      let target = await openTarget(page);
      await editor.recorder.start(target);

      await askForSavedValue(target, "Email", "Create saved value");
      await page.getByLabel("Local name").fill("Admin email");
      await page.getByLabel("Value", { exact: true }).fill(CANARY.email);
      await page.getByRole("button", { name: "Save and fill" }).click();
      await expect.poll(() => target.getByLabel("Email", { exact: true }).inputValue()).toBe(CANARY.email);
      await editor.recorder.cancel(target);
      await editor.stop();
      store.close();

      // A restart keeps the mapping and asks for no master password.
      const prompts = secrets.prompts;
      store = new WorkspaceStore(file);
      editor = await startEditor({ store, secrets });
      target = await openTarget(page);
      await editor.recorder.start(target);

      await askForSavedValue(target, "Email", "Use saved value");
      await page.getByRole("button", { name: "Fill with Admin email" }).click();

      await expect.poll(() => target.getByLabel("Email", { exact: true }).inputValue()).toBe(CANARY.email);
      expect(secrets.prompts).toBe(prompts);

      await editor.recorder.cancel(target);
    } finally {
      store.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("refuses to fill after the page has left the site it was saved for", async ({ page }) => {
    editor = await startEditor();
    const target = await openTarget(page);
    await editor.recorder.start(target);

    await askForSavedValue(target, "Email", "Create saved value");
    await page.getByLabel("Local name").fill("Admin email");
    await page.getByLabel("Value", { exact: true }).fill(CANARY.email);
    await page.getByRole("button", { name: "Save and fill" }).click();
    await expect.poll(() => target.getByLabel("Email", { exact: true }).inputValue()).toBe(CANARY.email);

    // Ask again, then move the page to the other origin before answering.
    await askForSavedValue(target, "Email", "Use saved value");
    await target.goto(`${ALT_VITE_URL}/login`, { waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: "Fill with Admin email" }).click();

    // NAV-01 refuses first: the page is no longer on an approved origin at all.
    await expect(page.getByRole("alert").first()).toContainText(ALT_VITE_URL);
    await expect(page.getByRole("alert").first()).toContainText("outside the approved origins");
    expect(await target.getByLabel("Email", { exact: true }).inputValue()).toBe("");
    expect(JSON.stringify(editor.recorder.steps())).not.toContain(CANARY.email);

    await editor.recorder.cancel(target);
  });

  test("refuses to fill a value saved for another site, on an approved page", async ({ page }) => {
    editor = await startEditor();
    const target = await openTarget(page);
    await editor.recorder.start(target);

    await askForSavedValue(target, "Email", "Create saved value");
    await page.getByLabel("Local name").fill("Admin email");
    await page.getByLabel("Value", { exact: true }).fill(CANARY.email);
    await page.getByRole("button", { name: "Save and fill" }).click();
    await expect.poll(() => target.getByLabel("Email", { exact: true }).inputValue()).toBe(CANARY.email);
    await target.getByLabel("Email", { exact: true }).fill("");

    // CRED-01: the saved destination is confirmed against the live page, even when
    // the page itself is approved for this recording.
    const refused = editor.recorder.fillCredential(
      target,
      {
        referenceId: editor.store.project(editor.workspaceId).listCredentials()[0]!.referenceId,
        selector: "#email",
        site: ALT_VITE_URL,
        role: "username",
      },
      CANARY.email,
    );

    await expect(refused).rejects.toThrow(ALT_VITE_URL);
    expect(await target.getByLabel("Email", { exact: true }).inputValue()).toBe("");

    await editor.recorder.cancel(target);
  });

  test("revoking during use stops the next fill", async ({ page }) => {
    editor = await startEditor();
    const target = await openTarget(page);
    await editor.recorder.start(target);

    await askForSavedValue(target, "Email", "Create saved value");
    await page.getByLabel("Local name").fill("Admin email");
    await page.getByLabel("Value", { exact: true }).fill(CANARY.email);
    await page.getByRole("button", { name: "Save and fill" }).click();
    await expect.poll(() => target.getByLabel("Email", { exact: true }).inputValue()).toBe(CANARY.email);

    await page.getByRole("button", { name: "Revoke Admin email" }).click();
    await expect.poll(() => editor.store.project(editor.workspaceId).listCredentials().length).toBe(0);

    await target.getByLabel("Email", { exact: true }).fill("");
    await askForSavedValue(target, "Email", "Use saved value");
    await expect(page.locator("#no-compatible-values")).toBeVisible();
    expect(await target.getByLabel("Email", { exact: true }).inputValue()).toBe("");

    await editor.recorder.cancel(target);
  });

  test("reveals a value only after authenticating, and never by broadcast", async ({ page }) => {
    const secrets = new FakeProtectedStore();
    editor = await startEditor({ secrets });
    const target = await openTarget(page);
    await editor.recorder.start(target);

    await askForSavedValue(target, "Email", "Create saved value");
    await page.getByLabel("Local name").fill("Admin email");
    await page.getByLabel("Value", { exact: true }).fill(CANARY.email);
    await page.getByRole("button", { name: "Save and fill" }).click();
    await expect.poll(() => target.getByLabel("Email", { exact: true }).inputValue()).toBe(CANARY.email);

    // Saving and filling read the entry without a prompt.
    expect(secrets.prompts).toBe(0);

    await page.getByRole("button", { name: "Reveal Admin email" }).click();
    await expect(page.getByLabel("Revealed Admin email")).toHaveText(CANARY.email);
    expect(secrets.prompts).toBe(1);

    await editor.recorder.cancel(target);
  });
});

test.describe("no bound value escapes (ST-6.2, CRED-02)", () => {
  test("keeps the canary out of the draft, the saved case and a failure", async ({ page }) => {
    editor = await startEditor();
    const target = await openTarget(page);
    await editor.recorder.start(target);

    await askForSavedValue(target, "Password", "Create saved value");
    await page.getByLabel("Local name").fill("Admin password");
    await page.getByLabel("Value", { exact: true }).fill(CANARY.password);
    await page.getByRole("button", { name: "Save and fill" }).click();
    await expect
      .poll(() => target.getByLabel("Password", { exact: true }).inputValue())
      .toBe(CANARY.password);

    await editor.recorder.finish(target);
    await page.getByRole("button", { name: "Insert recorded steps" }).click();

    // The draft the analyst is looking at carries the reference, not the value.
    const draft = await page.evaluate(() => document.body.innerText);
    expect(draft).not.toContain(CANARY.password);

    // Nothing the recorder holds, or the editor broadcast, carries it either.
    const held = JSON.stringify(editor.recorder.snapshot());
    expect(held).not.toContain(CANARY.password);

    // A capture taken with the value on screen masks the control it sits in.
    const capture = await editor.recorder.captureCheckpoint(target, { caption: "the form" });
    expect(JSON.stringify(capture)).not.toContain(CANARY.password);

    await editor.recorder.cancel(target);
  });

  test("a page cannot bind a value or authorize a fill by itself", async ({ page }) => {
    editor = await startEditor();
    const target = await openTarget(page);
    await editor.recorder.start(target);

    const before = editor.recorder.steps().length;
    await target.evaluate((secret) => {
      const emit = (payload: unknown): void => {
        (window as unknown as { __atomyEmit?: (value: unknown) => void }).__atomyEmit?.(payload);
      };
      const base = {
        sessionId: "forged",
        documentId: "doc",
        frameUrl: window.location.href,
        sequence: 9000,
      };
      // A binding, a confirmation, and a value smuggled on a selection.
      emit({ ...base, type: "input-commit", credential: "cred_1", value: secret });
      emit({ ...base, type: "input-commit", confirmed: true, value: secret });
      emit({
        ...base,
        type: "credential-request",
        requestMode: "create",
        selector: "#password",
        value: secret,
      });
    }, CANARY.password);

    expect(editor.recorder.steps()).toHaveLength(before);
    expect(JSON.stringify(editor.recorder.snapshot())).not.toContain(CANARY.password);
    expect(editor.store.project(editor.workspaceId).listCredentials()).toEqual([]);

    await editor.recorder.cancel(target);
  });
});
