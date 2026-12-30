import { expect, test, type Page } from "@playwright/test";
import { freezePlan } from "@atomy/core";
import { FakeProtectedStore, bridgeFor, runBatch, runCase, SavedValues, WorkspaceStore } from "@atomy/backend";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { seedPracticeLibrary } from "../../fixtures/m7/seed-practice-library.mjs";
import { openAt, publishCase, startEditor, stopRecording, type RunningEditor } from "../support/editor.js";
import {
  editCase,
  expectOutcome,
  goBack,
  openBrowserAt,
  openProject,
  openTool,
  runCase as runFromRow,
  stepRows,
} from "../support/manager.js";
import { ALT_VITE_URL, PRACTICE_ACCOUNT, VITE_URL } from "../support/practice.js";
import { connectValue, useEnvironment } from "../support/environments.js";

/** Synthetic canaries. Nothing here is a real account. */
const CANARY = {
  email: "canary-admin@example.test",
  password: "canary-pa55word",
  pin: "canary-4821",
} as const;

test.use({ trace: "off", screenshot: "off", video: "off" });

let editor: RunningEditor;

test.afterEach(async () => {
  await editor?.stop();
});

async function openTarget(page: Page, path = "/login"): Promise<Page> {
  await openProject(page, editor);
  await openBrowserAt(page, editor, `${VITE_URL}${path}`);
  return editor.controller.page!;
}

async function saveInPanel(name: string, value: string): Promise<void> {
  await editor.panel.fill("Name in your vault", name);
  await editor.panel.fill("Value", value);
  await editor.panel.click("Save and fill");
}

function valueInputType(): Promise<string> {
  return editor.controller.desk!.host!.evaluate("panel", `document.querySelector("input[name=value]").type`);
}

async function refusal(): Promise<string> {
  const surfaces = await Promise.all(
    (["panel", "toast"] as const).map((surface) => editor.panel.read(surface).catch(() => null)),
  );
  return surfaces.map((surface) => surface?.text ?? "").join(" ");
}

function recordedFills(): number {
  return editor.recorder.steps().filter((entry) => entry.step.action === "fill").length;
}

async function saveAndFill(page: Page, target: Page, label: string, name: string, value: string): Promise<void> {
  await askForSavedValue(target, label, "Create saved value");
  await saveInPanel(name, value);
  await expect.poll(() => target.getByLabel(label, { exact: true }).inputValue()).toBe(value);
}

async function manage(page: Page, name: string): Promise<void> {
  await openTool(page, "Saved values");
  await page.getByRole("button", { name: `Manage ${name}` }).click();
}

async function storeValue(name: string, value: string, field: string, site: string = VITE_URL): Promise<string> {
  const id = `cred_${String(editor.store.project(editor.workspaceId).listCredentials().length + 1).padStart(32, "0")}`;
  const handle = `value-${id}`;
  await editor.secrets.write(handle, value);
  connectValue(
    editor.store.project(editor.workspaceId),
    { id, role: field === "Email" ? "username" : "password", site, field },
    name,
    handle,
  );
  return id;
}

/** CRED-01: Ctrl+click the control, then choose from the element menu. */
async function askForSavedValue(
  target: Page,
  label: string,
  choice: "Use saved value" | "Create saved value",
): Promise<void> {
  const control = target.getByLabel(label, { exact: true });
  await control.scrollIntoViewIfNeeded();
  await editor.panel.pick(control);
  await editor.panel.click(choice);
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

      const { controls, text } = await editor.panel.read();
      expect(text).toContain(`Save ${field.label} to your vault`);
      expect(text).toContain(VITE_URL);
      expect(controls.find((control) => control.name === "Use as")?.value).toBe(field.role);
      expect(await valueInputType()).toBe(field.role === "password" ? "password" : "text");
      expect(
        await target.evaluate(() => document.querySelectorAll("input[type=password]").length),
      ).toBe(1);
      await saveInPanel(field.name, field.value);

      await expect
        .poll(() => target.getByLabel(field.label, { exact: true }).inputValue())
        .toBe(field.value);
      // Never auto-submits.
      expect(target.url()).toBe(before);

      // One fill reference, and the value is not in it.
      await expect.poll(recordedFills).toBe(1);
      await editor.panel.waitForText(`${field.label} saved to your vault and filled`, "toast");
      expect(editor.controller.desk!.panelOpen).toBe(false);
      const recorded = JSON.stringify(editor.recorder.steps());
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
    expect(await editor.panel.value("Use as")).toBe("pin");
    expect(await valueInputType()).toBe("password");

    await saveInPanel("Recovery PIN", CANARY.pin);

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
    await editor.panel.waitForTitle("Save Email to your vault");
    await editor.panel.click("Cancel");
    expect(editor.controller.desk!.panelOpen).toBe(false);
    expect(await target.getByLabel("Email", { exact: true }).inputValue()).toBe("");
    expect(editor.recorder.steps()).toHaveLength(before);
    expect(editor.store.project(editor.workspaceId).listCredentials()).toEqual([]);

    await editor.recorder.cancel(target);
  });
});

