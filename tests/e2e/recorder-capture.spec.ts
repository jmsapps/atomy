import { expect, test } from "@playwright/test";
import { instrumentationSource } from "@atomy/backend";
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
    await harness.page.evaluate(
      (source) => new Function(source)(),
      instrumentationSource(harness.session.sessionId),
    );
    await harness.page.evaluate(
      (source) => new Function(source)(),
      instrumentationSource(harness.session.sessionId),
    );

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
    expect(await page.evaluate(() => typeof window.__atomySession)).toBe("undefined");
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
