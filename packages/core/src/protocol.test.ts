import { describe, expect, it } from "vitest";
import { parseCommand } from "./protocol.js";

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
