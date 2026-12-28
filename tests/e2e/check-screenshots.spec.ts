import { bringIntoView, captureCheck, runCase } from "@atomy/backend";
import { freezePlan, newUuid, type CaseDefinition, type NewStep, type Step, type StepTarget } from "@atomy/core";
import { expect, test, type Page } from "@playwright/test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { editorOrigin, startEditor, stopRecording, type RunningEditor } from "../support/editor.js";
import {
  editCase,
  expectOutcome,
  insertStep,
  openProject,
  runCase as launchCase,
  saveCase,
  seedCase,
  startPreparedRecording,
  stepRows,
  type SeedCase,
} from "../support/manager.js";
import { PRACTICE_ACCOUNT, VITE_URL, signIn } from "../support/practice.js";

const CREDENTIALS = { username: PRACTICE_ACCOUNT.email, password: PRACTICE_ACCOUNT.password };
const VIEWPORT = { area: "viewport" } as const;
const FULL_PAGE = { area: "fullPage" } as const;

let root: string;

test.beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "atomy-check-shots-"));
});

test.afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

type Changes = Partial<Omit<NewStep, "screenshot">> & { readonly screenshot?: NewStep["screenshot"] | undefined };

function visible(target: StepTarget, over: Changes = {}): NewStep {
  return { kind: "assert", property: "visibility", operator: "visible", target, screenshot: VIEWPORT, ...over };
}

function check(id: string, target: StepTarget, over: Changes = {}): Step {
  return { id, enabled: true, ...visible(target, over) } as Step;
}

function pngSize(path: string): { width: number; height: number } {
  const image = readFileSync(path);
  return { width: image.readUInt32BE(16), height: image.readUInt32BE(20) };
}

const SIGN_IN: readonly Step[] = [
  { id: "open", kind: "action", enabled: true, action: "goto", value: "/login" },
  { id: "email", kind: "action", enabled: true, action: "fill", target: { label: "Email" }, value: "{credential: qa.username}" },
  { id: "password", kind: "action", enabled: true, action: "fill", target: { label: "Password" }, value: "{credential: qa.password}" },
  { id: "sign-in", kind: "action", enabled: true, action: "click", target: { role: "button", name: "Sign in" } },
];

function caseOf(steps: readonly Step[]): CaseDefinition {
  return {
    schemaVersion: 1,
    kind: "case",
    uuid: newUuid(),
    id: "SHOT-001",
    name: "Pictures",
    revisionId: newUuid(),
    sections: [{ id: "main", name: "Main", steps }],
  };
}

function run(definition: CaseDefinition) {
  return runCase(freezePlan(definition, { baseUrl: VITE_URL }), {
    credentials: CREDENTIALS,
    headless: true,
    timeoutMs: 3000,
    artifactsRoot: join(root, "runs"),
  });
}

