export type BrowserChannel = "chromium" | "chrome" | "msedge";

export type BrowserUse = "recording" | "setup" | "run";

export interface Viewport {
  readonly width: number;
  readonly height: number;
}

export interface BrowserInstallation {
  readonly channel: BrowserChannel;
  readonly label: string;
  readonly source: "bundled" | "installed";
  readonly available: boolean;
  readonly executablePath: string | null;
  readonly build: string | null;
  readonly recording: boolean;
  readonly replayHeaded: boolean;
  readonly replayHeadless: boolean;
}

export interface BrowserSettings {
  readonly channel: BrowserChannel;
  readonly viewport: Viewport;
  readonly replay: "headed" | "headless";
  readonly authoring: "headed" | "headless";
}

export interface LaunchPlan {
  readonly channel: BrowserChannel;
  readonly channelArg: string | null;
  readonly headless: boolean;
  readonly viewport: Viewport;
}

export interface LaunchResolved {
  readonly ok: true;
  readonly plan: LaunchPlan;
}

export interface LaunchUnavailable {
  readonly ok: false;
  readonly reason: string;
  readonly remedy: string;
}

export type LaunchResolution = LaunchResolved | LaunchUnavailable;

export const DEFAULT_VIEWPORT: Viewport = { width: 1280, height: 720 };

export const DEFAULT_BROWSER_SETTINGS: BrowserSettings = {
  channel: "chromium",
  viewport: DEFAULT_VIEWPORT,
  replay: "headed",
  authoring: "headed",
};

export const BROWSER_CHANNELS: readonly BrowserChannel[] = ["chromium", "chrome", "msedge"];

const LABELS: Record<BrowserChannel, string> = {
  chromium: "Chromium (bundled)",
  chrome: "Google Chrome",
  msedge: "Microsoft Edge",
};

export function browserLabel(channel: BrowserChannel): string {
  return LABELS[channel];
}

export type Platform = "darwin" | "linux" | "win32";

const EXECUTABLES: Record<Platform, Partial<Record<BrowserChannel, readonly string[]>>> = {
  darwin: {
    chrome: [
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      "/Applications/Google Chrome Beta.app/Contents/MacOS/Google Chrome Beta",
    ],
    msedge: ["/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"],
  },
  linux: {
    chrome: ["/opt/google/chrome/chrome", "/usr/bin/google-chrome", "/usr/bin/google-chrome-stable"],
    msedge: ["/opt/microsoft/msedge/msedge", "/usr/bin/microsoft-edge"],
  },
  win32: {
    chrome: [
      "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
      "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    ],
    msedge: [
      "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
      "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
    ],
  },
};

export function channelExecutables(platform: Platform, channel: BrowserChannel): readonly string[] {
  return EXECUTABLES[platform][channel] ?? [];
}

export interface DetectionInput {
  readonly platform: Platform;
  readonly bundledPath: string | null;
  readonly bundledBuild: string | null;
  readonly locate: (channel: BrowserChannel) => string | null;
}

export function detectInstallations(input: DetectionInput): readonly BrowserInstallation[] {
  const bundled: BrowserInstallation = {
    channel: "chromium",
    label: LABELS.chromium,
    source: "bundled",
    available: input.bundledPath !== null,
    executablePath: input.bundledPath,
    build: input.bundledBuild,
    recording: input.bundledPath !== null,
    replayHeaded: input.bundledPath !== null,
    replayHeadless: input.bundledPath !== null,
  };

  const installed = BROWSER_CHANNELS.filter((channel) => channel !== "chromium").map(
    (channel): BrowserInstallation => {
      const path = input.locate(channel);
      return {
        channel,
        label: LABELS[channel],
        source: "installed",
        available: path !== null,
        executablePath: path,
        build: null,
        recording: path !== null,
        replayHeaded: path !== null,
        replayHeadless: path !== null,
      };
    },
  );

  return [bundled, ...installed];
}

export const MIN_VIEWPORT: Viewport = { width: 320, height: 240 };
export const MAX_VIEWPORT: Viewport = { width: 7680, height: 4320 };

export function viewportProblem(viewport: Viewport): string | null {
  for (const [name, value, min, max] of [
    ["width", viewport.width, MIN_VIEWPORT.width, MAX_VIEWPORT.width],
    ["height", viewport.height, MIN_VIEWPORT.height, MAX_VIEWPORT.height],
  ] as const) {
    if (!Number.isInteger(value)) return `The viewport ${name} must be a whole number of pixels.`;
    if (value < min || value > max) return `The viewport ${name} must be between ${min} and ${max}.`;
  }
  return null;
}

function headlessFor(settings: BrowserSettings, use: BrowserUse): boolean {
  return use === "run" ? settings.replay === "headless" : settings.authoring === "headless";
}

function supports(installation: BrowserInstallation, use: BrowserUse, headless: boolean): boolean {
  if (use !== "run") return headless ? installation.replayHeadless : installation.recording;
  return headless ? installation.replayHeadless : installation.replayHeaded;
}

function alternatives(installations: readonly BrowserInstallation[]): string {
  const offered = installations.filter((entry) => entry.available).map((entry) => entry.label);
  if (offered.length === 0) {
    return "Install a supported browser, or reinstall Atomy to restore the bundled Chromium.";
  }
  return `Choose one of these in Settings: ${offered.join(", ")}.`;
}

export function resolveLaunch(
  settings: BrowserSettings,
  installations: readonly BrowserInstallation[],
  use: BrowserUse,
): LaunchResolution {
  const problem = viewportProblem(settings.viewport);
  if (problem !== null) {
    return { ok: false, reason: problem, remedy: "Enter a viewport Atomy can open." };
  }

  const installation = installations.find((entry) => entry.channel === settings.channel);
  if (installation === undefined || !installation.available) {
    return {
      ok: false,
      reason: `${browserLabel(settings.channel)} is not available on this machine.`,
      remedy: alternatives(installations),
    };
  }

  const headless = headlessFor(settings, use);
  if (!supports(installation, use, headless)) {
    const wanted = headless ? "headless" : "headed";
    return {
      ok: false,
      reason: `${installation.label} is not verified for ${wanted} ${use === "run" ? "replay" : "recording"} on this platform.`,
      remedy: alternatives(installations.filter((entry) => supports(entry, use, headless))),
    };
  }

  return {
    ok: true,
    plan: {
      channel: installation.channel,
      channelArg: installation.source === "bundled" ? null : installation.channel,
      headless,
      viewport: settings.viewport,
    },
  };
}

export function renderingProfile(
  plan: LaunchPlan,
  details: { readonly platform: string; readonly build: string | null },
): string {
  return [
    `${plan.channel}/${details.build ?? "unknown"}`,
    details.platform,
    `${plan.viewport.width}x${plan.viewport.height}`,
    plan.headless ? "headless" : "headed",
  ].join(" · ");
}
