import { expect, test } from "@playwright/test";
import { freezePlan, newUuid, type CaseDefinition } from "@atomy/core";
import { runCase } from "@atomy/backend";
import { startEditor, type RunningEditor } from "../support/editor.js";
import { appendStep, loginCase } from "../support/cases.js";
import { ALT_VITE_URL, PRACTICE_ACCOUNT, VITE_URL } from "../support/practice.js";

const CREDENTIALS = {
  username: PRACTICE_ACCOUNT.email,
  password: PRACTICE_ACCOUNT.password,
} as const;

let editor: RunningEditor | undefined;

test.afterEach(async () => {
  await editor?.stop();
  editor = undefined;
});

function caseStartingAt(origin: string, tcid: string): CaseDefinition {
  const base = loginCase({ tcid, name: `Sign in at ${origin}` });
  return {
    ...base,
    sections: base.sections.map((section) =>
      section.id !== "credentials"
        ? section
        : {
            ...section,
            steps: section.steps.map((step) =>
              step.id === "open" ? { ...step, value: `${origin}/login` } : step,
            ),
          },
    ),
  };
}

test.describe("running saved cases at the configured origins (ST-5.2, NAV-01, RUN-01)", () => {
  test("runs at both origins with no recorder and no open window", async () => {
    editor = await startEditor();

    for (const origin of [VITE_URL, ALT_VITE_URL]) {
      const definition = caseStartingAt(origin, "NAV-001");
      const plan = freezePlan(definition, { baseUrl: origin, environmentLabel: "Practice" });

      // The case carries its own destination, so nothing has to be open for it.
      expect(editor.controller.page).toBeNull();
      expect(editor.recorder.mode).toBe("idle");

      const record = await runCase(plan, { credentials: CREDENTIALS, browsers: editor.browsers });
      expect(record.outcome, record.reason ?? "").toBe("passed");
      expect(record.baseUrl).toBe(origin);
      expect(plan.approvedOrigins).toEqual([origin]);
    }
  });

  test("launches from the library with the browser closed", async ({ page }) => {
    editor = await startEditor();
    const uuid = editor.store.createCase(editor.workspaceId, "NAV-002", "Sign in");
    editor.store.saveSnapshot(uuid, { ...caseStartingAt(VITE_URL, "NAV-002"), uuid }, {
      expectedActiveRevisionId: null,
    });

    await page.goto(editor.url);
    await page.getByRole("button", { name: "Library", exact: true }).click();
    await page.getByRole("button", { name: "Open NAV-002" }).click();
    await page.getByRole("button", { name: "Case", exact: true }).click();

    await expect(page.getByText("No target open", { exact: true })).toBeVisible();
    const run = page.getByRole("button", { name: "Run", exact: true });
    await expect(run).toBeEnabled();

    await page.getByLabel("Username / Email").fill(PRACTICE_ACCOUNT.email);
    await page.getByLabel("Password", { exact: true }).fill(PRACTICE_ACCOUNT.password);
    await page.getByRole("button", { name: "Use these credentials" }).click();
    await run.click();

    await expect
      .poll(() => editor!.store.findRuns(editor!.workspaceId, { caseUuid: uuid }).length, {
        timeout: 60_000,
      })
      .toBe(1);
    const record = editor.store.findRuns(editor.workspaceId, { caseUuid: uuid })[0]!;
    expect(record.outcome, record.reason ?? "").toBe("passed");
    expect(record.baseUrl).toBe(VITE_URL);
    // Running never opened an authoring window.
    expect(editor.controller.page).toBeNull();
  });

  test("a case that names no destination stays editable and reports Needs destination", async ({
    page,
  }) => {
    editor = await startEditor();
    const uuid = editor.store.createCase(editor.workspaceId, "NAV-003", "No start");
    editor.store.saveSnapshot(
      uuid,
      {
        ...loginCase({ tcid: "NAV-003", name: "No start" }),
        uuid,
        sections: [
          {
            id: "only",
            name: "Only",
            steps: [
              {
                id: "heading",
                kind: "assert",
                enabled: true,
                target: { role: "heading", name: "Dashboard" },
                property: "visibility",
                operator: "visible",
              },
            ],
          },
        ],
      } as CaseDefinition,
      { expectedActiveRevisionId: null },
    );

    await page.goto(editor.url);
    await page.getByRole("button", { name: "Library", exact: true }).click();
    await page.getByRole("button", { name: "Open NAV-003" }).click();
    await page.getByRole("button", { name: "Case", exact: true }).click();
    await page.getByRole("button", { name: "Run", exact: true }).click();

    await expect(page.getByRole("alert").first()).toContainText("Needs destination");
    // The case is still open and editable; nothing was launched.
    await expect(page.getByLabel("Case title")).toHaveValue("No start");
    expect(editor.controller.page).toBeNull();
  });
});

