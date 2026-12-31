import { describe, expect, it } from "vitest";
import { isOverrideStale } from "./case-draft.js";
import { reduceEvents, reviseOperations } from "./recorder-reducer.js";
import type { RecorderEvent } from "./recorder.js";

let sequence = 0;
function ev(over: Partial<RecorderEvent>): RecorderEvent {
  sequence += 1;
  return {
    sessionId: "s1",
    documentId: "d1",
    frameUrl: "http://127.0.0.1:5174/login",
    sequence,
    type: "click",
    ...over,
  } as RecorderEvent;
}

const emailField = { tag: "input", label: "Email", inputType: "email", matchCount: 1 };
const cityField = { tag: "input", label: "City", inputType: "text", matchCount: 1 };
const checkbox = { tag: "input", name: "Send product updates", inputType: "checkbox", matchCount: 1 };
const signIn = { tag: "button", role: "button", name: "Sign in", matchCount: 1 };

describe("REC-01 reduction", () => {
  it("seeds exactly one portable start navigation", () => {
    const steps = reduceEvents([], { seedStartPath: "/login" });
    expect(steps).toHaveLength(1);
    expect(steps[0]?.step).toMatchObject({ action: "goto", value: "/login" });
  });

  it("coalesces typing and blur into one fill", () => {
    const steps = reduceEvents([
      ev({ type: "input-commit", target: cityField, value: "Toron" }),
      ev({ type: "input-commit", target: cityField, value: "Toronto" }),
    ]);
    expect(steps).toHaveLength(1);
    expect(steps[0]?.step).toMatchObject({ action: "fill", value: "Toronto" });
  });

  it("reduces a checkbox click and its change to one state action", () => {
    const steps = reduceEvents([
      ev({ type: "click", target: checkbox }),
      ev({ type: "change", target: checkbox, checked: true }),
    ]);
    expect(steps).toHaveLength(1);
    expect(steps[0]?.step).toMatchObject({ action: "check" });
    expect(steps[0]?.sequences).toHaveLength(2);
  });

  it("keeps a submit click once and adds no implicit second goto", () => {
    const steps = reduceEvents([
      ev({ type: "click", target: signIn }),
      ev({ type: "navigate", url: "/dashboard", navigationKind: "caused" }),
    ]);
    expect(steps).toHaveLength(1);
    expect(steps[0]?.step).toMatchObject({ action: "click" });
  });

  it("keeps an Enter submit once and drops the redirect it caused", () => {
    const steps = reduceEvents([
      ev({ type: "key-commit", key: "Enter" }),
      ev({ type: "navigate", url: "/dashboard", navigationKind: "caused" }),
      ev({ type: "navigate", url: "/dashboard/overview", navigationKind: "caused" }),
    ]);
    expect(steps).toHaveLength(1);
    expect(steps[0]?.step).toMatchObject({ action: "press", value: "Enter" });
  });

  it("drops the navigation that opened the recording", () => {
    const steps = reduceEvents([
      ev({ type: "navigate", url: "/login", navigationKind: "initial" }),
      ev({ type: "click", target: signIn }),
    ]);
    expect(steps).toHaveLength(1);
    expect(steps[0]?.step).toMatchObject({ action: "click" });
  });

  it("keeps a deliberately entered URL as its own step", () => {
    const steps = reduceEvents([
      ev({ type: "click", target: signIn }),
      ev({ type: "navigate", url: "/customers", navigationKind: "deliberate" }),
    ]);
    expect(steps).toHaveLength(2);
    expect(steps[1]?.step).toMatchObject({ action: "goto", value: "/customers" });
  });

  it("records one click for a repeated click on the same control", () => {
    const steps = reduceEvents([
      ev({ type: "click", target: signIn }),
      ev({ type: "click", target: signIn }),
    ]);
    expect(steps).toHaveLength(1);
  });

  it("keeps two clicks on different controls", () => {
    const steps = reduceEvents([
      ev({ type: "click", target: signIn }),
      ev({ type: "click", target: { ...signIn, name: "Cancel" } }),
    ]);
    expect(steps).toHaveLength(2);
  });

  it("orders by sequence regardless of arrival order", () => {
    const first = ev({ type: "input-commit", target: emailField, value: "qa@example.test" });
    const second = ev({ type: "click", target: signIn });
    const steps = reduceEvents([second, first]);
    expect(steps.map((entry) => entry.step.action)).toEqual(["fill", "click"]);
  });

  it("reduces a whole login trace to one operation per gesture", () => {
    const steps = reduceEvents(
      [
        ev({ type: "navigate", url: "/login", navigationKind: "initial" }),
        ev({ type: "input-commit", target: emailField, value: "qa@example.test" }),
        ev({ type: "input-commit", target: { tag: "input", label: "Password", inputType: "password", matchCount: 1 }, sensitive: true }),
        ev({ type: "click", target: signIn }),
        ev({ type: "navigate", url: "/dashboard", navigationKind: "caused" }),
      ],
      { seedStartPath: "/login" },
    );
    expect(steps.map((entry) => entry.step.action)).toEqual(["goto", "fill", "fill", "click"]);
    expect(JSON.stringify(steps)).not.toContain("practice-password");
  });
});

