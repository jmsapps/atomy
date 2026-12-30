import { expect, test } from "@playwright/test";
import { bridgeFor, instrumentationSource, locatorFor, runCase } from "@atomy/backend";
import { draftFromRecording, draftToDefinition, freezePlan, type CaseDefinition } from "@atomy/core";
import { randomUUID } from "node:crypto";
import { capturedSummaries, openRecorderTarget, stepSummaries, type RecorderHarness } from "../support/recorder.js";
import { ALT_VITE_URL, PRACTICE_ACCOUNT, VITE_URL, signIn } from "../support/practice.js";

const TARGETS = [
  { name: "Vite React", url: VITE_URL },
] as const;

test.describe("safe ordered capture (ST-5.1)", () => {
  let harness: RecorderHarness;

  test.afterEach(async () => {
    await harness?.stop();
  });

  test("double initialization still produces exactly one click (FW-01)", async () => {
    harness = await openRecorderTarget(`${VITE_URL}/login`);
    await harness.session.start(harness.page);

    // Re-running the init script must not install a second set of listeners.
    await bridgeFor(harness.page)!.evaluate(instrumentationSource(harness.session.sessionId));
    await bridgeFor(harness.page)!.evaluate(instrumentationSource(harness.session.sessionId));

    await harness.page.getByRole("button", { name: "Show recovery options" }).click();
    await expect.poll(() => stepSummaries(harness.session).length).toBeGreaterThan(0);

    const clicks = stepSummaries(harness.session).filter((entry) => entry.startsWith("click"));
    expect(clicks).toEqual(["click Show recovery options"]);
  });

  test("recording again after finishing captures afresh (REC-01)", async () => {
    harness = await openRecorderTarget(`${VITE_URL}/login`);
    await harness.session.start(harness.page);

    await harness.page.getByRole("button", { name: "Show recovery options" }).click();
    await expect.poll(() => stepSummaries(harness.session).length).toBeGreaterThan(0);
    await harness.session.finish(harness.page);

    // Finishing tore the instrumentation down. A second recording has to arm it
    // again, and must not carry the first recording's steps into the new one.
    await harness.session.start(harness.page);
    expect(stepSummaries(harness.session)).toEqual([]);

    await harness.page.getByRole("button", { name: "Show recovery options" }).click();
    await expect.poll(() => stepSummaries(harness.session).length).toBeGreaterThan(0);

    const second = stepSummaries(harness.session);
    // One step, not two: the earlier recording did not leak into this one.
    expect(second).toEqual(["click Show recovery options"]);
  });

  test("leaves the target's layout, scrolling and focus untouched", async () => {
    harness = await openRecorderTarget(`${VITE_URL}/login`);
    const page = harness.page;
    await signIn(page, VITE_URL);
    await page.getByRole("heading", { name: "Recent activity" }).waitFor();

    const before = await page.evaluate(() => ({
      width: document.documentElement.scrollWidth,
      height: document.documentElement.scrollHeight,
      bodyChildren: document.body.children.length,
    }));

    await harness.session.start(page);
    await harness.session.inspect(page);
    await page.mouse.move(200, 200);
    await harness.session.start(page);

    const after = await page.evaluate(() => ({
      width: document.documentElement.scrollWidth,
      height: document.documentElement.scrollHeight,
      bodyChildren: document.body.children.length,
    }));

    expect(after.width).toBe(before.width);
    expect(after.height).toBe(before.height);
    expect(after.bodyChildren).toBe(before.bodyChildren);

    // The highlight lives outside <body> and never intercepts hit testing.
    const highlight = await page.evaluate(() => {
      const node = document.querySelector("[data-atomy-highlight]");
      if (node === null) return null;
      const style = getComputedStyle(node);
      return { pointerEvents: style.pointerEvents, position: style.position, parent: node.parentElement?.tagName };
    });
    if (highlight !== null) {
      expect(highlight.pointerEvents).toBe("none");
      expect(highlight.position).toBe("fixed");
      expect(highlight.parent).toBe("HTML");
    }
  });

  test("keeps a slow sign-in across sites as one click, and still records a typed address", async () => {
    harness = await openRecorderTarget(`${VITE_URL}/login`, [ALT_VITE_URL]);
    const { page, session } = harness;
    const context = page.context();
    const answer = async (path: string, body: string): Promise<void> => {
      await context.route(`**/${path}?*`, (route) => route.fulfill({ contentType: "text/html", body }));
    };
    await answer("authorize", `<form method="post" action="${VITE_URL}/callback?code=recorded"></form>
      <script>setTimeout(() => document.forms[0].submit(), 1200)</script>`);
    await answer("callback", '<meta http-equiv="refresh" content="1.2;url=/signed-in?from=callback">');
    await answer("signed-in", `<h1>Signing in</h1><script>setTimeout(() => {
      history.pushState({}, "", "/home");
      document.querySelector("h1").textContent = "Home";
    }, 1200)</script>`);
    await answer("report", "<h1>Report</h1>");
    await page.evaluate((site) => {
      document.body.innerHTML = `<button onclick="location.href='${site}/authorize?state=recorded'">Sign in with Microsoft</button>`;
    }, ALT_VITE_URL);
    await session.start(page);

    await page.getByRole("button", { name: "Sign in with Microsoft" }).click();
    await expect(page.getByRole("heading", { name: "Home" })).toBeVisible({ timeout: 10_000 });
    expect(new URL(page.url()).pathname).toBe("/home");
    expect(session.mode).toBe("recording");
    expect(capturedSummaries(session)).toEqual(["click Sign in with Microsoft"]);

    await page.waitForTimeout(1200);
    await page.goto(`${VITE_URL}/report?year=2026`);
    await expect.poll(() => capturedSummaries(session)).toEqual(["click Sign in with Microsoft", "goto /report?year=2026"]);
  });

  test("names a button by what it shows, wherever inside it the click lands", async () => {
    harness = await openRecorderTarget(`${VITE_URL}/login`);
    const { page, session } = harness;
    await page.evaluate(() => {
      const icon = '<svg width="20" height="20"><path d="M0 0h20v20H0z"/></svg>';
      document.body.innerHTML = `
        <form onsubmit="return false" style="padding: 240px 40px">
          <input type="submit" id="next" value="Next">
          <input type="button" id="no" value="No">
          <input type="submit" id="yes" value="Yes" aria-label="Stay signed in">
          <input type="submit" id="plain">
          <button type="button">${icon.replace("<svg", '<svg id="in-button"')}<span>Sign in with Microsoft</span></button>
          <button type="button" aria-label="Close">${icon.replace("<svg", '<svg id="icon-only"')}</button>
          <div role="button" tabindex="0"><img id="in-tile" alt="" width="20" height="20"><div>qa@example.test</div></div>
          <input type="image" id="picture" alt="Search" width="20" height="20">
          <input type="reset" id="reset">
        </form>`;
    });
    await session.start(page);
    for (const id of ["next", "no", "yes", "plain", "in-button", "icon-only", "in-tile", "picture", "reset"]) await page.locator(`#${id}`).click();

    await expect.poll(() => capturedSummaries(session).length).toBe(9);
    const targets = session.steps().flatMap(({ step }) => (step.action === "click" ? [step.target] : []));
    expect(targets.map((target) => [target?.role, target?.name])).toEqual([
      ["button", "Next"],
      ["button", "No"],
      ["button", "Stay signed in"],
      ["button", "Submit"],
      ["button", "Sign in with Microsoft"],
      ["button", "Close"],
      ["button", "qa@example.test"],
      ["button", "Search"],
      ["button", "Reset"],
    ]);
    for (const target of targets) {
      await expect(page.getByRole(target!.role as "button", { name: target!.name!, exact: true })).toHaveCount(1);
    }
  });

  test("names elements the way the browser does, so a hidden or drawn mark cannot break replay", async () => {
    harness = await openRecorderTarget(`${VITE_URL}/login`);
    const { page, session } = harness;
    await page.evaluate(() => {
      document.body.innerHTML = `
        <style>.drawn::after { content: " *" } .gone { display: none }</style>
        <form onsubmit="return false" style="padding: 240px 40px">
          <label for="city">City <span aria-hidden="true">*</span></label><input id="city">
          <label class="drawn" for="town">Town</label><input id="town">
          <label>Region<span class="gone"> (required)</span> <input id="region"></label>
          <span id="first">Post</span><span id="second">code <i aria-hidden="true">*</i></span>
          <input id="code" aria-labelledby="first second" aria-label="Ignored">
          <button type="button" id="save">Save <span aria-hidden="true">✓</span></button>
          <button type="button" id="find"><img alt="Find" width="20" height="20"></button>
          <button type="button" id="help" title="Help"></button>
          <button type="button" id="card" style="padding: 20px"><div>Ada</div><div>Admin</div></button>
          <button type="button" id="details" aria-label="Details"><i title="More" style="display: block; width: 20px; height: 20px"></i></button>
          <input id="note" title="Note" placeholder="Write here">
          <label for="branch">Branch <button type="button">Clear</button></label><input id="branch">
          <p id="total">Total <span aria-hidden="true">*</span></p>
        </form>`;
    });
    await session.start(page);
    for (const id of ["city", "town", "region", "code", "note", "branch"]) await page.locator(`#${id}`).fill(`${id} value`);
    for (const id of ["save", "find", "help", "details"]) await page.locator(`#${id}`).click();
    await page.locator("#card").click({ position: { x: 5, y: 5 } });
    await page.locator("#total").click();

    const targetsSoFar = () => session.steps().flatMap(({ step }) => step.target ?? []);
    await expect.poll(() => targetsSoFar().length).toBe(12);
    const targets = targetsSoFar();
    expect(targets.map(({ role, name }) => [role, name])).toEqual([
      ["textbox", "City"],
      ["textbox", "Town *"],
      ["textbox", "Region"],
      ["textbox", "Post code"],
      ["textbox", "Note"],
      ["textbox", "Branch Clear"],
      ["button", "Save"],
      ["button", "Find"],
      ["button", "Help"],
      ["button", "Details"],
      ["button", "Ada Admin"],
      [undefined, "Total *"],
    ]);
    for (const target of targets) await expect(locatorFor(page, target)).toHaveCount(1);
  });

  test("never carries a credential, a keystroke or pasted text in an event", async () => {
    harness = await openRecorderTarget(`${VITE_URL}/login`);
    const page = harness.page;
    await harness.session.start(page);

    await page.getByLabel("Email", { exact: true }).fill(PRACTICE_ACCOUNT.email);
    await page.getByLabel("Password", { exact: true }).fill("super-secret-value");
    await page.getByLabel("Email", { exact: true }).focus();
    await page.keyboard.type("extra");
    await page.getByRole("button", { name: "Sign in" }).click();

    await expect.poll(() => stepSummaries(harness.session).length).toBeGreaterThan(1);

    const serialized = JSON.stringify(harness.session.steps());
    expect(serialized).not.toContain("super-secret-value");
    // The password field contributes a step, bound by alias rather than by value.
    expect(serialized).toContain("{credential: qa.password}");
  });

  test("rejects stale, duplicate and malformed deliveries", async () => {
    harness = await openRecorderTarget(`${VITE_URL}/login`);
    await harness.session.start(harness.page);
    const base = {
      sessionId: harness.session.sessionId,
      documentId: "d-probe",
      frameUrl: `${VITE_URL}/login`,
      sequence: 10,
      type: "click",
      target: { tag: "button", role: "button", name: "Sign in", matchCount: 1 },
    };

    harness.session.handleRawEvent(base);
    const after = harness.session.steps().length;

    harness.session.handleRawEvent(base); // duplicate
    harness.session.handleRawEvent({ ...base, sequence: 4 }); // out of order
    harness.session.handleRawEvent({ ...base, sessionId: "another-session" }); // stale
    harness.session.handleRawEvent({ ...base, frameUrl: `${ALT_VITE_URL}/login` }); // other origin
    harness.session.handleRawEvent({ nonsense: true }); // malformed

    expect(harness.session.steps()).toHaveLength(after);
    expect(harness.session.snapshot().rejected).toEqual([
      "duplicate",
      "out-of-order",
      "stale-session",
      "unapproved-origin",
      "malformed",
    ]);
  });
});

