import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WorkspaceStore } from "@atomy/backend";
import type { BlockDefinition } from "@atomy/core";
import { startEditor, stopRecording, type RunningEditor } from "../support/editor.js";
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
      await expect.poll(() => editor.recorder.mode).toBe("recording");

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
      const fills = () => editor.recorder.steps().filter((entry) => entry.step.action === "fill");
      await expect.poll(() => fills().length).toBe(2);
      const steps = editor.recorder.steps();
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
      await expect.poll(() => editor.recorder.mode).toBe("recording");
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
      await expect.poll(() => editor.recorder.mode).toBe("recording");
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
      await expect.poll(() => editor.recorder.mode).toBe("recording");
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
      await expect.poll(() => editor.recorder.mode).toBe("recording");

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
      await expect.poll(() => editor.recorder.mode).toBe("recording");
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
      await expect.poll(() => editor.recorder.mode).toBe("recording");
      await targetPage.getByRole("button", { name: "Show recovery options" }).click();
      await expect(targetPage.getByLabel("Recovery email")).toBeVisible();
    });
  });
}

// ---------------------------------------------------------------------------
// ST-9.2: an insertion that fails leaves the recording alone and waits.
// ---------------------------------------------------------------------------

/** NAV-01: the self-starting Login block the second case reuses. */
function loginBlockDefinition(uuid: string, url: string): Omit<BlockDefinition, "revisionId"> {
  return {
    schemaVersion: 1,
    kind: "block",
    uuid,
    id: "BLK-LOGIN",
    name: "Login",
    description: "Sign in with the practice account.",
    inputs: [
      { name: "qa-username", type: "credential", required: true },
      { name: "qa-password", type: "credential", required: true },
    ],
    steps: [
      { id: "open", kind: "action", enabled: true, action: "goto", value: `${url}/login` },
      {
        id: "user",
        kind: "action",
        enabled: true,
        action: "fill",
        target: { label: "Email" },
        value: "{input: qa-username}",
      },
      {
        id: "secret",
        kind: "action",
        enabled: true,
        action: "fill",
        target: { label: "Password" },
        value: "{input: qa-password}",
      },
      {
        id: "submit",
        kind: "action",
        enabled: true,
        action: "click",
        target: { role: "button", name: "Sign in" },
      },
    ],
  };
}