test.describe("leaving the approved origins (ST-5.2, NAV-01, MVP-06)", () => {
  test("stops the row as Blocked and names the origin it reached", async () => {
    editor = await startEditor();
    const definition = appendStep(caseStartingAt(VITE_URL, "NAV-004"), "credentials", {
      id: "stray",
      kind: "action",
      enabled: true,
      action: "click",
      target: { role: "link", name: "Continue to the partner portal" },
    });
    const plan = freezePlan(definition, { baseUrl: VITE_URL, environmentLabel: "Practice" });
    expect(plan.approvedOrigins).toEqual([VITE_URL]);

    const record = await runCase(plan, { credentials: CREDENTIALS, browsers: editor.browsers });

    expect(record.outcome).toBe("blocked");
    expect(record.reason).toContain(ALT_VITE_URL);
    expect(record.reason).toContain("not an approved origin");

    // Nothing after the stray navigation ran.
    const executed = record.steps.filter((step) => step.status === "passed").map((step) => step.stepId);
    expect(executed).toContain("stray");
    const later = record.steps.filter((step) => step.status === "unexecuted");
    expect(later.length).toBeGreaterThan(0);
    expect(later.every((step) => step.reason?.includes(ALT_VITE_URL) === true)).toBe(true);
  });

  test("an origin the case deliberately navigates to is approved", async () => {
    editor = await startEditor();
    const definition = appendStep(caseStartingAt(VITE_URL, "NAV-005"), "credentials", {
      id: "partner",
      kind: "action",
      enabled: true,
      action: "goto",
      value: `${ALT_VITE_URL}/login`,
    });
    const plan = freezePlan(definition, { baseUrl: VITE_URL, environmentLabel: "Practice" });

    expect([...plan.approvedOrigins].sort()).toEqual([ALT_VITE_URL, VITE_URL].sort());

    const record = await runCase(plan, { credentials: CREDENTIALS, browsers: editor.browsers });
    expect(record.outcome).not.toBe("blocked");
  });
});

test.describe("reviewing an imported case before its first use (ST-5.2, NAV-01)", () => {
  test("requires review per project and keeps the approval inside it", async ({ page }) => {
    editor = await startEditor();
    const other = editor.store.createWorkspace("Second project").id;

    const uuid = editor.store.createCase(editor.workspaceId, "IMP-001", "Imported sign in");
    editor.store.importCase(
      editor.workspaceId,
      { ...caseStartingAt(VITE_URL, "IMP-001"), uuid, revisionId: newUuid() },
      { uuid, revisionId: null },
    );

    await page.goto(editor.url);
    const origin = editor.url.split("/?")[0]!;
    const review = async (): Promise<Record<string, unknown>> => {
      const params = new URLSearchParams({ token: editor!.token, case: uuid });
      const response = await fetch(`${origin}/case-package/run-review?${params}`);
      return (await response.json()) as Record<string, unknown>;
    };

    const first = await review();
    expect(first["required"]).toBe(true);
    expect(first["origin"]).toBe(VITE_URL);
    expect(first["credentialSteps"]).toHaveLength(2);

    const approve = async (): Promise<number> => {
      const params = new URLSearchParams({
        token: editor!.token,
        case: uuid,
        revision: String(first["revisionId"]),
        origin: VITE_URL,
      });
      const response = await fetch(`${origin}/case-package/run-review?${params}`, { method: "POST" });
      return response.status;
    };

    expect(await approve()).toBe(200);
    expect((await review())["required"]).toBe(false);

    // PROJ-01 / NAV-01: the approval was given inside one project. Another project
    // cannot even see the case it was given for, let alone inherit its approval.
    await page.getByRole("button", { name: "Library", exact: true }).click();
    await page.getByLabel("Current project").selectOption(other);
    await expect(page.getByLabel("Current project")).toHaveValue(other);
    await expect(page.getByRole("button", { name: "Open IMP-001" })).toHaveCount(0);
    expect((await review())["error"]).toBe("Case unavailable.");

    await page.getByLabel("Current project").selectOption(editor.workspaceId);
    await expect(page.getByLabel("Current project")).toHaveValue(editor.workspaceId);
    await expect.poll(async () => (await review())["required"]).toBe(false);
  });

  test("refuses to run an imported case that has not been reviewed here", async ({ page }) => {
    editor = await startEditor();
    const uuid = editor.store.createCase(editor.workspaceId, "IMP-002", "Imported sign in");
    editor.store.importCase(
      editor.workspaceId,
      { ...caseStartingAt(VITE_URL, "IMP-002"), uuid, revisionId: newUuid() },
      { uuid, revisionId: null },
    );

    await page.goto(editor.url);
    await page.getByRole("button", { name: "Library", exact: true }).click();
    await page.getByRole("button", { name: "Open IMP-002" }).click();
    await page.getByRole("button", { name: "Case", exact: true }).click();

    // Dismiss the review prompt rather than approving it.
    page.on("dialog", (dialog) => void dialog.dismiss());
    await page.getByRole("button", { name: "Run", exact: true }).click();

    await expect.poll(() => editor!.store.findRuns(editor!.workspaceId, { caseUuid: uuid }).length).toBe(0);
  });
});
