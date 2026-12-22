import { describe, expect, it } from "vitest";
import {
  admit,
  createAdmissionState,
  forgetDocument,
  parseRecorderEvent,
  stepForEvent,
  type RecorderEvent,
} from "./recorder.js";

const BASE = {
  sessionId: "s1",
  documentId: "d1",
  frameUrl: "http://127.0.0.1:5174/login",
  sequence: 1,
  type: "click" as const,
  target: { tag: "button", role: "button", name: "Sign in", matchCount: 1 },
};

describe("recorder event envelope", () => {
  it("accepts a well-formed event", () => {
    expect(parseRecorderEvent(BASE)).toMatchObject({ sessionId: "s1", sequence: 1, type: "click" });
  });

  it.each([
    [{ ...BASE, sessionId: "" }],
    [{ ...BASE, documentId: 7 }],
    [{ ...BASE, frameUrl: "" }],
    [{ ...BASE, sequence: -1 }],
    [{ ...BASE, sequence: 1.5 }],
    [{ ...BASE, type: "evaluate" }],
    [{ ...BASE, target: { tag: "button" } }],
    [null],
    ["click"],
  ])("rejects a malformed event %j", (raw) => {
    expect(parseRecorderEvent(raw)).toBeNull();
  });

  it("never carries a value from a sensitive source, whatever the page sent", () => {
    const parsed = parseRecorderEvent({
      ...BASE,
      type: "input-commit",
      sensitive: true,
      value: "practice-password",
    });
    expect(parsed).not.toBeNull();
    expect(parsed?.sensitive).toBe(true);
    expect(parsed?.value).toBeUndefined();
    expect(JSON.stringify(parsed)).not.toContain("practice-password");
  });

  it("drops undeclared fields rather than passing them through", () => {
    const parsed = parseRecorderEvent({ ...BASE, script: "fetch('/secrets')", cookies: "a=b" });
    expect(parsed).not.toBeNull();
    expect(Object.keys(parsed as object)).not.toContain("script");
    expect(Object.keys(parsed as object)).not.toContain("cookies");
  });
});

describe("admission", () => {
  const approved = ["http://127.0.0.1:5174"];

  it("admits events in increasing sequence", () => {
    const state = createAdmissionState("s1", approved);
    expect(admit(state, BASE).ok).toBe(true);
    expect(admit(state, { ...BASE, sequence: 2 }).ok).toBe(true);
  });

  it("rejects a duplicate and an out-of-order delivery", () => {
    const state = createAdmissionState("s1", approved);
    admit(state, { ...BASE, sequence: 5 });
    expect(admit(state, { ...BASE, sequence: 5 })).toEqual({ ok: false, reason: "duplicate" });
    expect(admit(state, { ...BASE, sequence: 3 })).toEqual({ ok: false, reason: "out-of-order" });
  });

  it("rejects an event from a previous session", () => {
    const state = createAdmissionState("s2", approved);
    expect(admit(state, BASE)).toEqual({ ok: false, reason: "stale-session" });
  });

  it("rejects an event from an unapproved origin", () => {
    const state = createAdmissionState("s1", approved);
    expect(admit(state, { ...BASE, frameUrl: "http://127.0.0.1:5175/login" })).toEqual({
      ok: false,
      reason: "unapproved-origin",
    });
  });

  it("tracks sequences per document, so a new document starts clean", () => {
    const state = createAdmissionState("s1", approved);
    admit(state, { ...BASE, sequence: 9 });
    expect(admit(state, { ...BASE, documentId: "d2", sequence: 1 }).ok).toBe(true);
    expect(admit(state, { ...BASE, sequence: 9 }).ok).toBe(false);
    forgetDocument(state, "d1");
    expect(admit(state, { ...BASE, sequence: 9 }).ok).toBe(true);
  });
});

describe("step proposals", () => {
  const event = (over: Partial<RecorderEvent>): RecorderEvent => ({ ...BASE, ...over } as RecorderEvent);

  it("binds a credential by alias rather than by value", () => {
    const step = stepForEvent(event({ type: "input-commit", sensitive: true }));
    expect(step).toMatchObject({ action: "fill", value: "{credential: qa.password}" });
  });

  it("maps a checkbox change to check or uncheck", () => {
    const target = { tag: "input", inputType: "checkbox", name: "Send product updates", matchCount: 1 };
    expect(stepForEvent(event({ type: "change", target, checked: true }))).toMatchObject({
      action: "check",
    });
    expect(stepForEvent(event({ type: "change", target, checked: false }))).toMatchObject({
      action: "uncheck",
    });
  });

  it("maps a select change to a select action carrying the option", () => {
    const target = { tag: "select", name: "Plan", matchCount: 1 };
    expect(stepForEvent(event({ type: "change", target, value: "Premium" }))).toMatchObject({
      action: "select",
      value: "Premium",
    });
  });

  it("proposes nothing for a pick", () => {
    expect(stepForEvent(event({ type: "pick" }))).toBeNull();
  });
});

