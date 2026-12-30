import { expect, test } from "@playwright/test";
import { freezePlan, newUuid, preflight, type CaseDefinition } from "@atomy/core";
import { runCase } from "@atomy/backend";
import { startEditor, type RunningEditor } from "../support/editor.js";
import { appendStep, loginCase } from "../support/cases.js";
import {
  editCaseDetails,
  expectOutcome,
  goBack,
  openProject,
  runCase as runFromRow,
  seedCase,
  selectEnvironment,
  visibleStep,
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

test.describe("running saved cases in each environment (ENV-01, NAV-01, RUN-01)", () => {
  test("one saved revision runs at both origins, by path, query and fragment, with no window open", async ({ page }) => {
    editor = await startEditor();
    const { store, workspaceId } = editor;
    const local = editor.environmentId;
    const sit = store.createEnvironment(workspaceId, { name: "SIT", baseUrl: ALT_VITE_URL, sites: [] });
    const uuid = seedCase(editor, {
      tcid: "NAV-001",
      name: "Same page everywhere",
      steps: [
        { id: "open", kind: "action", action: "goto", value: "/login?view=compact#form" },
        { id: "address", kind: "assert", property: "url", operator: "equals", expected: "/login?view=compact#form" },
        visibleStep("heading", "Sign in"),
      ],
    });
    const { revisionId } = store.readActive(uuid)!;
    await openProject(page, editor);

    for (const [name, id, origin] of [["LOCAL", local, VITE_URL], ["SIT", sit, ALT_VITE_URL]] as const) {
      await selectEnvironment(page, name);
      await runFromRow(page, "NAV-001");
      await expectOutcome(page, "Passed");
      expect(store.latestRun(uuid, id)).toMatchObject({ baseUrl: origin, environmentLabel: name, revisionId });
      await goBack(page);
    }
    expect(store.history(uuid)).toHaveLength(1);
    expect(editor.controller.page).toBeNull();
    expect(editor.recorder.mode).toBe("idle");
  });

  test("a full address stays fixed: it runs where it is approved and is refused where it is not", async ({ page }) => {
    editor = await startEditor();
    const { store, workspaceId } = editor;
    store.createEnvironment(workspaceId, { name: "SIT", baseUrl: ALT_VITE_URL, sites: [] });
    const uuid = seedCase(editor, {
      tcid: "NAV-006",
      name: "Fixed address",
      steps: [{ id: "open", kind: "action", action: "goto", value: `${VITE_URL}/login` }, visibleStep("heading", "Sign in")],
    });
    await openProject(page, editor);
    await runFromRow(page, "NAV-006");
    await expectOutcome(page, "Passed");
    await goBack(page);

    await selectEnvironment(page, "SIT");
    await runFromRow(page, "NAV-006");
    await expectOutcome(page, "Blocked");
    await expect(page.getByText(`${VITE_URL} is not one of the sites SIT allows`).first()).toBeVisible();
    expect(store.listRuns(uuid)).toHaveLength(2);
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

  test("a case that opens no page stays editable and asks for a start page", async ({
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
    await expectOutcome(page, "Blocked");
    await expect(page.getByRole("region", { name: "Run result" })).toContainText("Needs a start page");
    expect(editor.controller.page).toBeNull();

    await goBack(page);
    await editCaseDetails(page, "NAV-003");
    await expect(page.locator("#case-title")).toHaveValue("No start");
    await expect(page.locator("#case-title")).toBeEditable();
    await goBack(page);
    await expect(page.getByRole("button", { name: /^Needs a start page: NAV-003/ })).toBeVisible();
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
    const plan = freezePlan(definition, { baseUrl: VITE_URL });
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

  test("another site opens only when the environment lists it", async () => {
    editor = await startEditor();
    const definition = appendStep(caseStartingAt(VITE_URL, "NAV-005"), "credentials", {
      id: "partner",
      kind: "action",
      enabled: true,
      action: "goto",
      value: `${ALT_VITE_URL}/login`,
    });
    const refused = freezePlan(definition, { baseUrl: VITE_URL });
    expect(preflight(refused, { credentials: ["qa.username", "qa.password"] }).map(({ kind }) => kind)).toEqual(["unapproved-site"]);

    const listed = freezePlan(definition, { baseUrl: VITE_URL, approvedOrigins: [ALT_VITE_URL] });
    const record = await runCase(listed, { credentials: CREDENTIALS, browsers: editor.browsers });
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