test.describe("recovering from a failed insertion (ST-9.2, MVP-26)", () => {
  let editor: RunningEditor;
  let root: string;
  let store: WorkspaceStore;

  test.beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "atomy-reuse-"));
    store = new WorkspaceStore(join(root, "workspace.sqlite"));
  });

  test.afterEach(async () => {
    await editor?.stop();
    store.close();
    rmSync(root, { recursive: true, force: true });
  });

  /**
   * The story's starting point: this site sends a signed-in visitor away from the
   * sign-in page, and the analyst is already signed in when recording begins.
   */
  async function alreadySignedIn(page: Page): Promise<Page> {
    editor = await startEditor({ store });
    const uuid = store.createBlock(editor.workspaceId, "BLK-LOGIN", "Login");
    store.saveBlock(uuid, {
      ...loginBlockDefinition(uuid, VITE_URL),
      revisionId: randomUUID(),
    });

    await page.goto(editor.url);
    await setCredentials(page);
    await openTarget(page, `${VITE_URL}/fixtures`);
    const target = editor.controller.page!;
    await target.getByLabel("Send signed-in visitors off the sign-in page").check();

    await target.goto(`${VITE_URL}/login`);
    await target.getByLabel("Email", { exact: true }).fill(PRACTICE_ACCOUNT.email);
    await target.getByLabel("Password", { exact: true }).fill(PRACTICE_ACCOUNT.password);
    await target.getByRole("button", { name: "Sign in" }).click();
    await target.getByRole("heading", { name: "Dashboard" }).waitFor();

    await page.getByRole("button", { name: "Record", exact: true }).click();
    await expect.poll(() => editor.recorder.mode).toBe("recording");
    return target;
  }

  async function insertLogin(page: Page): Promise<void> {
    await page.getByRole("button", { name: "Blocks", exact: true }).click();
    await page.getByRole("button", { name: "Open BLK-LOGIN" }).click();
    await page.getByRole("button", { name: "Insert this block" }).click();
  }

  /** Operations actually captured, leaving out the suggested opening navigation. */
  function captured(): readonly unknown[] {
    return editor.recorder.steps().filter((entry) => entry.sequences.length > 0);
  }

  async function signOutByHand(target: Page): Promise<void> {
    await target.getByRole("button", { name: "Account menu" }).click();
    await target.getByRole("menuitem", { name: "Sign out" }).click();
    await target.getByRole("heading", { name: "Sign in" }).waitFor();
  }

  test("names the action and the page, keeps the recording and waits for a resume", async ({
    page,
  }) => {
    const target = await alreadySignedIn(page);
    await insertLogin(page);

    // MVP-26: Email is not on the page the redirect landed on, so the operation
    // runs out its own timeout before the insertion gives up.
    await expect.poll(() => editor.recorder.mode, { timeout: 30_000 }).toBe("paused");
    await editor.panel.waitForTitle("Login stopped");
    await editor.panel.waitForText("Couldn’t find Email on /dashboard.");
    const stopped = page.locator("#insertion-summary");
    await expect(stopped).toContainText("Login stopped at action 2");
    await expect(stopped).toContainText("Email");
    await expect(page.locator("#insertion-reason")).toContainText("/dashboard");

    // Nothing partial: no reference, no navigation, nothing pending at all.
    expect(captured()).toEqual([]);
    expect(editor.recorder.pendingOperations).toBe(0);
    // No reset and no automatic retry: the browser is where the block left it.
    expect(new URL(target.url()).pathname).toBe("/dashboard");

    // --- correcting the page by hand records nothing and flags no gap --------
    await signOutByHand(target);
    expect(editor.recorder.mode).toBe("paused");
    expect(captured()).toEqual([]);
    expect(editor.recorder.snapshot().gapFlagged).toBe(false);

    // --- resuming is explicit, and the retry succeeds ------------------------
    await page.getByRole("button", { name: "Resume", exact: true }).click();
    await expect.poll(() => editor.recorder.mode).toBe("recording");
    await expect(page.locator("#insertion-summary")).toHaveCount(0);

    await insertLogin(page);
    await expect.poll(() => editor.recorder.pendingOperations).toBe(1);
    await target.getByRole("heading", { name: "Dashboard" }).waitFor();
    const recorded = editor.recorder.steps();
    expect(recorded).toHaveLength(1);
    expect(recorded[0]!.step.kind).toBe("block");

    await page.locator("#save-step").click();
    await editor.panel.waitForTitle("Save Step 1");
    expect(await editor.panel.value("Instruction")).toBe("Sign in with the practice account.");
    await editor.panel.click("Save Step");

    // --- the rest of the story's case, then saved ---------------------------
    await target.getByRole("button", { name: "Account menu" }).click();
    await target.getByRole("menuitem", { name: "Profile" }).click();
    await target.getByRole("heading", { name: "Profile" }).waitFor();
    await stopRecording(editor, page, "Open my profile.");
    await page.getByRole("button", { name: "Insert recorded steps" }).click();

    await page.locator("#publish-title").fill("View profile");
    await page.locator("#publish-tcid").fill("ACC-002");
    await page.locator("#publish-new-group").fill("Accounts");
    await page.locator("#publish-recording").click();
    await expect.poll(() => store.listCases(editor.workspaceId, {}).length).toBe(1);

    // MVP-26: exactly one use of Login, and the failed attempt left nothing.
    const saved = store.listCases(editor.workspaceId, {})[0]!;
    const steps = store.readActive(saved.uuid)!.sections.flatMap((section) => section.steps);
    expect(steps.filter((step) => step.kind === "block")).toHaveLength(1);
    expect(steps.filter((step) => step.action === "goto")).toHaveLength(0);
    expect(steps.some((step) => step.kind === "manual")).toBe(false);
  });

  test("continuing without retrying saves a case that carries no trace of it", async ({ page }) => {
    const target = await alreadySignedIn(page);
    await insertLogin(page);
    await expect.poll(() => editor.recorder.mode, { timeout: 30_000 }).toBe("paused");

    // The analyst puts the page right and carries on rather than inserting again.
    await signOutByHand(target);
    await page.getByRole("button", { name: "Resume", exact: true }).click();
    await expect.poll(() => editor.recorder.mode).toBe("recording");

    await target.getByRole("button", { name: "Show recovery options" }).click();
    await stopRecording(editor, page, "Open the recovery options.");
    await page.getByRole("button", { name: "Insert recorded steps" }).click();

    await page.locator("#publish-title").fill("Recover an account");
    await page.locator("#publish-tcid").fill("ACC-003");
    await page.locator("#publish-recording").click();
    await expect.poll(() => store.listCases(editor.workspaceId, {}).length).toBe(1);

    const saved = store.listCases(editor.workspaceId, {})[0]!;
    const steps = store.readActive(saved.uuid)!.sections.flatMap((section) => section.steps);
    // NAV-01: the failed insertion left no reference and no navigation of its own.
    // The one opening navigation is where recording began, not where the block went.
    expect(steps.filter((step) => step.kind === "block")).toHaveLength(0);
    const opens = steps.filter((step) => step.action === "goto");
    expect(opens).toHaveLength(1);
    expect(new URL(opens[0]!.value!).pathname).toBe("/dashboard");
    expect(steps.some((step) => step.kind === "manual")).toBe(false);
    expect(steps.filter((step) => step.action === "click")).toHaveLength(1);
  });
});