test.describe("bringing a check's element into view", () => {
  test.use({ viewport: { width: 1280, height: 720 } });

  const inFrame = (page: Page, selector: string) =>
    page.locator(selector).evaluate((node) => {
      const box = node.getBoundingClientRect();
      return box.top >= 0 && box.bottom <= window.innerHeight;
    });

  test("scrolls the page and both nested areas", async ({ page }) => {
    await signIn(page, VITE_URL);
    await page.setViewportSize({ width: 1280, height: 420 });
    await page.evaluate(() => window.scrollTo(0, 0));
    const target = page.getByRole("link", { name: "Detail 8 of 8" });
    await expect(target).not.toBeInViewport();

    expect(await bringIntoView(page, visible({ role: "link", name: "Detail 8 of 8" }))).toBeNull();

    await expect(target).toBeInViewport({ ratio: 1 });
    for (const area of ["Activity feed", "Feed details"]) {
      expect(await page.locator(`[aria-label='${area}']`).evaluate((node) => node.scrollTop)).toBeGreaterThan(0);
    }
  });

  test("leaves the page alone when the element is already shown", async ({ page }) => {
    await page.setContent(`<div style="height:300px"></div><h2 id="shown">Total</h2><div style="height:3000px"></div>`);
    await page.evaluate(() => window.scrollTo(0, 50));
    expect(await bringIntoView(page, visible({ role: "heading", name: "Total" }))).toBeNull();
    expect(await page.evaluate(() => window.scrollY)).toBe(50);
  });

  test("shows the exact element when others share its name", async ({ page }) => {
    await page.setContent(`
      <section role="group" aria-label="Billing"><button>Edit</button></section>
      <div style="height:3000px"></div>
      <section role="group" aria-label="Shipping"><button id="wanted">Edit</button></section>`);
    const step = visible({ role: "button", name: "Edit" }, { scope: { role: "group", name: "Shipping" } });
    expect(await bringIntoView(page, step)).toBeNull();
    expect(await inFrame(page, "#wanted")).toBe(true);
  });

  test("moves an element out from under a fixed header", async ({ page }) => {
    await page.setContent(`
      <div style="position:fixed;inset:0 0 auto 0;height:80px;background:#fff">Header</div>
      <div style="height:1000px"></div><h2 id="wanted">Total</h2><div style="height:2000px"></div>`);
    await page.locator("#wanted").evaluate((node) => node.scrollIntoView({ block: "start" }));
    expect(await bringIntoView(page, visible({ role: "heading", name: "Total" }))).toBeNull();
    expect((await page.locator("#wanted").boundingBox())!.y).toBeGreaterThan(80);
  });

  for (const { name, html, screenshot, problem } of [
    {
      name: "something covers the element",
      html: `<h2>Total</h2><div style="position:fixed;inset:0;background:#fff">Loading</div>`,
      screenshot: VIEWPORT,
      problem: "“Total” is covered by something else on the page.",
    },
    {
      name: "the element is taller than the screen",
      html: `<h2 style="height:1500px">Total</h2>`,
      screenshot: VIEWPORT,
      problem: "“Total” is taller than the screen. Choose Full page for this screenshot.",
    },
    {
      name: "the element is larger than the area it scrolls in",
      html: `<div style="height:100px;overflow:auto"><h2 style="height:300px">Total</h2></div>`,
      screenshot: VIEWPORT,
      problem: "“Total” is larger than the area it sits in, so it cannot be shown in one picture.",
    },
    { name: "Full page holds a tall element", html: `<h2 style="height:1500px">Total</h2>`, screenshot: FULL_PAGE, problem: null },
  ]) {
    test(`says so when ${name}`, async ({ page }) => {
      await page.setContent(html);
      const step = visible({ role: "heading", name: "Total" }, { screenshot });
      expect(await bringIntoView(page, step)).toBe(problem);
      const path = join(root, "picture.png");
      const capture = captureCheck(page, step, { path, echoes: [] });
      if (problem === null) {
        await capture;
        expect(pngSize(path).height).toBeGreaterThan(1500);
      } else {
        await expect(capture).rejects.toThrow(problem);
        expect(existsSync(path)).toBe(false);
      }
    });
  }

  test("a check with nothing to show takes the screen as it is", async ({ page }) => {
    await page.setContent(`<div style="height:3000px"></div><p hidden id="gone">Spinner</p>`);
    await page.evaluate(() => window.scrollTo(0, 400));
    const steps: readonly NewStep[] = [
      { kind: "assert", property: "url", operator: "contains", expected: "blank", screenshot: VIEWPORT },
      visible({ name: "Spinner" }, { operator: "hidden" }),
      visible({ role: "row", name: "Order" }, { property: "count", operator: "equals", expected: "0" }),
    ];
    for (const [index, step] of steps.entries()) {
      const path = join(root, `${index}.png`);
      await captureCheck(page, step, { path, echoes: [] });
      expect(pngSize(path)).toEqual({ width: 1280, height: 720 });
      expect(await page.evaluate(() => window.scrollY)).toBe(400);
    }
  });
});

test.describe("pictures a run takes (RUN-03, SHOT-01)", () => {
  const detail = check("detail", { role: "link", name: "Detail 8 of 8" });

  test("takes one picture per ticked check and keeps each run's own", async () => {
    const definition = caseOf([
      ...SIGN_IN,
      check("heading", { role: "heading", name: "Dashboard" }, { screenshot: undefined }),
      detail,
      { id: "address", kind: "assert", enabled: true, property: "url", operator: "contains", expected: "/dashboard", screenshot: VIEWPORT },
    ]);
    const [first, second] = [await run(definition), await run(definition)];
    for (const record of [first, second]) {
      expect(record.outcome, record.reason ?? "").toBe("passed");
      expect(record.steps.filter((step) => step.evidencePath !== undefined).map((step) => step.stepId)).toEqual([
        "detail",
        "address",
      ]);
      for (const step of record.steps) if (step.evidencePath !== undefined) expect(existsSync(step.evidencePath)).toBe(true);
    }
    const [before, after] = [first, second].map((record) => dirname(record.steps.find((step) => step.stepId === "detail")!.evidencePath!));
    expect(before).not.toBe(after);
    expect(readdirSync(before!)).toHaveLength(2);
  });

  test("still takes a picture when the check fails", async () => {
    const record = await run(caseOf([...SIGN_IN, check("missing", { role: "heading", name: "Invoices" })]));
    const missing = record.steps.at(-1)!;
    expect(record.outcome).toBe("failed");
    expect(missing).toMatchObject({ status: "failed", errorCategory: "assertion" });
    expect(existsSync(missing.evidencePath!)).toBe(true);
  });

  test("a check whose picture could not be taken fails and says why", async () => {
    const record = await run(
      caseOf([
        ...SIGN_IN,
        check("heading", { role: "heading", name: "Dashboard" }, { screenshot: undefined }),
        { id: "echo", kind: "action", enabled: true, action: "goto", value: "/dashboard?splitAccountEcho=yes" },
        check("overview", { role: "heading", name: "Overview" }),
      ]),
    );
    const overview = record.steps.at(-1)!;
    expect(overview).toMatchObject({ status: "failed", errorCategory: "capture" });
    expect(overview.reason).toContain("The check passed, but the screenshot could not be taken:");
    expect(overview.reason).toContain("could not be hidden from the picture");
    expect(overview.evidencePath).toBeUndefined();
    expect(record.outcome).toBe("failed");
  });
});