test.describe("session recovery and teardown (ST-5.2)", () => {
  let harness: RecorderHarness;

  test.afterEach(async () => {
    await harness?.stop();
  });

  test("pausing stops capture, flags the gap and requires an explicit resume (FW-09)", async () => {
    harness = await openRecorderTarget(`${VITE_URL}/login`);
    const page = harness.page;
    await harness.session.start(page);

    await page.getByRole("button", { name: "Show recovery options" }).click();
    await expect.poll(() => capturedSummaries(harness.session).length).toBe(1);

    await harness.session.pause(page, "The editor disconnected.");
    await page.getByRole("button", { name: "Show recovery options" }).click();
    await page.getByLabel("Email", { exact: true }).fill("ignored@example.test");

    await expect.poll(() => harness.session.snapshot().gapFlagged).toBe(true);
    expect(capturedSummaries(harness.session)).toHaveLength(1);
    expect(harness.session.snapshot().pauseReason).toContain("disconnected");

    await harness.session.resume(page);
    expect(harness.session.snapshot().gapFlagged).toBe(false);

    // Resuming leaves a visible manual gap behind (REC-03), then capture continues.
    const manual = harness.session.steps().filter((entry) => entry.step.kind === "manual");
    expect(manual).toHaveLength(1);
    expect(manual[0]?.step.description).toContain("disconnected");

    await page.getByRole("button", { name: "Sign in" }).click();
    await expect.poll(() => capturedSummaries(harness.session).length).toBe(3);
  });

  test("finishing detaches listeners so nothing further is captured (FW-07)", async () => {
    harness = await openRecorderTarget(`${VITE_URL}/login`);
    const page = harness.page;
    await harness.session.start(page);

    await page.getByRole("button", { name: "Show recovery options" }).click();
    await expect.poll(() => capturedSummaries(harness.session).length).toBe(1);

    await harness.session.finish(page);
    const atFinish = capturedSummaries(harness.session).length;

    await page.getByLabel("Email", { exact: true }).fill("after@example.test");
    await page.getByRole("button", { name: "Sign in" }).click();

    expect(capturedSummaries(harness.session)).toHaveLength(atFinish);
    // No highlight survives teardown.
    expect(await page.locator("[data-atomy-highlight]").count()).toBe(0);
    expect(await page.evaluate(() => Object.keys(window).filter((key) => /atomy/i.test(key)))).toEqual([]);
  });

  test("a second session on the same page receives exactly one click (FW-07)", async () => {
    harness = await openRecorderTarget(`${VITE_URL}/login`);
    await harness.session.start(harness.page);
    await harness.page.getByRole("button", { name: "Show recovery options" }).click();
    await expect.poll(() => capturedSummaries(harness.session).length).toBe(1);
    await harness.session.finish(harness.page);
    await harness.stop();

    harness = await openRecorderTarget(`${VITE_URL}/login`);
    await harness.session.start(harness.page);
    await harness.page.getByRole("button", { name: "Show recovery options" }).click();

    await expect.poll(() => capturedSummaries(harness.session).length).toBe(1);
    expect(capturedSummaries(harness.session)).toEqual(["click Show recovery options"]);
  });

  test("capture pauses when the target leaves the approved origins", async () => {
    harness = await openRecorderTarget(`${VITE_URL}/login`);
    await harness.session.start(harness.page);

    await harness.page.goto(`${ALT_VITE_URL}/login`);

    await expect.poll(() => harness.session.mode).toBe("paused");
    expect(harness.session.snapshot().pauseReason).toContain("outside the approved origins");
  });

  test("closing the target stops recording (FW-09)", async () => {
    harness = await openRecorderTarget(`${VITE_URL}/login`);
    await harness.session.start(harness.page);
    expect(harness.session.mode).toBe("recording");

    await harness.controller.closeTarget();
    await harness.session.finish(null);

    expect(harness.session.mode).toBe("stopped");
    expect(harness.controller.page).toBeNull();
  });
});

