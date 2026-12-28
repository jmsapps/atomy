import { expect, test } from "@playwright/test";
import { freezePlan, newUuid, type CaseDefinition } from "@atomy/core";
import { runCase } from "@atomy/backend";
import { startEditor, type RunningEditor } from "../support/editor.js";
import { appendStep, loginCase } from "../support/cases.js";
import {
  editCaseDetails,
  expectOutcome,
  goBack,
  openProject,
  runCase as runFromRow,
} from "../support/manager.js";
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

    editor.recorder.setCredentials(CREDENTIALS);
    await openProject(page, editor);
    expect(editor.controller.page).toBeNull();
    await expect(page.getByRole("button", { name: "Run NAV-002", exact: true })).toBeEnabled();
    await runFromRow(page, "NAV-002");
    await expectOutcome(page, "Passed");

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

    await openProject(page, editor);
    await runFromRow(page, "NAV-003");
    await expect(page.getByRole("alert").first()).toContainText("Needs destination");
    expect(editor.controller.page).toBeNull();

    await goBack(page);
    await editCaseDetails(page, "NAV-003");
    await expect(page.locator("#case-title")).toHaveValue("No start");
    await expect(page.locator("#case-title")).toBeEditable();
    await goBack(page);
    await expect(page.getByRole("button", { name: /^Needs destination: NAV-003/ })).toBeVisible();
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
    editor.store.createWorkspace("Second project");

    const uuid = editor.store.createCase(editor.workspaceId, "IMP-001", "Imported sign in");
    editor.store.importCase(
      editor.workspaceId,
      { ...caseStartingAt(VITE_URL, "IMP-001"), uuid, revisionId: newUuid() },
      { uuid, revisionId: null },
    );

    await openProject(page, editor);
    const origin = editor.url.split("/?")[0]!;
    const review = async (): Promise<Record<string, unknown>> => {
      const params = new URLSearchParams({ case: uuid });
      const response = await fetch(`${origin}/case-package/run-review?${params}`, { headers: { cookie: editor!.cookie } });
      return (await response.json()) as Record<string, unknown>;
    };

    const first = await review();
    expect(first["required"]).toBe(true);
    expect(first["origin"]).toBe(VITE_URL);
    expect(first["credentialSteps"]).toHaveLength(2);

    const approve = async (): Promise<number> => {
      const params = new URLSearchParams({
        case: uuid,
        revision: String(first["revisionId"]),
        origin: VITE_URL,
      });
      const response = await fetch(`${origin}/case-package/run-review?${params}`, {
        method: "POST",
        headers: { cookie: editor!.cookie },
      });
      return response.status;
    };

    expect(await approve()).toBe(200);
    expect((await review())["required"]).toBe(false);

    // PROJ-01 / NAV-01: the approval was given inside one project. Another project
    // cannot even see the case it was given for, let alone inherit its approval.
    await goBack(page);
    await page.getByRole("button", { name: "Open Second project" }).click();
    await expect(page.getByRole("heading", { name: "Second project", level: 1 })).toBeVisible();
    await expect(page.getByRole("button", { name: "Run IMP-001" })).toHaveCount(0);
    expect((await review())["error"]).toBe("Case unavailable.");

    await goBack(page);
    await page.getByRole("button", { name: "Open Practice" }).click();
    await expect(page.getByRole("button", { name: "Run IMP-001" })).toBeVisible();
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

    await openProject(page, editor);
    await runFromRow(page, "IMP-002");
    const review = page.getByRole("dialog", { name: "Run imported case IMP-002?" });
    await expect(review).toContainText(`It will run against ${VITE_URL}.`);
    await review.getByRole("button", { name: "Cancel" }).click();
    await expect(review).toHaveCount(0);

    expect(editor.store.findRuns(editor.workspaceId, { caseUuid: uuid })).toHaveLength(0);
    expect(editor.controller.page).toBeNull();
  });
});
