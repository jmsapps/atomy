import { describe, expect, it } from "vitest";
import {
  DEFAULT_BROWSER_SETTINGS,
  DEFAULT_VIEWPORT,
  browserLabel,
  channelExecutables,
  detectInstallations,
  renderingProfile,
  resolveLaunch,
  viewportProblem,
  type BrowserChannel,
  type BrowserInstallation,
  type BrowserSettings,
} from "./browsers.js";

function detect(options: {
  bundled?: boolean;
  installed?: readonly BrowserChannel[];
}): readonly BrowserInstallation[] {
  const installed = options.installed ?? [];
  return detectInstallations({
    platform: "darwin",
    bundledPath: options.bundled === false ? null : "/bundled/chromium",
    bundledBuild: options.bundled === false ? null : "141.0.7390.54",
    locate: (channel) =>
      installed.includes(channel) ? channelExecutables("darwin", channel)[0] ?? null : null,
  });
}

function settings(overrides: Partial<BrowserSettings> = {}): BrowserSettings {
  return { ...DEFAULT_BROWSER_SETTINGS, ...overrides };
}

describe("detecting what this machine offers (BROWSER-01, ST-5.1)", () => {
  it("offers the bundled Chromium and every installed channel it finds", () => {
    const found = detect({ installed: ["chrome"] });

    expect(found.map((entry) => [entry.channel, entry.available])).toEqual([
      ["chromium", true],
      ["chrome", true],
      ["msedge", false],
    ]);
    expect(found[0]?.source).toBe("bundled");
    expect(found[1]?.executablePath).toBe(
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    );
  });

  it("states recording and replay support separately for each installation", () => {
    const [chromium, , msedge] = detect({ installed: [] });

    expect(chromium).toMatchObject({ recording: true, replayHeaded: true, replayHeadless: true });
    expect(msedge).toMatchObject({ recording: false, replayHeaded: false, replayHeadless: false });
  });

  it("looks in different places on each platform", () => {
    expect(channelExecutables("linux", "chrome")).toContain("/usr/bin/google-chrome");
    expect(channelExecutables("win32", "msedge")[0]).toContain("Microsoft\\Edge");
    expect(channelExecutables("darwin", "chromium")).toEqual([]);
  });
});

describe("resolving the selected configuration (BROWSER-01, ST-5.1)", () => {
  it("defaults to headed bundled Chromium at 1280 x 720 for recording", () => {
    const resolution = resolveLaunch(settings(), detect({}), "recording");

    expect(resolution).toEqual({
      ok: true,
      plan: { channel: "chromium", channelArg: null, headless: false, viewport: DEFAULT_VIEWPORT },
    });
  });

  it("uses the same configuration for setup replay as for recording", () => {
    const installations = detect({ installed: ["chrome"] });
    const chosen = settings({ channel: "chrome", replay: "headless" });

    const recording = resolveLaunch(chosen, installations, "recording");
    const setup = resolveLaunch(chosen, installations, "setup");

    expect(setup).toEqual(recording);
    expect(setup).toMatchObject({ ok: true, plan: { channelArg: "chrome", headless: false } });
  });

  it("runs headless only when the replay setting asks for it", () => {
    const installations = detect({});

    expect(resolveLaunch(settings(), installations, "run")).toMatchObject({
      plan: { headless: false },
    });
    expect(resolveLaunch(settings({ replay: "headless" }), installations, "run")).toMatchObject({
      plan: { headless: true },
    });
  });

  it("never substitutes another browser for an unavailable selection", () => {
    const resolution = resolveLaunch(settings({ channel: "msedge" }), detect({ installed: ["chrome"] }), "run");

    expect(resolution.ok).toBe(false);
    if (resolution.ok) throw new Error("unreachable");
    expect(resolution.reason).toContain("Microsoft Edge is not available");
    expect(resolution.remedy).toContain("Chromium (bundled)");
    expect(resolution.remedy).toContain("Google Chrome");
    expect(JSON.stringify(resolution)).not.toContain("channelArg");
  });

  it("says how to recover when nothing at all is available", () => {
    const resolution = resolveLaunch(settings(), detect({ bundled: false }), "recording");

    expect(resolution).toMatchObject({
      ok: false,
      reason: "Chromium (bundled) is not available on this machine.",
    });
    if (resolution.ok) throw new Error("unreachable");
    expect(resolution.remedy).toContain("Install a supported browser");
  });

  it("refuses a viewport the browser cannot be given", () => {
    expect(viewportProblem({ width: 1280, height: 720 })).toBeNull();
    expect(viewportProblem({ width: 1280.5, height: 720 })).toContain("whole number");
    expect(viewportProblem({ width: 10, height: 720 })).toContain("between 320 and 7680");

    const resolution = resolveLaunch(settings({ viewport: { width: 0, height: 0 } }), detect({}), "run");
    expect(resolution).toMatchObject({ ok: false });
  });

  it("names the browser the way the analyst chose it", () => {
    expect(browserLabel("chromium")).toBe("Chromium (bundled)");
    expect(browserLabel("msedge")).toBe("Microsoft Edge");
  });
});

describe("recording what a run actually used (BROWSER-01, ST-5.1)", () => {
  it("carries the build, platform, viewport and visibility", () => {
    const resolution = resolveLaunch(settings({ replay: "headless" }), detect({}), "run");
    if (!resolution.ok) throw new Error("expected a plan");

    expect(renderingProfile(resolution.plan, { platform: "darwin", build: "141.0.7390.54" })).toBe(
      "chromium/141.0.7390.54 · darwin · 1280x720 · headless",
    );
  });

  it("says so plainly when the build cannot be read", () => {
    const resolution = resolveLaunch(settings(), detect({}), "recording");
    if (!resolution.ok) throw new Error("expected a plan");

    expect(renderingProfile(resolution.plan, { platform: "linux", build: null })).toContain(
      "chromium/unknown",
    );
  });
});
