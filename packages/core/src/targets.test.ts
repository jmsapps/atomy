import { describe, expect, it } from "vitest";
import { originApproved, parseTargetUrl, profileForTarget } from "./targets.js";

describe("target URLs", () => {
  it.each([
    ["http://127.0.0.1:8751/login", "http://127.0.0.1:8751"],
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
    ["127.0.0.1:8751", "not-absolute"],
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

  it("builds a profile whose approved origin is the target origin", () => {
    const profile = profileForTarget("http://127.0.0.1:8751/login", "Practice");
    expect(profile.baseUrl).toBe("http://127.0.0.1:8751");
    expect(profile.approvedOrigins).toEqual(["http://127.0.0.1:8751"]);
    expect(profile.environmentLabel).toBe("Practice");
  });

  it("approves only the profile's own origin", () => {
    const profile = profileForTarget("http://127.0.0.1:8751/login");
    expect(originApproved(profile, "http://127.0.0.1:8751/customers")).toBe(true);
    expect(originApproved(profile, "http://127.0.0.1:5174/customers")).toBe(false);
    expect(originApproved(profile, "https://127.0.0.1:8751/")).toBe(false);
    expect(originApproved(profile, "not a url")).toBe(false);
  });
});
