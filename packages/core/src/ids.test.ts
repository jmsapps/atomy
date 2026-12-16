import { describe, expect, it } from "vitest";
import { isUuid, newSessionToken, newUuid, slugify, uniqueId } from "./ids.js";

describe("ids", () => {
  it("generates distinct valid uuids", () => {
    const a = newUuid();
    const b = newUuid();
    expect(isUuid(a)).toBe(true);
    expect(isUuid(b)).toBe(true);
    expect(a).not.toBe(b);
  });

  it("rejects non-uuid values", () => {
    expect(isUuid("not-a-uuid")).toBe(false);
    expect(isUuid(42)).toBe(false);
  });

  it("generates session tokens with at least 256 bits of entropy", () => {
    const token = newSessionToken();
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(newSessionToken()).not.toBe(token);
  });

  it("slugifies to safe path segments", () => {
    expect(slugify("Sign in & verify")).toBe("sign-in-verify");
    expect(slugify("../../etc/passwd")).toBe("etc-passwd");
    expect(slugify("!!!", "step")).toBe("step");
  });

  it("disambiguates taken ids without mutating the input set", () => {
    const taken = new Set(["email", "email-2"]);
    expect(uniqueId("Email", taken)).toBe("email-3");
    expect(taken.size).toBe(2);
  });
});