test.describe("saving sign-in values as they are typed (CRED-01)", () => {
  async function typeSignIn(target: Page): Promise<void> {
    for (const [label, value] of [["Email", PRACTICE_ACCOUNT.email], ["Password", PRACTICE_ACCOUNT.password]] as const) {
      await target.getByLabel(label, { exact: true }).click();
      await target.keyboard.type(value);
    }
    await target.getByRole("button", { name: "Sign in" }).click();
    await target.getByRole("heading", { name: "Dashboard" }).waitFor();
  }

  const fills = () =>
    editor.recorder.steps().filter((entry) => entry.step.action === "fill").map((entry) => entry.step.value);

  test("offers the vault after a typed sign-in and links both values", async () => {
    editor = await startEditor();
    const { panel } = editor;
    await openAt(editor, `${VITE_URL}/login`);
    await panel.press("Record");
    await typeSignIn(editor.controller.page!);

    await panel.waitForText("Save Email and Password to your vault?", "toast");
    await panel.click("Save to vault", "toast");
    await panel.waitForTitle("Save Email to your vault");
    expect(await panel.value("Value")).toBe(PRACTICE_ACCOUNT.email);
    await panel.click("Save to vault");

    await panel.waitForTitle("Save Password to your vault");
    expect(await panel.value("Value")).toBe("");
    await panel.fill("Value", PRACTICE_ACCOUNT.password);
    await panel.click("Save to vault");
    await panel.waitForText("Password saved to your vault", "toast");

    const names = editor.store.project(editor.workspaceId).listCredentials().map((entry) => entry.localName);
    expect([...names].sort()).toEqual(["Email", "Password"]);
    expect(fills()).toEqual([expect.stringMatching(/^\{credential: cred_/), expect.stringMatching(/^\{credential: cred_/)]);
    expect(JSON.stringify(editor.recorder.steps())).not.toContain(PRACTICE_ACCOUNT.email);

    await panel.press("Save Step");
    await panel.waitForTitle("Save Step 1");
    await panel.waitForText("From your vault · Password");
  });

  test("Save Step asks nothing about values, and still shows a password nobody saved", async () => {
    editor = await startEditor();
    const { panel } = editor;
    await openAt(editor, `${VITE_URL}/login`);
    await panel.press("Record");
    await typeSignIn(editor.controller.page!);
    await panel.click("Not now", "toast");

    await panel.press("Save Step");
    await panel.waitForTitle("Save Step 1");
    await panel.waitForText(`Test data · ${PRACTICE_ACCOUNT.email}`);
    await panel.fill("Instruction", "Sign in as an administrator.");
    await panel.click("Save to vault");
    await panel.fill("Value", PRACTICE_ACCOUNT.password);
    await panel.click("Save to vault");

    await panel.waitForTitle("Save Step 1");
    await panel.waitForText("From your vault · Password");
    expect(await panel.value("Instruction")).toBe("Sign in as an administrator.");
    await panel.click("Save Step");
    expect(editor.recorder.boundaries).toHaveLength(1);
  });

  test("replaces what was typed when the same field is then filled from the vault", async () => {
    editor = await startEditor();
    const { panel } = editor;
    await openAt(editor, `${VITE_URL}/login`);
    await panel.press("Record");
    const target = editor.controller.page!;
    await target.getByLabel("Email", { exact: true }).click();
    await target.keyboard.type(PRACTICE_ACCOUNT.email);

    await askForSavedValue(target, "Email", "Create saved value");
    expect(await panel.value("Value")).toBe(PRACTICE_ACCOUNT.email);
    await panel.click("Save and fill");
    await panel.waitForText("Email saved to your vault and filled", "toast");
    expect(editor.recorder.steps().map((entry) => entry.step.action)).toEqual(["goto", "fill"]);
    expect(fills()[0]).toContain("{credential: cred_");
  });

  test("unlocks from the panel and keeps what was entered", async () => {
    const secrets = new FakeProtectedStore();
    editor = await startEditor({ secrets });
    const { panel } = editor;
    await openAt(editor, `${VITE_URL}/login`);
    await panel.press("Record");
    secrets.lock();
    await askForSavedValue(editor.controller.page!, "Email", "Create saved value");
    await panel.waitForText("Your keychain is locked");
    await panel.fill("Value", CANARY.email);
    expect((await panel.read()).buttons.find((button) => button.name === "Save and fill")?.disabled).toBe(true);

    await panel.click("Unlock");
    expect(await panel.value("Value")).toBe(CANARY.email);
    await panel.click("Save and fill");
    await panel.waitForText("Email saved to your vault and filled", "toast");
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
      await saveInPanel("Admin email", CANARY.email);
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
      await editor.panel.click("Use Admin email");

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
    await saveInPanel("Admin email", CANARY.email);
    await expect.poll(() => target.getByLabel("Email", { exact: true }).inputValue()).toBe(CANARY.email);

    // Ask again, then move the page to the other origin before answering.
    await askForSavedValue(target, "Email", "Use saved value");
    await target.goto(`${ALT_VITE_URL}/login`, { waitUntil: "domcontentloaded" });
    await editor.panel.click("Use Admin email");

    // NAV-01 refuses first: the page is no longer on an approved origin at all.
    await editor.panel.waitForText(`Refusing to fill on ${ALT_VITE_URL}: it is outside the approved origins`);
    expect(await target.getByLabel("Email", { exact: true }).inputValue()).toBe("");
    expect(JSON.stringify(editor.recorder.steps())).not.toContain(CANARY.email);

    await editor.recorder.cancel(target);
  });

  test("refuses to fill a value saved for another site, on an approved page", async ({ page }) => {
    editor = await startEditor();
    const target = await openTarget(page);
    await editor.recorder.start(target);
    await askForSavedValue(target, "Email", "Use saved value");

    const refused = editor.recorder.fillCredential(
      target,
      { referenceId: "cred_1", site: ALT_VITE_URL, role: "username" },
      CANARY.email,
    );

    await expect(refused).rejects.toThrow(ALT_VITE_URL);
    expect(await target.getByLabel("Email", { exact: true }).inputValue()).toBe("");
    await editor.recorder.cancel(target);
  });

  for (const change of [
    { name: "the page reloads", apply: async (target: Page) => void (await target.reload({ waitUntil: "domcontentloaded" })) },
    {
      name: "a second matching field appears",
      apply: async (target: Page) =>
        await target.evaluate(() => {
          const field = document.querySelector("#email")!;
          field.after(field.cloneNode());
        }),
    },
    {
      name: "the field moves into a frame",
      apply: async (target: Page) =>
        await target.evaluate(() => {
          const frame = document.createElement("iframe");
          document.body.append(frame);
          frame.contentDocument!.body.append(document.querySelector("#email")!);
        }),
    },
  ]) {
    test(`fills nothing when ${change.name} before the value is confirmed (ST-24.2)`, async ({ page }) => {
      editor = await startEditor();
      await storeValue("Admin email", CANARY.email, "Email");
      const target = await openTarget(page);
      await editor.recorder.start(target);
      await askForSavedValue(target, "Email", "Use saved value");

      await change.apply(target);
      await editor.panel.click("Use Admin email");

      await expect.poll(refusal).toContain("The page changed after you chose Email");
      for (const frame of target.frames()) {
        for (const field of await frame.locator("#email").all()) expect(await field.inputValue()).toBe("");
      }
      expect(recordedFills()).toBe(0);
      await editor.recorder.cancel(target);
    });
  }
});

test.describe("managing saved values (ST-24.2, CRED-01)", () => {
  test("authenticates before showing or changing a value, and says so when refused", async ({ page }) => {
    let accepted = false;
    const secrets = new FakeProtectedStore({ authenticate: () => accepted });
    editor = await startEditor({ secrets });
    const id = await storeValue("Admin password", CANARY.password, "Password");
    await openProject(page, editor);

    await manage(page, "Admin password");
    await expect(page.getByRole("heading", { name: "Saved values are locked" })).toBeVisible();
    await expect(page.getByText("Authenticate to manage Admin password for Practice.")).toBeVisible();
    await page.getByRole("button", { name: "Authenticate", exact: true }).click();
    await expect(page.getByRole("alert")).toHaveText("You weren’t authenticated, so nothing was shown or changed.");
    await expect(page.getByRole("button", { name: "Show" })).toHaveCount(0);

    accepted = true;
    await page.getByRole("button", { name: "Try again" }).click();
    expect(await page.evaluate(() => document.body.innerText)).not.toContain(CANARY.password);
    await page.getByRole("button", { name: "Show" }).click();
    await expect(page.getByLabel("Value of Admin password")).toHaveText(CANARY.password);
    await page.getByRole("button", { name: "Hide" }).click();
    await expect(page.getByLabel("Value of Admin password")).toHaveCount(0);

    await page.getByRole("button", { name: "Change" }).click();
    await expect(page.getByLabel("New value")).toHaveAttribute("type", "password");
    await page.getByLabel("New value").fill("canary-changed");
    await page.getByRole("button", { name: "Save new value" }).click();
    await expect(page.getByText("The next run uses the new value.")).toBeVisible();
    const { handle } = editor.store.project(editor.workspaceId).credentialFor(id, VITE_URL)!;
    expect(await secrets.use(handle)).toBe("canary-changed");
    expect(secrets.prompts).toBe(2);

    await page.getByRole("button", { name: "Done" }).click();
    await page.getByRole("button", { name: "Manage Admin password" }).click();
    await expect(page.getByRole("heading", { name: "Saved values are locked" })).toBeVisible();
  });

  test("renames without authentication, keeps the mapping, and keeps projects apart", async ({ page }) => {
    editor = await startEditor();
    const id = await storeValue("Admin email", CANARY.email, "Email");
    const other = editor.store.createWorkspace("Second").id;
    useEnvironment(editor.store, other, VITE_URL);
    connectValue(
      editor.store.project(other),
      { id, role: "username", site: VITE_URL, field: "Email" },
      "Admin email",
      "value-other",
    );
    await editor.secrets.write("value-other", "other-project");
    await openProject(page, editor);

    await manage(page, "Admin email");
    await page.getByRole("button", { name: "Rename or remove it without seeing the value" }).click();
    await page.getByLabel("Local name").fill("Portal administrator");
    await page.getByRole("button", { name: "Rename", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Portal administrator" })).toBeVisible();
    expect(editor.secrets.prompts).toBe(0);
    expect(editor.store.project(editor.workspaceId).credentialFor(id, VITE_URL)?.localName).toBe("Portal administrator");
    expect(editor.store.project(other).credentialFor(id, VITE_URL)?.localName).toBe("Admin email");

    await page.getByRole("button", { name: "Remove value…" }).click();
    await page.getByRole("button", { name: "Remove value", exact: true }).click();
    await expect(page.getByText("Portal administrator was removed.")).toBeVisible();
    await expect(page.getByText("No saved values yet")).toBeVisible();
    expect(await editor.secrets.use("value-other")).toBe("other-project");
  });

  test("closes the browser a removed value was filled into", async ({ page }) => {
    editor = await startEditor();
    const target = await openTarget(page);
    await editor.recorder.start(target);
    await saveAndFill(page, target, "Email", "Admin email", CANARY.email);

    await manage(page, "Admin email");
    await page.getByRole("button", { name: "Rename or remove it without seeing the value" }).click();
    await page.getByRole("button", { name: "Remove value…" }).click();
    await page.getByRole("button", { name: "Remove value", exact: true }).click();

    await expect(page.getByText("Admin email was removed.")).toBeVisible();
    await expect.poll(() => target.isClosed()).toBe(true);
    await expect.poll(() => editor.controller.page).toBeNull();
    expect(editor.store.project(editor.workspaceId).listCredentials()).toEqual([]);
  });

  test("offers a way back when the keychain is locked, and binds nothing meanwhile", async ({ page }) => {
    const secrets = new FakeProtectedStore();
    editor = await startEditor({ secrets });
    await storeValue("Admin email", CANARY.email, "Email");
    secrets.lock();
    await openProject(page, editor);
    await manage(page, "Admin email");
    await expect(page.getByText("Your keychain is locked")).toBeVisible();
    await expect(page.getByRole("button", { name: "Authenticate", exact: true })).toBeDisabled();

    await page.getByRole("button", { name: "Unlock" }).click();
    await expect(page.getByText("Your keychain is locked")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Authenticate", exact: true })).toBeEnabled();
  });
});

test.describe("runs that use saved values (ST-24.2, CRED-01)", () => {
  const EMAIL = "cred_00000000000000000000000000000001";
  const PASSWORD = "cred_00000000000000000000000000000002";
  let root: string;
  let store: WorkspaceStore;

  test.beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), "atomy-value-runs-"));
    await seedPracticeLibrary(join(root, "library.sqlite"), VITE_URL);
    store = new WorkspaceStore(join(root, "library.sqlite"));
    editor = await startEditor({ store });
  });

  test.afterEach(() => {
    store.close();
    rmSync(root, { recursive: true, force: true });
  });

  async function bindLogin(site: string = VITE_URL): Promise<void> {
    for (const [id, role, field, value] of [
      [EMAIL, "username", "Email", PRACTICE_ACCOUNT.email],
      [PASSWORD, "password", "Password", PRACTICE_ACCOUNT.password],
    ] as const) {
      await editor.secrets.write(id, value);
      connectValue(store.project(editor.workspaceId), { id, role, site, field }, `Admin ${role}`, id);
    }
  }

  async function runSignIn(page: Page): Promise<void> {
    await openProject(page, editor, "Customer Portal");
    await runFromRow(page, "ACC-001");
  }

  const lastRun = () => {
    const row = store.listCases(editor.workspaceId).find((entry) => entry.tcid === "ACC-001")!;
    return store.listRuns(row.uuid)[0];
  };

  test("asks again before filling at a site the value was not approved for", async ({ page }) => {
    await bindLogin(ALT_VITE_URL);
    await runSignIn(page);
    await expect(page.getByRole("heading", { name: "Saved values this run needs" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Continue run" })).toBeDisabled();
    expect(lastRun()).toBeUndefined();
  });

  test("runs without a prompt, and refuses to start while the vault is locked", async ({ page }) => {
    await bindLogin();
    await runSignIn(page);
    await expect.poll(() => lastRun()?.outcome, { timeout: 20_000 }).toBe("passed");
    expect(editor.secrets.prompts).toBe(0);

    const { runId } = lastRun()!;
    editor.secrets.lock();
    await expectOutcome(page, "Passed");
    await page.getByRole("button", { name: "Run again" }).click();
    await expect(page.getByRole("alert").first()).toContainText("Saved values are locked. Unlock them");
    await expect(page.getByRole("button", { name: "Unlock" })).toBeInViewport();
    await expect(page.getByRole("heading", { name: "Saved values this run needs" })).toHaveCount(0);
    expect(lastRun()!.runId).toBe(runId);
  });

  test("blocks only the rows that needed a value removed during a batch", async () => {
    await bindLogin();
    const saved = new SavedValues(editor.secrets);
    const project = store.project(editor.workspaceId);
    const definitions = store
      .listCases(editor.workspaceId)
      .map((row) => store.readActive(row.uuid)!)
      .filter((definition) => definition.id.startsWith("ACC"));
    const open = { id: "open", kind: "action" as const, enabled: true, action: "goto" as const, value: `${VITE_URL}/login` };
    const independent = {
      ...definitions[0]!,
      sections: [{
        id: "main",
        name: "Main",
        steps: [open, {
          id: "form", kind: "assert" as const, enabled: true, property: "visibility" as const,
          operator: "visible" as const, target: { role: "button", name: "Sign in" },
        }],
      }],
    };
    const plans = [definitions[0]!, definitions[1]!, independent].map((definition) =>
      freezePlan(definition, { baseUrl: VITE_URL, environmentId: editor.environmentId, environmentLabel: "LOCAL", resolveBlock: store.blockResolver() }),
    );
    const held = await Promise.all(plans.map(async (plan) => {
      const { values } = await saved.resolve(project, plan.requiredCredentials, (id) => plan.credentialSites[id]!);
      return { values, use: saved.use(project, (id) => plan.credentialSites[id]!, values) };
    }));

    const result = await runBatch({
      store,
      workspaceId: editor.workspaceId,
      environmentId: editor.environmentId,
      frozen: "{}",
      members: plans.map((plan) => ({ plan, groupName: "Accounts" })),
      run: (plan, artifactsRoot, onStep) => {
        const { values, use } = held[plans.indexOf(plan)]!;
        return runCase(plan, {
          credentialValues: values,
          valueRemoved: use.removed,
          artifactsRoot,
          onProgress: (step, index, total) => {
            onStep(step, index, total);
            if (step.instruction.includes("Email") && step.status === "passed") {
              const email = saved.entries(project).find((entry) => entry.referenceId === EMAIL)!;
              void saved.remove(project, email.valueId);
            }
          },
        });
      },
    });

    expect(result.records.map((record) => record.outcome)).toEqual(["blocked", "blocked", "passed"]);
    for (const record of result.records.slice(0, 2)) {
      expect(record.reason).toContain("Admin username was removed from saved values");
      expect(JSON.stringify(record)).not.toContain(PRACTICE_ACCOUNT.password);
      expect(JSON.stringify(record)).not.toContain(PRACTICE_ACCOUNT.email);
    }
    expect(held[0]!.values.has(EMAIL)).toBe(false);
  });
});

test.describe("no bound value escapes (ST-6.2, CRED-02)", () => {
  test("keeps the canary out of the draft, the saved case and a failure", async ({ page }) => {
    editor = await startEditor();
    const target = await openTarget(page);
    await editor.panel.press("Record");
    await editor.panel.waitForButton("Stop", "strip");

    await askForSavedValue(target, "Password", "Create saved value");
    await saveInPanel("Admin password", CANARY.password);
    await expect
      .poll(() => target.getByLabel("Password", { exact: true }).inputValue())
      .toBe(CANARY.password);


    // Nothing the recorder holds, or the editor broadcast, carries it either.
    const held = JSON.stringify(editor.recorder.snapshot());
    expect(held).not.toContain(CANARY.password);

    // A capture taken with the value on screen masks the control it sits in.
    await editor.recorder.preview(target, 1, { area: "viewport" });
    expect(await target.locator("[data-atomy-mask]").count()).toBe(0);
    expect(JSON.stringify(editor.recorder.snapshot())).not.toContain(CANARY.password);

    await stopRecording(editor, page, "Fill the saved password.");
    await publishCase(editor, "Saved password only", "CANARY-001");
    const [saved] = editor.store.listCases(editor.workspaceId);
    const stored = JSON.stringify(editor.store.readActive(saved!.uuid));
    expect(stored).toContain("{credential: cred_");
    expect(stored).not.toContain(CANARY.password);

    await editCase(page, "CANARY-001");
    await expect(stepRows(page).filter({ hasText: "Fill the saved password." })).toHaveCount(1);
    const shown = await page.locator("#case-editor").evaluate((node) =>
      [node.textContent, ...[...node.querySelectorAll("input, textarea")].map((field) => (field as HTMLInputElement).value)].join(" "),
    );
    expect(shown).not.toContain(CANARY.password);
    await expect(page.locator("#case-editor")).toContainText("Saved password only");

    await goBack(page);
    await runFromRow(page, "CANARY-001");
    await expect.poll(() => editor.store.listRuns(saved!.uuid).length, { timeout: 20_000 }).toBe(1);
    expect(JSON.stringify(editor.store.listRuns(saved!.uuid))).not.toContain(CANARY.password);
    expect(await page.evaluate(() => document.body.innerText)).not.toContain(CANARY.password);
  });

  test("a page cannot bind a value or authorize a fill by itself", async ({ page }) => {
    editor = await startEditor();
    const target = await openTarget(page);
    await editor.recorder.start(target);

    const before = editor.recorder.steps().length;
    expect(await target.evaluate(() => typeof (window as never)["atomyEmit"])).toBe("undefined");
    const base = {
      sessionId: editor.recorder.sessionId,
      documentId: "forged",
      frameUrl: target.url(),
      sequence: 9000,
      value: CANARY.password,
    };
    for (const forged of [
      { ...base, type: "input-commit", credential: "cred_1" },
      { ...base, type: "input-commit", confirmed: true },
      { ...base, type: "credential-request", requestMode: "create", selector: "#password" },
    ]) {
      await bridgeFor(target)!.evaluate(`atomyEmit(${JSON.stringify(JSON.stringify(forged))})`);
    }
    await expect.poll(() => editor.recorder.snapshot().rejected.length).toBeGreaterThanOrEqual(3);

    expect(editor.recorder.steps()).toHaveLength(before);
    expect(JSON.stringify(editor.recorder.snapshot())).not.toContain(CANARY.password);
    expect(editor.store.project(editor.workspaceId).listCredentials()).toEqual([]);

    await editor.recorder.cancel(target);
  });
});
