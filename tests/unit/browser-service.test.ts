import { browserEnvironment } from "@atomy/backend";
import { describe, expect, it } from "vitest";

describe("the environment a browser starts with (BROWSER-01, ST-22.5)", () => {
  it("drops the library override that crashes bundled Chromium and keeps the rest", () => {
    expect(browserEnvironment({ PATH: "/usr/bin", DYLD_LIBRARY_PATH: "/opt/homebrew/lib", HOME: undefined })).toEqual({ PATH: "/usr/bin" });
  });
});