describe("coalescing an edit and the click that began it (REC-02, ST-7.1)", () => {
  const base = { sessionId: "s", documentId: "d", frameUrl: "http://app.test/login" };
  const field = { tag: "input", inputType: "text", label: "Email", matchCount: 1 };

  it("reads a click into a field and its commit as one fill", () => {
    const reduced = reduceEvents([
      { ...base, sequence: 1, type: "click", target: field },
      { ...base, sequence: 2, type: "input-commit", target: field, value: "qa@example.test" },
    ]);

    expect(reduced).toHaveLength(1);
    expect(reduced[0]?.step).toMatchObject({ action: "fill", value: "qa@example.test" });
    // The edit carries the operation; the click that only focused it does not.
    expect(reduced[0]?.sequences).toEqual([2]);
  });

  it("keeps a click that acts on something, not just focuses it", () => {
    const button = { tag: "button", role: "button", name: "Sign in", matchCount: 1 };
    const reduced = reduceEvents([
      { ...base, sequence: 1, type: "click", target: button },
      { ...base, sequence: 2, type: "input-commit", target: field, value: "qa@example.test" },
    ]);

    expect(reduced.map((entry) => entry.step.action)).toEqual(["click", "fill"]);
  });

  it("coalesces a click and every commit the same edit produced", () => {
    const reduced = reduceEvents([
      { ...base, sequence: 1, type: "click", target: field },
      { ...base, sequence: 2, type: "input-commit", target: field, value: "half" },
      { ...base, sequence: 3, type: "input-commit", target: field, value: "qa@example.test" },
    ]);

    expect(reduced).toHaveLength(1);
    expect(reduced[0]?.step).toMatchObject({ action: "fill", value: "qa@example.test" });
  });

  it("keeps a toggle's click and change as the one state action it already was", () => {
    const checkbox = { tag: "input", inputType: "checkbox", label: "Remember me", matchCount: 1 };
    const reduced = reduceEvents([
      { ...base, sequence: 1, type: "click", target: checkbox },
      { ...base, sequence: 2, type: "change", target: checkbox, checked: true },
    ]);

    expect(reduced).toHaveLength(1);
    expect(reduced[0]?.step).toMatchObject({ action: "check" });
  });
});

describe("addresses recorded in the selected environment (ST-28.4)", () => {
  const opened = [{ sequences: [4], step: { kind: "action" as const, action: "goto" as const, value: "http://localhost:5174/login" } }];
  const reworded = new Map([[4, { description: "Open the sign-in page." }]]);

  it("keeps the wording current when the address becomes a path", () => {
    const [entry] = reviseOperations(opened, reworded, "http://localhost:5174");
    expect(entry?.step).toMatchObject({ value: "/login", description: "Open the sign-in page." });
    expect(isOverrideStale({ id: "s1", enabled: true, ...entry!.step })).toBe(false);
  });

  it("leaves an address on another site alone", () => {
    const [entry] = reviseOperations(opened, new Map(), "https://sit.example.test");
    expect(entry?.step.value).toBe("http://localhost:5174/login");
  });
});
