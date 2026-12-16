import { describe, expect, it } from "vitest";
import { AtomyError, HarnessError, isProductFailure } from "./failures.js";

describe("failures", () => {
  it("classifies a harness error apart from a product failure", () => {
    const harness = new HarnessError("chromium did not start", "launch");
    expect(harness.category).toBe("harness");
    expect(isProductFailure(harness.toDetail())).toBe(false);
  });

  it("classifies assertion and capture failures as product failures", () => {
    expect(isProductFailure(new AtomyError("assertion", "heading missing").toDetail())).toBe(true);
    expect(isProductFailure(new AtomyError("capture", "mask unresolved").toDetail()).valueOf()).toBe(true);
  });

  it("omits an absent source rather than emitting undefined", () => {
    expect(new AtomyError("environment", "port busy").toDetail()).toEqual({
      category: "environment",
      message: "port busy",
    });
  });
});
