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
  frameUrl: "http://127.0.0.1:8751/login",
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
  const approved = ["http://127.0.0.1:8751"];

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
    expect(admit(state, { ...BASE, frameUrl: "http://127.0.0.1:5174/login" })).toEqual({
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
