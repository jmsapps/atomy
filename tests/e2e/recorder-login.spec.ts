import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WorkspaceStore } from "@atomy/backend";
import type { BlockDefinition } from "@atomy/core";
import { publishCase, saveStep, startEditor, type RunningEditor } from "../support/editor.js";
import { PRACTICE_ACCOUNT, ALT_VITE_URL, VITE_URL } from "../support/practice.js";

const TARGETS = [
  { name: "Vite React", url: VITE_URL },
] as const;

const LOGIN_FIELDS = [
  { selector: "#email", credential: "qa.username" },
  { selector: "#password", credential: "qa.password" },
] as const;

async function recordAt(editor: RunningEditor, url: string): Promise<Page> {
  editor.recorder.setCredentials({ username: PRACTICE_ACCOUNT.email, password: PRACTICE_ACCOUNT.password });
  await editor.controller.openTarget(url);
  await editor.panel.press("Record");
  expect(editor.recorder.mode).toBe("recording");
  return editor.controller.page!;
}

for (const target of TARGETS) {
  test.describe(`${target.name} confirmed login fills (ST-5.3)`, () => {
    let editor: RunningEditor;

    test.afterEach(async () => {
      await editor?.stop();
    });

    test("fills exactly the confirmed fields and never submits (FORM-03)", async () => {
      editor = await startEditor();
      const targetPage = await recordAt(editor, `${target.url}/login`);

      // FORM-02: a password control is always bound to the session password, and the
      // sole email field in a login form is proposed as the session username.
      const candidates = await editor.recorder.discoverFields(targetPage);
      expect(candidates.find((candidate) => candidate.label === "Email")?.proposed).toBe("qa.username");
      expect(candidates.find((candidate) => candidate.label === "Password")?.proposed).toBe("qa.password");

      await editor.recorder.fillConfirmed(targetPage, LOGIN_FIELDS);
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

    test("refuses to fill after the origin changes", async () => {
      editor = await startEditor();
      const targetPage = await recordAt(editor, `${target.url}/login`);
      await targetPage.goto(`${ALT_VITE_URL}/login`);

      await expect(editor.recorder.fillConfirmed(targetPage, LOGIN_FIELDS)).rejects.toThrow(
        "outside the approved origins",
      );
      await expect(targetPage.getByLabel("Email", { exact: true })).toHaveValue("");
    });

    test("clearing credentials blocks any further fill (FORM-05)", async () => {
      editor = await startEditor();
      const targetPage = await recordAt(editor, `${target.url}/login`);
      editor.recorder.clearCredentials();
      expect(editor.recorder.hasCredentials).toBe(false);

      await expect(editor.recorder.fillConfirmed(targetPage, LOGIN_FIELDS)).rejects.toThrow(
        "No session credentials are set.",
      );
      await expect(targetPage.getByLabel("Email", { exact: true })).toHaveValue("");
    });

    test("never offers a hidden, disabled or read-only control (FORM-02)", async () => {
      editor = await startEditor();
      const targetPage = await recordAt(editor, `${target.url}/login`);
      await targetPage.getByRole("button", { name: "Show recovery options" }).click();
      await targetPage.getByLabel("Recovery reference").waitFor();

      const candidates = await editor.recorder.discoverFields(targetPage);
      expect(candidates.find((candidate) => candidate.selector === "#form-token")).toMatchObject({
        hidden: true,
        editable: false,
        proposed: null,
      });
      expect(candidates.find((candidate) => candidate.label === "Recovery reference")).toMatchObject({
        readOnly: true,
        editable: false,
        proposed: null,
      });
    });
  });

  test.describe(`${target.name} inspection without acting (ST-5.5)`, () => {
    let editor: RunningEditor;

    test.afterEach(async () => {
      await editor?.stop();
    });

    async function startPicking(): Promise<void> {
      await editor.panel.press("Expand recorder");
      await editor.panel.click("Pick element");
    }

    test("inspecting a control highlights it without activating it (FW-03)", async () => {
      editor = await startEditor();
      const targetPage = await recordAt(editor, `${target.url}/login`);

      // Sign in on the target, so inspection runs against a signed-in page.
      await targetPage.getByLabel("Email", { exact: true }).fill(PRACTICE_ACCOUNT.email);
      await targetPage.getByLabel("Password", { exact: true }).fill(PRACTICE_ACCOUNT.password);
      await targetPage.getByRole("button", { name: "Sign in" }).click();
      await targetPage.getByRole("heading", { name: "Dashboard" }).waitFor();

      await expect.poll(() => editor.recorder.steps().length).toBeGreaterThan(2);
      const before = editor.recorder.steps().length;

      await startPicking();
      await targetPage.getByRole("button", { name: "Account menu" }).hover();
      await expect(targetPage.locator("[data-atomy-highlight]")).toBeVisible();
      await targetPage.getByRole("button", { name: "Account menu" }).click();
      await editor.panel.waitForScreen("check");

      // The menu did not open and no step was created.
      await expect(targetPage.getByRole("menu")).toHaveCount(0);
      expect(editor.recorder.steps()).toHaveLength(before);
      await editor.panel.click("Cancel");
      expect(editor.recorder.steps()).toHaveLength(before);

      await targetPage.getByRole("button", { name: "Account menu" }).click();
      await expect(targetPage.getByRole("menu")).toBeVisible();
      await expect.poll(() => editor.recorder.steps().length).toBe(before + 1);
    });

    test("leaves the page usable and its banners intact after inspection", async () => {
      editor = await startEditor();
      const targetPage = await recordAt(editor, `${target.url}/login`);

      const bannerBefore = await targetPage.locator("#practice-banner").boundingBox();

      await startPicking();
      await targetPage.getByRole("button", { name: "Sign in" }).hover();
      await expect(targetPage.locator("[data-atomy-highlight]")).toBeVisible();

      // Escape cancels the selection and clears the highlight.
      await targetPage.keyboard.press("Escape");
      await expect(targetPage.locator("[data-atomy-highlight]")).toBeHidden();

      const bannerAfter = await targetPage.locator("#practice-banner").boundingBox();
      expect(bannerAfter!.y).toBeCloseTo(bannerBefore!.y, 0);
      expect(bannerAfter!.height).toBeCloseTo(bannerBefore!.height, 0);

      expect(editor.recorder.mode).toBe("recording");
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
    inputs: [],
    steps: [
      { id: "open", kind: "action", enabled: true, action: "goto", value: `${url}/login` },
      {
        id: "user",
        kind: "action",
        enabled: true,
        action: "fill",
        target: { label: "Email" },
        value: "{credential: qa.username}",
      },
      {
        id: "secret",
        kind: "action",
        enabled: true,
        action: "fill",
        target: { label: "Password" },
        value: "{credential: qa.password}",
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
  async function alreadySignedIn(): Promise<Page> {
    editor = await startEditor({ store });
    const uuid = store.createBlock(editor.workspaceId, "BLK-LOGIN", "Login");
    store.saveBlock(uuid, {
      ...loginBlockDefinition(uuid, VITE_URL),
      revisionId: randomUUID(),
    });

    editor.recorder.setCredentials({ username: PRACTICE_ACCOUNT.email, password: PRACTICE_ACCOUNT.password });
    await editor.controller.openTarget(`${VITE_URL}/fixtures`);
    const target = editor.controller.page!;
    await target.getByLabel("Send signed-in visitors off the sign-in page").check();

    await target.goto(`${VITE_URL}/login`);
    await target.getByLabel("Email", { exact: true }).fill(PRACTICE_ACCOUNT.email);
    await target.getByLabel("Password", { exact: true }).fill(PRACTICE_ACCOUNT.password);
    await target.getByRole("button", { name: "Sign in" }).click();
    await target.getByRole("heading", { name: "Dashboard" }).waitFor();

    await editor.panel.press("Record");
    expect(editor.recorder.mode).toBe("recording");
    return target;
  }

  async function insertLogin(): Promise<void> {
    const { panel } = editor;
    await panel.press("Expand recorder");
    await panel.click("Insert");
    await panel.waitForScreen("insert");
    const { controls } = await panel.read();
    await panel.check(controls.find((control) => control.name.startsWith("Login"))!.name);
    await panel.click("Insert");
  }

  async function resumeAfterFixing(): Promise<void> {
    await editor.panel.click("Resume");
    await expect.poll(() => editor.recorder.mode).toBe("recording");
    expect(editor.recorder.insertion).toBeNull();
  }

  function savedSteps() {
    const [saved] = store.listCases(editor.workspaceId, {});
    return store.readActive(saved!.uuid)!.sections.flatMap((section) => section.steps);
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

  test("names the action and the page, keeps the recording and waits for a resume", async () => {
    const target = await alreadySignedIn();
    await insertLogin();

    // MVP-26: Email is not on the page the redirect landed on, so the operation
    // runs out its own timeout before the insertion gives up.
    await expect.poll(() => editor.recorder.mode, { timeout: 30_000 }).toBe("paused");
    await editor.panel.waitForTitle("Login stopped");
    await editor.panel.waitForText("Couldn’t find Email on /dashboard.");
    await editor.panel.waitForText("Action 2");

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
    await resumeAfterFixing();

    await insertLogin();
    await expect.poll(() => editor.recorder.pendingOperations).toBe(1);
    await target.getByRole("heading", { name: "Dashboard" }).waitFor();
    const recorded = editor.recorder.steps();
    expect(recorded).toHaveLength(1);
    expect(recorded[0]!.step.kind).toBe("block");

    await editor.panel.press("Save Step");
    await editor.panel.waitForTitle("Save Step 1");
    expect(await editor.panel.value("Instruction")).toBe("Sign in with the practice account.");
    await editor.panel.click("Save Step");

    // --- the rest of the story's case, then saved ---------------------------
    await target.getByRole("button", { name: "Account menu" }).click();
    await target.getByRole("menuitem", { name: "Profile" }).click();
    await target.getByRole("heading", { name: "Profile" }).waitFor();
    await saveStep(editor, { instruction: "Open my profile." });
    await editor.panel.press("Stop");
    await publishCase(editor, "View profile", "ACC-002", "Accounts");
    expect(store.listCases(editor.workspaceId, {})).toHaveLength(1);
    expect(store.listGroups(editor.workspaceId).map((group) => group.name)).toEqual(["Accounts"]);

    // MVP-26: exactly one use of Login, and the failed attempt left nothing.
    const steps = savedSteps();
    expect(steps.filter((step) => step.kind === "block")).toHaveLength(1);
    expect(steps.filter((step) => step.action === "goto")).toHaveLength(0);
    expect(steps.some((step) => step.kind === "manual")).toBe(false);
  });

  test("continuing without retrying saves a case that carries no trace of it", async () => {
    const target = await alreadySignedIn();
    await insertLogin();
    await expect.poll(() => editor.recorder.mode, { timeout: 30_000 }).toBe("paused");

    // The analyst puts the page right and carries on rather than inserting again.
    await signOutByHand(target);
    await resumeAfterFixing();

    await target.getByRole("button", { name: "Show recovery options" }).click();
    await saveStep(editor, { instruction: "Open the recovery options." });
    await editor.panel.press("Stop");
    await publishCase(editor, "Recover an account", "ACC-003");
    expect(store.listCases(editor.workspaceId, {})).toHaveLength(1);

    const steps = savedSteps();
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