test.describe("asking for a picture while recording and editing (SHOT-01)", () => {
  let editor: RunningEditor;

  test.beforeEach(async () => {
    editor = await startEditor();
    editor.recorder.setArtifactsRoot(join(root, "previews"));
  });

  test.afterEach(async () => {
    await editor.stop();
  });

  async function record(path = "/login"): Promise<Page> {
    await editor.controller.openTarget(`${VITE_URL}${path}`);
    await editor.panel.press("Record");
    return editor.controller.page!;
  }

  const lastStep = () => editor.recorder.steps().at(-1)!.step;

  test("Take Screenshot adds a visible check for the element clicked", async () => {
    const target = await record();
    const { panel } = editor;
    await panel.press("Take Screenshot");
    await panel.waitForText("Click what the picture must show", "strip");
    await target.getByRole("heading", { name: "Sign in" }).click();
    await panel.waitForText("Check with screenshot added", "toast");
    await panel.waitForText("Sign in", "toast");
    expect(lastStep()).toMatchObject({
      kind: "assert",
      property: "visibility",
      operator: "visible",
      target: { role: "heading", name: "Sign in" },
      screenshot: VIEWPORT,
    });
    expect(editor.controller.desk!.panelOpen).toBe(false);
    expect(editor.recorder.mode).toBe("recording");
  });

  test("Take Screenshot can be cancelled without adding anything", async () => {
    const target = await record();
    const { panel } = editor;
    const before = editor.recorder.steps().length;
    await panel.press("Take Screenshot");
    await panel.press("Cancel");
    await panel.waitForButton("Take Screenshot", "strip");
    await target.getByRole("button", { name: "Show recovery options" }).click();
    await expect.poll(() => editor.recorder.steps().length).toBe(before + 1);
    expect(lastStep()).toMatchObject({ kind: "action", action: "click" });
  });

  test("Take Screenshot asks only when several elements match", async () => {
    const target = await record();
    await target.evaluate(() => {
      for (const name of ["Billing", "Shipping"]) {
        document.body.insertAdjacentHTML("beforeend", `<section role="group" aria-label="${name}"><button>Edit</button></section>`);
      }
    });
    const { panel } = editor;
    await panel.press("Take Screenshot");
    await target.getByRole("group", { name: "Shipping" }).getByRole("button", { name: "Edit" }).click();
    await panel.waitForScreen("check");
    await panel.waitForText("2 matches");
    const shown = await panel.read();
    expect(shown.controls.find((control) => control.name === "Take a screenshot")?.checked).toBe(true);
    await panel.choose("Look inside", (await panelOptions(editor)).find((option) => option.includes("Shipping"))!);
    await panel.click("Add check");
    expect(lastStep()).toMatchObject({ screenshot: VIEWPORT, scope: { name: "Shipping" } });
  });

  test("a check can be ticked, shows the picture and drops it again", async () => {
    const target = await record();
    const { panel } = editor;
    await panel.pick(target.getByRole("heading", { name: "Sign in" }));
    expect((await panel.read()).controls.find((control) => control.name === "Take a screenshot")?.checked).toBe(false);
    await panel.check("Take a screenshot");
    await panel.waitForText("Each run scrolls Sign in into view and takes a picture.");
    await panel.click("Add check");
    await panel.waitForText("Check with screenshot added", "toast");
    expect(lastStep().screenshot).toEqual(VIEWPORT);

    await panel.press("Expand recorder");
    await panel.waitForText("With a screenshot");
    await panel.click("Remove screenshot from The Sign in heading is visible.");
    expect(lastStep()).toMatchObject({ kind: "assert" });
    expect(lastStep().screenshot).toBeUndefined();
  });

  test("offers Full page already ticked for an element taller than the screen", async () => {
    const target = await record();
    await target.evaluate(() => {
      document.body.insertAdjacentHTML("beforeend", `<h2 style="height:1600px;margin:0">Long statement</h2>`);
    });
    const { panel } = editor;
    await panel.pick(target.getByRole("heading", { name: "Long statement" }));
    await panel.check("Take a screenshot");
    expect((await panel.read()).controls.find((control) => control.name === "Full page")?.checked).toBe(true);
    await panel.waitForText("Each run takes a picture of the whole page.");
    await panel.click("Add check");
    expect(lastStep().screenshot).toEqual(FULL_PAGE);
  });

  test("a preview that cannot be taken keeps the check and says why", async () => {
    const target = await record();
    editor.recorder.setArtifactsRoot("/dev/null/not-a-directory");
    await editor.panel.press("Take Screenshot");
    await target.getByRole("heading", { name: "Sign in" }).click();
    await editor.panel.waitForText("No preview: the picture could not be saved on this computer.", "toast");
    expect(lastStep().screenshot).toEqual(VIEWPORT);
  });

  async function openSeeded(page: Page, seed: SeedCase): Promise<void> {
    seedCase(editor, seed);
    await openProject(page, editor);
    await editCase(page, seed.tcid);
  }

  test("the editor ticks, sizes, captions and unticks a check's picture", async ({ page }) => {
    await openSeeded(page, { tcid: "PIC-1", name: "Pictures", steps: [check("heading", { role: "heading", name: "Sign in" }, { screenshot: undefined })] });
    const stored = () => editor.store.readActive(editor.store.listCases(editor.workspaceId)[0]!.uuid)!.sections[0]!.steps[0]!;
    const box = page.getByRole("checkbox", { name: "Take a screenshot" });
    await stepRows(page).first().click();
    await expect(box).not.toBeChecked();
    await expect(page.getByLabel("Screenshot caption")).toHaveCount(0);

    await box.check();
    await expect(page.locator("#step-screenshot")).toContainText("Each run scrolls Sign in into view");
    await page.getByRole("checkbox", { name: "Full page" }).check();
    await page.getByLabel("Screenshot caption").fill("The form");
    await saveCase(page);
    expect(stored().screenshot).toEqual({ area: "fullPage", caption: "The form" });

    await stepRows(page).first().click();
    await box.uncheck();
    await saveCase(page);
    expect(stored().screenshot).toBeUndefined();
  });

  test("a run shows its pictures and opens them full size", async ({ page, request }) => {
    const uuid = seedCase(editor, {
      tcid: "PIC-3",
      name: "Shows its pictures",
      steps: [
        { id: "open", kind: "action", action: "goto", value: `${VITE_URL}/login` },
        check("title", { role: "heading", name: "Sign in" }),
        check("email", { label: "Email" }, { screenshot: undefined }),
        check("submit", { role: "button", name: "Sign in" }, { screenshot: FULL_PAGE }),
      ],
    });
    await openProject(page, editor);
    await launchCase(page, "PIC-3");
    await expectOutcome(page, "Passed");

    const thumbnails = page.getByRole("button", { name: /^View screenshot/ });
    await expect(thumbnails).toHaveCount(2);
    for (const image of await thumbnails.locator("img").all()) {
      await expect.poll(() => image.evaluate((node: HTMLImageElement) => node.naturalWidth)).toBeGreaterThan(0);
    }

    await thumbnails.first().click();
    const dialog = page.getByRole("dialog");
    const picture = dialog.getByRole("img");
    await expect(dialog.getByRole("status")).toHaveText("1 of 2");
    await expect.poll(() => picture.evaluate((node: HTMLImageElement) => node.naturalWidth)).toBeGreaterThan(0);
    const first = (await picture.getAttribute("src"))!;
    await dialog.getByRole("button", { name: "Next" }).click();
    await expect(dialog.getByRole("status")).toHaveText("2 of 2");
    await expect(picture).not.toHaveAttribute("src", first);
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(thumbnails.first()).toBeFocused();

    const address = new URL(first, editorOrigin(editor)).href;
    const signedIn = await request.get(address, { headers: { cookie: editor.cookie } });
    expect(signedIn.headers()["content-type"]).toBe("image/png");
    expect((await request.get(address)).status()).toBe(401);

    const taken = editor.store.latestRun(uuid)!.steps.flatMap((step) => step.evidencePath ?? []);
    rmSync(taken[0]!);
    await page.reload();
    await expect(thumbnails).toHaveCount(1);
    await expect(page.getByRole("table", { name: "Run results" })).toContainText("Expired or removed");
  });

  test("setup does the check and saves no picture", async ({ page }) => {
    await openSeeded(page, {
      tcid: "PIC-2",
      name: "Replays a ticked check",
      steps: [
        { id: "open", kind: "action", action: "goto", value: `${VITE_URL}/login` },
        check("heading", { role: "heading", name: "Sign in" }),
        { id: "recovery", kind: "action", action: "click", target: { role: "button", name: "Show recovery options" } },
      ],
    });
    await editor.controller.openTarget(`${VITE_URL}/login`);
    await stepRows(page).nth(2).click();
    await insertStep(page, "Record before");
    await startPreparedRecording(page, editor);
    expect(existsSync(join(root, "previews"))).toBe(false);
  });

  for (const { name, step, reason } of [
    {
      name: "an element that is not there",
      step: check("gone", { role: "heading", name: "Invoices" }),
      reason: "Couldn’t find Invoices on /login.",
    },
    {
      name: "a step done by hand",
      step: { id: "gone", kind: "manual", enabled: true, description: "Approve on your phone." } as Step,
      reason: "This step is done by hand. Do it in the browser and get to the page you want, then resume.",
    },
  ]) {
    test(`setup that stops on ${name} says so in plain words`, async ({ page }) => {
      await openSeeded(page, {
        tcid: "PIC-3",
        name: "Stops",
        steps: [
          { id: "open", kind: "action", action: "goto", value: `${VITE_URL}/login` },
          step,
          { id: "recovery", kind: "action", action: "click", target: { role: "button", name: "Show recovery options" } },
        ],
      });
      await editor.controller.openTarget(`${VITE_URL}/login`);
      await stepRows(page).nth(2).click();
      await insertStep(page, "Record before");
      await page.locator("#start-prepared-recording").click();
      await expect(page.locator("#insertion-stopped")).toContainText(reason, { timeout: 30_000 });
      await editor.panel.waitForText(reason);
    });
  }

  test("records into a shared block opened from a case, and explains when it cannot", async ({ page }) => {
    const { store, workspaceId } = editor;
    const uuid = store.createBlock(workspaceId, "BLK-OPEN", "Open sign-in");
    const { revisionId } = store.saveBlock(uuid, {
      schemaVersion: 1,
      kind: "block",
      uuid,
      id: "BLK-OPEN",
      name: "Open sign-in",
      revisionId: newUuid(),
      inputs: [],
      steps: [
        { id: "open", kind: "action", enabled: true, action: "goto", value: `${VITE_URL}/login` },
        check("heading", { role: "heading", name: "Sign in" }),
      ],
    });
    await openSeeded(page, {
      tcid: "PIC-4",
      name: "Uses the block",
      steps: [
        {
          id: "use",
          kind: "block",
          occurrenceId: "use",
          blockRef: { uuid, revisionId, id: "BLK-OPEN", name: "Open sign-in", follow: "latest" },
        },
      ],
    });
    await editor.controller.openTarget(`${VITE_URL}/login`);
    await stepRows(page).first().click();
    await page.locator("#edit-shared-block").click();
    await expect(page.locator("#open-case-id")).toHaveText("Shared block");
    await stepRows(page).last().click();
    await insertStep(page, "Record after");
    await startPreparedRecording(page, editor);
    await editor.controller.page!.getByRole("button", { name: "Show recovery options" }).click();
    await stopRecording(editor, page, "Show the recovery options.");
    await expect(stepRows(page).last()).toContainText("recovery options");

    await page.getByRole("button", { name: "Insert", exact: true }).click();
    const item = page.getByRole("menuitem", { name: "Record after" });
    await expect(item).toBeDisabled();
    await expect(item).toContainText("Save first");
    await page.keyboard.press("Escape");

    await page.locator("#save-shared-block").click();
    await page.locator("#confirm-shared-block").click();
    await expect(page.locator("#save-shared-block")).toHaveCount(0);
    expect(store.readActiveBlock(uuid)!.steps.map((step) => step.kind)).toEqual(["action", "assert", "action"]);
  });
});

function panelOptions(editor: RunningEditor): Promise<readonly string[]> {
  return editor.controller.desk!.host!.evaluate<readonly string[]>(
    "panel",
    `[...document.querySelectorAll("select")].flatMap((node) => [...node.options].map((option) => option.textContent.trim()))`,
  );
}