describe("admitting only what the controller saw (ST-2.1)", () => {
  const APPROVED = "http://127.0.0.1:5174";
  const inTheMainFrame = {
    frameUrl: `${APPROVED}/login`,
    mainFrame: true,
    current: true,
  };

  it("accepts an event whose own account agrees with the controller", () => {
    const state = createAdmissionState("s1", [APPROVED]);
    expect(admit(state, BASE, inTheMainFrame)).toMatchObject({ ok: true });
  });

  it("refuses an event from a frame claiming to be somewhere else", () => {
    const state = createAdmissionState("s1", [APPROVED]);
    const forged = { ...BASE, frameUrl: `${APPROVED}/login` };

    expect(
      admit(state, forged, {
        frameUrl: "http://evil.test/frame",
        mainFrame: false,
        current: true,
      }),
    ).toEqual({ ok: false, reason: "unapproved-origin" });
  });

  it("refuses a subframe on the approved origin from speaking for the page", () => {
    const state = createAdmissionState("s1", [APPROVED]);

    expect(admit(state, BASE, { ...inTheMainFrame, mainFrame: false })).toEqual({
      ok: false,
      reason: "forged-frame",
    });
  });

  it("refuses an event from a document the controller has moved on from", () => {
    const state = createAdmissionState("s1", [APPROVED]);

    expect(admit(state, BASE, { ...inTheMainFrame, current: false })).toEqual({
      ok: false,
      reason: "stale-document",
    });
  });

  it("refuses a page proposal that tries to bind a credential", () => {
    const state = createAdmissionState("s1", [APPROVED]);
    const proposal = {
      ...BASE,
      type: "input-commit" as const,
      target: { tag: "input", inputType: "password", label: "Password", matchCount: 1 },
      credential: "qa.password",
    };

    expect(admit(state, proposal, inTheMainFrame)).toEqual({
      ok: false,
      reason: "privileged-field",
    });
    expect(parseRecorderEvent(proposal)).toBeNull();
  });

  it("refuses a page proposal that claims the analyst already confirmed it", () => {
    const state = createAdmissionState("s1", [APPROVED]);
    const proposal = {
      ...BASE,
      type: "input-commit" as const,
      target: { tag: "input", inputType: "text", label: "Email", matchCount: 1 },
      value: "planted@example.test",
      confirmed: true,
    };

    expect(admit(state, proposal, inTheMainFrame)).toEqual({
      ok: false,
      reason: "privileged-field",
    });
  });

  it("refuses a page proposal carrying a screenshot checkpoint", () => {
    const state = createAdmissionState("s1", [APPROVED]);
    const proposal = {
      ...BASE,
      type: "screenshot" as const,
      checkpoint: { id: "shot-1", caption: "planted", masks: [] },
    };

    expect(admit(state, proposal, inTheMainFrame)).toEqual({
      ok: false,
      reason: "privileged-field",
    });
  });

  it("captures a value the page typed as unresolved, never as reviewed test data", () => {
    const typed = parseRecorderEvent({
      ...BASE,
      type: "input-commit",
      target: { tag: "input", inputType: "text", label: "Email", matchCount: 1 },
      value: "qa@example.test",
    });

    expect(typed).not.toBeNull();
    expect(stepForEvent(typed as RecorderEvent)).toMatchObject({
      action: "fill",
      value: "qa@example.test",
      unresolved: true,
    });
  });

  it("still deduplicates and orders admitted deliveries", () => {
    const state = createAdmissionState("s1", [APPROVED]);

    expect(admit(state, { ...BASE, sequence: 2 }, inTheMainFrame)).toMatchObject({ ok: true });
    expect(admit(state, { ...BASE, sequence: 2 }, inTheMainFrame)).toEqual({
      ok: false,
      reason: "duplicate",
    });
    expect(admit(state, { ...BASE, sequence: 1 }, inTheMainFrame)).toEqual({
      ok: false,
      reason: "out-of-order",
    });
    expect(admit(state, { ...BASE, sessionId: "other" }, inTheMainFrame)).toEqual({
      ok: false,
      reason: "stale-session",
    });
  });
});

describe("a check confirmed in the element menu (ST-3.1)", () => {
  const APPROVED = "http://127.0.0.1:5174";
  const inTheMainFrame = { frameUrl: `${APPROVED}/login`, mainFrame: true, current: true };

  const confirmed = {
    ...BASE,
    type: "check" as const,
    target: { tag: "h2", role: "heading", name: "Recent activity", matchCount: 1 },
    property: "visibility",
    operator: "visible",
  };

  it("becomes an assert step on the picked target", () => {
    const state = createAdmissionState("s1", [APPROVED]);
    const admitted = admit(state, confirmed, inTheMainFrame);
    expect(admitted.ok).toBe(true);
    if (!admitted.ok) return;

    expect(stepForEvent(admitted.event)).toEqual({
      kind: "assert",
      target: { role: "heading", name: "Recent activity" },
      operator: "visible",
      property: "visibility",
    });
  });

  it("carries the expected text of a text check", () => {
    const text = parseRecorderEvent({
      ...confirmed,
      property: "text",
      operator: "equals",
      expected: "Recent activity",
    });
    expect(stepForEvent(text as RecorderEvent)).toMatchObject({
      kind: "assert",
      operator: "equals",
      expected: "Recent activity",
    });
  });

  it("marks an ambiguous target so it cannot be saved unscoped", () => {
    const many = parseRecorderEvent({
      ...confirmed,
      target: { ...confirmed.target, matchCount: 3 },
    });
    expect(stepForEvent(many as RecorderEvent)).toMatchObject({ ambiguous: true });
  });

  it("defaults to a visibility check when none was named", () => {
    const bare = parseRecorderEvent({
      sessionId: "s1",
      documentId: "d1",
      frameUrl: `${APPROVED}/login`,
      sequence: 1,
      type: "check",
      target: { tag: "h2", role: "heading", name: "Recent activity", matchCount: 1 },
    });
    expect(stepForEvent(bare as RecorderEvent)).toMatchObject({ operator: "visible" });
  });

  it.each([["sudo"], ["drop"], ["visible; drop"], [7], [{}]])(
    "refuses %s as an operator",
    (operator) => {
      expect(parseRecorderEvent({ ...confirmed, operator })).toBeNull();
    },
  );

  it("refuses a property outside the assertion matrix", () => {
    expect(parseRecorderEvent({ ...confirmed, property: "credentials" })).toBeNull();
  });
});
