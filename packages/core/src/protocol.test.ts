import { describe, expect, it } from "vitest";
import { parseCommand, parseStripCommand, STRIP_COMMANDS } from "./protocol.js";
import { parseRecorderEvent } from "./recorder.js";

describe("command parsing", () => {
  it("accepts the three supported commands", () => {
    expect(parseCommand({ id: "1", body: { type: "ping" } })).toEqual({
      id: "1",
      body: { type: "ping" },
    });
    expect(parseCommand({ id: "2", body: { type: "close-target" } })).toEqual({
      id: "2",
      body: { type: "close-target" },
    });
    expect(parseCommand({ id: "3", body: { type: "open-target", url: "http://x.test" } })).toEqual({
      id: "3",
      body: { type: "open-target", url: "http://x.test" },
    });
  });

  it("drops only the declared fields of an open-target command", () => {
    const parsed = parseCommand({
      id: "4",
      body: { type: "open-target", url: "http://x.test", evaluate: "fetch('/secrets')" },
    });
    expect(parsed?.body).toEqual({ type: "open-target", url: "http://x.test" });
  });

  it.each([
    [null],
    ["open-target"],
    [{ body: { type: "ping" } }],
    [{ id: "", body: { type: "ping" } }],
    [{ id: "5" }],
    [{ id: "5", body: null }],
    [{ id: "5", body: { type: "evaluate", script: "1" } }],
    [{ id: "5", body: { type: "open-target" } }],
    [{ id: "5", body: { type: "open-target", url: 7 } }],
  ])("rejects %j", (raw) => {
    expect(parseCommand(raw)).toBeNull();
  });
});

describe("the in-page recorder strip's command path (ST-2.1)", () => {
  it("accepts each declared strip command by name alone", () => {
    for (const type of STRIP_COMMANDS) {
      expect(parseStripCommand({ type })).toEqual({ type });
    }
  });

  it.each([
    ["set-credentials"],
    ["fill-fields"],
    ["save-case"],
    ["export-report"],
    ["open-target"],
    ["evaluate"],
  ])("refuses %s, which is not the strip's to ask for", (type) => {
    expect(parseStripCommand({ type })).toBeNull();
  });

  it("refuses a strip command carrying any payload of its own", () => {
    expect(parseStripCommand({ type: "save-step", value: "secret" })).toBeNull();
    expect(parseStripCommand({ type: "start-recording", credential: "qa.password" })).toBeNull();
    expect(parseStripCommand({ type: "take-screenshot", checkpoint: { id: "x" } })).toBeNull();
  });

  it.each([[null], [undefined], ["start-recording"], [42], [{}], [{ type: 7 }]])(
    "refuses %s as a strip command",
    (raw) => {
      expect(parseStripCommand(raw)).toBeNull();
    },
  );

  it("keeps privileged commands off the strip contract entirely", () => {
    const privileged = ["set-credentials", "save-case", "fill-fields", "commit-import", "run-case"];
    for (const type of privileged) {
      expect(STRIP_COMMANDS as readonly string[]).not.toContain(type);
    }
  });
});

describe("saved values over the authenticated channel (CRED-01, ST-6.2)", () => {
  const SAVE = {
    type: "save-credential",
    referenceId: null,
    role: "password",
    site: "https://portal.example.test",
    field: "Password",
    localName: "Admin password",
    value: "practice-password",
  };

  it("accepts a save with a declared role and a confirmed field", () => {
    const parsed = parseCommand({ id: "1", body: SAVE });
    expect(parsed?.body).toEqual(SAVE);
  });

  it("refuses a save with a role the assertion matrix never declared", () => {
    expect(parseCommand({ id: "1", body: { ...SAVE, role: "master-key" } })).toBeNull();
    expect(parseCommand({ id: "1", body: { ...SAVE, site: 42 } })).toBeNull();
    expect(parseCommand({ id: "1", body: { ...SAVE, value: undefined } })).toBeNull();
  });

  it("carries rename, reveal, revoke and fill by reference alone", () => {
    for (const type of ["reveal-credential", "revoke-credential", "fill-credential"]) {
      expect(parseCommand({ id: "1", body: { type, referenceId: "cred_1" } })?.body).toEqual({
        type,
        referenceId: "cred_1",
      });
      expect(parseCommand({ id: "1", body: { type } })).toBeNull();
    }

    expect(
      parseCommand({ id: "1", body: { type: "rename-credential", referenceId: "cred_1", localName: "New" } })
        ?.body,
    ).toEqual({ type: "rename-credential", referenceId: "cred_1", localName: "New" });
    expect(parseCommand({ id: "1", body: { type: "cancel-credential-request" } })?.body).toEqual({
      type: "cancel-credential-request",
    });
  });

  it("never lets a fill command carry the value itself", () => {
    const parsed = parseCommand({
      id: "1",
      body: { type: "fill-credential", referenceId: "cred_1", value: "practice-password" },
    });

    expect(JSON.stringify(parsed)).not.toContain("practice-password");
  });
});

describe("a page asking for a saved value (CRED-01, CRED-02, ST-6.2)", () => {
  const request = (overrides: Record<string, unknown> = {}) => ({
    sessionId: "session-1",
    documentId: "doc-1",
    frameUrl: "http://127.0.0.1:5174/login",
    sequence: 4,
    type: "credential-request",
    requestMode: "create",
    selector: "#password",
    target: { tag: "input", inputType: "password", matchCount: 1, label: "Password" },
    ...overrides,
  });

  it("accepts a selection that proposes where, and nothing more", () => {
    const parsed = parseRecorderEvent(request());
    expect(parsed).toMatchObject({ type: "credential-request", requestMode: "create", selector: "#password" });
  });

  it("refuses a request that tries to carry a value or a binding", () => {
    expect(parseRecorderEvent(request({ credential: "cred_1" }))).toBeNull();
    expect(parseRecorderEvent(request({ confirmed: true }))).toBeNull();
    // A sensitive source never carries a value, whatever the page attaches.
    expect(parseRecorderEvent(request({ sensitive: true, value: "practice-password" }))?.value).toBeUndefined();
  });

  it("refuses a request that names no control or no mode", () => {
    expect(parseRecorderEvent(request({ selector: undefined }))).toBeNull();
    expect(parseRecorderEvent(request({ requestMode: undefined }))).toBeNull();
    expect(parseRecorderEvent(request({ requestMode: "authorise" }))).toBeNull();
  });
});