for (const target of TARGETS) {
  test.describe(`${target.name} ordered capture across navigation (ST-5.4, ST-5.6)`, () => {
    let harness: RecorderHarness;

    test.afterEach(async () => {
      await harness?.stop();
    });

    test("records one operation per gesture and one start navigation (FW-02)", async () => {
      harness = await openRecorderTarget(`${target.url}/login`);
      const page = harness.page;
      await harness.session.start(page);

      await page.getByLabel("Email", { exact: true }).fill(PRACTICE_ACCOUNT.email);
      await page.getByLabel("Password", { exact: true }).fill(PRACTICE_ACCOUNT.password);
      await page.getByRole("button", { name: "Sign in" }).click();
      await page.getByRole("heading", { name: "Dashboard" }).waitFor();

      await expect.poll(() => stepSummaries(harness.session).length).toBeGreaterThanOrEqual(4);
      const summaries = stepSummaries(harness.session);

      // One portable start navigation, and no second implicit goto.
      expect(summaries.filter((entry) => entry.startsWith("goto"))).toHaveLength(1);
      expect(summaries[0]).toContain("goto");

      // Each field is filled once, in order, and the submission is recorded once.
      const fills = summaries.filter((entry) => entry.startsWith("fill"));
      expect(fills).toHaveLength(2);
      expect(fills[0]).toContain("Email");
      expect(fills[1]).toContain("Password");
      expect(summaries.filter((entry) => entry === "click Sign in")).toHaveLength(1);
      expect(summaries.at(-1)).toBe("click Sign in");
    });

    test("keeps capturing after the transition and resolves the account control (FW-03)", async () => {
      harness = await openRecorderTarget(`${target.url}/login`);
      const page = harness.page;
      await harness.session.start(page);

      await page.getByLabel("Email", { exact: true }).fill(PRACTICE_ACCOUNT.email);
      await page.getByLabel("Password", { exact: true }).fill(PRACTICE_ACCOUNT.password);
      await page.getByRole("button", { name: "Sign in" }).click();
      await page.getByRole("heading", { name: "Dashboard" }).waitFor();

      const beforeMenu = stepSummaries(harness.session).length;
      await page.getByRole("button", { name: "Account menu" }).click();
      await page.getByRole("menu").waitFor();

      await expect.poll(() => stepSummaries(harness.session).length).toBe(beforeMenu + 1);
      expect(stepSummaries(harness.session).at(-1)).toBe("click Account menu");
    });
  });
}

