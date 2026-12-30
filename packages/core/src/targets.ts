import { destinationOf, type EnvironmentSnapshot } from "./environments.js";

export interface TargetProfile {
  /** Where a recording starts. Absolute http(s). */
  readonly startUrl: string;
  /** Resolves relative case paths (GUI-02). */
  readonly baseUrl: string;
  /** Origins capture is permitted on (GUI-02, REC-05). */
  readonly approvedOrigins: readonly string[];
  readonly environmentLabel: string;
}

export type UrlProblem =
  | "empty"
  | "not-absolute"
  | "unsupported-scheme"
  | "malformed"
  | "credentials-in-url";

export interface UrlRejected {
  readonly ok: false;
  readonly problem: UrlProblem;
  readonly message: string;
}

export interface UrlAccepted {
  readonly ok: true;
  readonly url: string;
  readonly origin: string;
}

export type UrlResult = UrlAccepted | UrlRejected;

const MESSAGES: Record<UrlProblem, string> = {
  empty: "Enter a target URL.",
  "not-absolute": "Enter an absolute URL, including http:// or https://.",
  "unsupported-scheme": "Only http:// and https:// destinations are supported.",
  malformed: "That URL could not be understood.",
  "credentials-in-url": "Remove the username and password from the URL.",
};

function reject(problem: UrlProblem): UrlRejected {
  return { ok: false, problem, message: MESSAGES[problem] };
}

/** GUI-02: accept absolute http(s) destinations; REC-05: never carry credentials in a URL. */
export function parseTargetUrl(input: string): UrlResult {
  const trimmed = input.trim();
  if (trimmed === "") return reject("empty");
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) return reject("not-absolute");

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return reject("malformed");
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return reject("unsupported-scheme");
  }
  if (parsed.username !== "" || parsed.password !== "") return reject("credentials-in-url");
  if (parsed.hostname === "") return reject("malformed");

  return { ok: true, url: parsed.toString(), origin: parsed.origin };
}

export function profileForEnvironment(environment: EnvironmentSnapshot): TargetProfile {
  const { baseUrl, approvedOrigins, environmentLabel } = destinationOf(environment);
  return { startUrl: `${baseUrl}/`, baseUrl, approvedOrigins, environmentLabel };
}

/** GUI-02: capture pauses outside the approved origins. */
export function originApproved(profile: TargetProfile, url: string): boolean {
  try {
    return profile.approvedOrigins.includes(new URL(url).origin);
  } catch {
    return false;
  }
}
