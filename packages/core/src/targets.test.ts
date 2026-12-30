import { describe, expect, it } from "vitest";
import { originApproved, parseTargetUrl, profileForEnvironment } from "./targets.js";

describe("target URLs", () => {
  it.each([
    ["http://127.0.0.1:5174/login", "http://127.0.0.1:5174"],
    ["https://staging.example.test/app", "https://staging.example.test"],
    ["  http://127.0.0.1:5174/  ", "http://127.0.0.1:5174"],
  ])("accepts %s", (input, origin) => {
    const result = parseTargetUrl(input);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.origin).toBe(origin);
  });

  it.each([
    ["", "empty"],
    ["   ", "empty"],
    ["127.0.0.1:5174", "not-absolute"],
    ["/customers", "not-absolute"],
    ["file:///etc/passwd", "unsupported-scheme"],
    ["javascript:alert(1)", "unsupported-scheme"],
    ["http://", "malformed"],
    ["https://qa:secret@example.test/", "credentials-in-url"],
  ])("rejects %s as %s", (input, problem) => {
    const result = parseTargetUrl(input);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.problem).toBe(problem);
      expect(result.message).not.toBe("");
    }
  });

  const LOCAL = { id: "env-1", name: "LOCAL", baseUrl: "http://127.0.0.1:5174", sites: ["https://login.example.test"] };

  it("builds a profile from the environment alone", () => {
    const profile = profileForEnvironment(LOCAL);
    expect(profile.baseUrl).toBe("http://127.0.0.1:5174");
    expect(profile.approvedOrigins).toEqual(["http://127.0.0.1:5174", "https://login.example.test"]);
    expect(profile.environmentLabel).toBe("LOCAL");
  });

  it("approves only the environment's own sites", () => {
    const profile = profileForEnvironment(LOCAL);
    expect(originApproved(profile, "http://127.0.0.1:5174/customers")).toBe(true);
    expect(originApproved(profile, "https://login.example.test/authorize")).toBe(true);
    expect(originApproved(profile, "http://127.0.0.1:5175/customers")).toBe(false);
    expect(originApproved(profile, "https://127.0.0.1:5174/")).toBe(false);
    expect(originApproved(profile, "not a url")).toBe(false);
  });
});
