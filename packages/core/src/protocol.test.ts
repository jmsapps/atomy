import { describe, expect, it } from "vitest";
import { parseCommand, parseStripCommand, STRIP_COMMANDS } from "./protocol.js";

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