test.describe("picking a target and confirming a check (ST-3.1)", () => {
  let harness: RecorderHarness;

  test.afterEach(async () => {
    await harness?.stop();
  });

  test("picks Sign in without submitting, and cancelling leaves nothing behind", async () => {
    harness = await openRecorderTarget(`${VITE_URL}/login`);
    const { page, panel, session } = harness;
    await session.start(page);
    const before = capturedSummaries(session).length;
    const url = page.url();
    await page.evaluate(() => {
      const seen: string[] = [];
      (window as never as { seen: string[] }).seen = seen;
      for (const type of ["mousedown", "click", "submit"]) {
        document.addEventListener(type, () => seen.push(type));
      }
    });

    await panel.pick(page.getByRole("button", { name: "Sign in" }));
    await panel.waitForText("1 match");
    await panel.click("Cancel");

    expect(await page.evaluate(() => (window as never as { seen: string[] }).seen)).toEqual([]);
    expect(capturedSummaries(session)).toHaveLength(before);
    expect(page.url()).toBe(url);
    expect(harness.controller.desk!.panelOpen).toBe(false);
    await expect(page.locator("[data-atomy-highlight]")).toBeHidden();
  });

  test("checks an alert and a status message by their text, and replays the check", async () => {
    harness = await openRecorderTarget(`${VITE_URL}/login`);
    const { page, panel, session } = harness;
    await page.evaluate(() => {
      const saved = document.createElement("div");
      saved.setAttribute("role", "status");
      saved.innerHTML = "<strong>Saved.</strong>  Your changes are live.";
      document.querySelector("form")!.after(saved);
    });
    await session.start(page);
    await page.getByRole("button", { name: "Sign in" }).click();

    await panel.pick(page.getByRole("alert"));
    await panel.waitForText("1 match");
    await panel.waitForText("Check that “Email and password are required.” is visible.");
    await panel.click("Add check");
    await panel.pick(page.getByRole("status"));
    await panel.waitForText("1 match");
    await panel.click("Cancel");

    const steps = session.steps().map((entry) => entry.step);
    expect(steps.at(-1)?.target).toEqual({ name: "Email and password are required." });
    const definition = draftToDefinition(draftFromRecording(session.steps(), session.boundaries, "Alert").draft, {
      uuid: randomUUID(),
      id: "ALERT-001",
      revisionId: randomUUID(),
    }) as CaseDefinition;
    const run = await runCase(freezePlan(definition, { baseUrl: VITE_URL }), { headless: true });
    expect(run.outcome, run.reason ?? "").toBe("passed");
  });

  test("confirms a visibility check in two gestures, from every edge and inside a scroller", async () => {
    harness = await openRecorderTarget(`${VITE_URL}/login`);
    const { page, panel, session } = harness;
    await signIn(page, VITE_URL);
    const activity = page.getByRole("heading", { name: "Recent activity" });
    await activity.waitFor();
    await session.start(page);
    const before = capturedSummaries(session).length;

    for (const block of ["start", "end"] as const) {
      await activity.evaluate((node, edge) => node.scrollIntoView({ block: edge }), block);
      const scroll = await page.evaluate(() => window.scrollY);
      const previous = session.steps().at(-1)?.sequences;
      await panel.pick(activity);
      await panel.click("Add check");
      expect(capturedSummaries(session)).toHaveLength(before + 1);
      expect(session.steps().at(-1)!.sequences).not.toEqual(previous);
      expect(session.steps().at(-1)!.step).toMatchObject({
        kind: "assert",
        property: "visibility",
        operator: "visible",
        target: { role: "heading", name: "Recent activity" },
      });
      expect(await page.evaluate(() => window.scrollY)).toBe(scroll);
      expect(session.mode).toBe("recording");
    }
  });

  test("offers a keyboard pick, Escape and a configurable modifier", async () => {
    harness = await openRecorderTarget(`${VITE_URL}/login`);
    const { page, panel, session, controller } = harness;
    await session.start(page);

    await page.getByLabel("Email", { exact: true }).focus();
    await page.keyboard.press("Alt+Shift+P");
    await panel.waitForScreen("check");
    await page.keyboard.press("Escape");
    await expect.poll(() => controller.desk!.panelOpen).toBe(false);
    expect(await page.evaluate(() => document.activeElement?.id)).toBe("email");

    await panel.press("Expand recorder");
    await panel.click("Recorder options");
    await panel.choose("Pick an element with", "Alt + click");
    await panel.click("Collapse panel");
    await panel.pick(page.getByRole("button", { name: "Show recovery options" }), "Alt");
    await panel.click("Cancel");

    const before = capturedSummaries(session).length;
    await page.getByRole("button", { name: "Show recovery options" }).click();
    await expect.poll(() => capturedSummaries(session).length).toBe(before + 1);
    expect(controller.desk!.panelOpen).toBe(false);
  });

  test("walks the page by keyboard from Pick element", async () => {
    harness = await openRecorderTarget(`${VITE_URL}/login`);
    const { page, panel, session } = harness;
    await session.start(page);
    await panel.press("Expand recorder");
    await panel.click("Pick element");
    await expect(page.locator("[data-atomy-highlight]")).toBeVisible();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await panel.waitForScreen("check");
    await panel.click("Add check");
    expect(session.steps().at(-1)!.step.kind).toBe("assert");
    expect(session.mode).toBe("recording");
  });
});
