// Web Crypto, so this module works unchanged in the editor bundle and on the server.
const webCrypto: Crypto = globalThis.crypto;

export type Uuid = string & { readonly __brand: "Uuid" };

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export function newUuid(): Uuid {
  return webCrypto.randomUUID() as Uuid;
}

export function isUuid(value: unknown): value is Uuid {
  return typeof value === "string" && UUID_PATTERN.test(value);
}

export function newSessionToken(): string {
  const bytes = webCrypto.getRandomValues(new Uint8Array(32));
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

const SLUG_UNSAFE = /[^a-z0-9]+/g;

export function slugify(value: string, fallback = "item"): string {
  const slug = value.toLowerCase().normalize("NFKD").replace(SLUG_UNSAFE, "-").replace(/^-+|-+$/g, "");
  return slug === "" ? fallback : slug;
}

export function uniqueId(base: string, taken: ReadonlySet<string>, fallback = "item"): string {
  const slug = slugify(base, fallback);
  if (!taken.has(slug)) return slug;
  for (let suffix = 2; ; suffix += 1) {
    const candidate = `${slug}-${suffix}`;
    if (!taken.has(candidate)) return candidate;
  }
}
