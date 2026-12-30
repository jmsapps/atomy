import type { Step } from "./case-draft.js";
import { parseTargetUrl } from "./targets.js";

const SECRET_PARAMETER =
  /^(?:.*[_-])?(?:token|secret|password|passwd|pwd|passcode|otp|jwt|apikey|api[_-]key|credential|credentials|auth|authorization|sid|sessionid|session[_-]id|sig|signature)$/i;
const CAMEL_SECRET = /(?:Token|Secret|Password|ApiKey|SessionId|Signature)$/;
const UNSAFE_CHARACTERS = /[\u0000-\u001f\u007f\\]/;

export type AddressResult =
  | { readonly ok: true; readonly url: string; readonly origin: string }
  | { readonly ok: false; readonly message: string };

function isSecretParameter(name: string): boolean {
  return SECRET_PARAMETER.test(name) || CAMEL_SECRET.test(name);
}

function fragmentParameters(hash: string): URLSearchParams | null {
  const query = hash.replace(/^#/, "").replace(/^[^?=&]*\?/, "");
  return query.includes("=") ? new URLSearchParams(query) : null;
}

function carriesSecret({ searchParams, hash }: URL): boolean {
  return [searchParams, fragmentParameters(hash)].some(
    (parameters) => parameters !== null && [...parameters.keys()].some(isSecretParameter),
  );
}

function withoutSecrets(address: URL): URL {
  const safe = new URL(address);
  for (const name of new Set(safe.searchParams.keys())) {
    if (isSecretParameter(name)) safe.searchParams.delete(name);
  }
  if (carriesSecret(new URL(safe.hash, safe.origin))) safe.hash = "";
  return safe;
}

export function portableAddress(address: string, baseUrl: string): string {
  if (!URL.canParse(address) || !URL.canParse(baseUrl)) return address;
  const parsed = new URL(address);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return address;
  parsed.username = "";
  parsed.password = "";
  const safe = withoutSecrets(parsed);
  if (safe.origin !== new URL(baseUrl).origin) return safe.toString();
  const path = safe.pathname.startsWith("//") ? `/.${safe.pathname}` : safe.pathname;
  return `${path}${safe.search}${safe.hash}`;
}

export function resolveAddress(address: string, baseUrl: string): AddressResult {
  const value = address.trim();
  if (value === "") return { ok: false, message: "Enter a page path, such as /login." };
  if (UNSAFE_CHARACTERS.test(value)) {
    return { ok: false, message: "Remove backslashes and hidden characters from the address." };
  }
  if (value.startsWith("//")) return { ok: false, message: "Start the path with a single slash, such as /login." };

  if (!value.startsWith("/")) {
    if (!/^[a-z][a-z0-9+.-]*:/i.test(value)) {
      return { ok: false, message: "Enter a path that starts with /, such as /login, or a full address." };
    }
    const fixed = parseTargetUrl(value);
    if (!fixed.ok) return fixed;
    return checked(new URL(fixed.url));
  }

  const base = parseTargetUrl(baseUrl);
  if (!base.ok) return { ok: false, message: "The environment has no usable base URL." };
  if (!URL.canParse(value, base.origin)) return { ok: false, message: "That path could not be understood." };
  const resolved = new URL(value, base.origin);
  if (resolved.origin !== base.origin) return { ok: false, message: "That path leaves the environment's site." };
  return checked(resolved);
}

function checked(address: URL): AddressResult {
  return carriesSecret(address)
    ? { ok: false, message: "Remove the token, password or key from the address." }
    : { ok: true, url: address.toString(), origin: address.origin };
}

const TEMPLATE = /\{(?:input|data|dataset):[^}]*\}/g;

export function authoredAddressProblem(address: string): string | null {
  const value = address.trim();
  if (value.search(TEMPLATE) === 0) return null;
  const resolved = resolveAddress(value.replace(TEMPLATE, "value"), "http://environment.invalid");
  return resolved.ok ? null : resolved.message;
}

function namesHost(pattern: string): boolean {
  const plain = pattern.replace(/\\/g, "");
  return (
    plain.includes("://") ||
    /\blocalhost\b|\b\d{1,3}(?:\.\d{1,3}){3}\b/i.test(plain) ||
    /^\^?\(?[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}(?::\d+)?(?:[/$)]|$)/i.test(plain)
  );
}

function isAddressCheck(step: Pick<Step, "kind" | "property">): boolean {
  return step.kind === "assert" && step.property === "url";
}

export function holdsAddress(step: Pick<Step, "kind" | "action" | "property" | "operator">): boolean {
  return (step.kind === "action" && step.action === "goto") || (isAddressCheck(step) && step.operator === "equals");
}

export function portableStep<Shape extends Omit<Step, "id" | "enabled">>(step: Shape, baseUrl: string): Shape {
  if (!holdsAddress(step)) return step;
  const field = step.kind === "action" ? "value" : "expected";
  const address = step[field];
  return address === undefined ? step : { ...step, [field]: portableAddress(address, baseUrl) };
}

export function addressNotice(
  step: Pick<Step, "kind" | "action" | "property" | "operator" | "value" | "expected">,
): string | null {
  const address = ((step.kind === "action" ? step.value : step.expected) ?? "").trim();
  if (holdsAddress(step)) {
    return /^https?:/i.test(address)
      ? "This full address stays the same in every environment. Use a path such as /login to follow the selected environment."
      : null;
  }
  return isAddressCheck(step) && namesHost(address)
    ? "This check names a site, so it may only pass in one environment."
    : null;
}
