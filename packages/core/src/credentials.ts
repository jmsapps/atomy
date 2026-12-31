import { resolveAddress } from "./addresses.js";

export const CREDENTIAL_ROLES = ["username", "password", "pin", "other"] as const;
export type CredentialRole = (typeof CREDENTIAL_ROLES)[number];

export const SENSITIVE_ROLES: readonly CredentialRole[] = ["password", "pin"];

/**
 * CRED-01: the portable half of a saved value. It carries an opaque stable
 * identity and enough safe context to recognise what it is for. It never carries
 * the value, the vault handle, the local name or an approval.
 */
export interface CredentialReference {
  readonly id: string;
  readonly role: CredentialRole;
  readonly site: string;
  readonly field: string;
}

export type VaultState = "ready" | "locked" | "unavailable" | "unsupported";

export interface CredentialEntry extends Omit<CredentialReference, "id"> {
  readonly referenceId: string;
  readonly valueId: string;
  readonly localName: string;
  readonly stored: boolean;
}

export interface SavedValueEntry {
  readonly valueId: string;
  readonly localName: string;
  readonly role: CredentialRole;
  readonly field: string;
  readonly stored: boolean;
  readonly connected: boolean;
  readonly usedIn: readonly string[];
}

/** The environment-local half: which vault entry an identity resolves to, and its name. */
export interface CredentialBinding {
  readonly referenceId: string;
  readonly localName: string;
  readonly handle: string;
  readonly role: CredentialRole;
  readonly site: string;
  readonly field: string;
}

const REFERENCE = /^\{credential:\s*([^}]+)\}$/;
const ANY_REFERENCE = /\{credential:\s*([^}]+)\}/g;
const OPAQUE_ID = /^cred_[0-9a-f]{32}$/;

/** §8.2: the POC's two session aliases stay readable, and bind like anything else. */
export const LEGACY_ALIASES: Readonly<Record<string, CredentialRole>> = {
  "qa.username": "username",
  "qa.password": "password",
};

export function isLegacyAlias(id: string): boolean {
  return Object.prototype.hasOwnProperty.call(LEGACY_ALIASES, id);
}

export function isCredentialId(id: string): boolean {
  return OPAQUE_ID.test(id) || isLegacyAlias(id);
}

export function canonicalCredentialId(id: string): string {
  return id.replace(/^cred[.-]([0-9a-f]{32})$/, "cred_$1");
}

export function lockedCredentialId(inputName: string): string | null {
  const id = canonicalCredentialId(inputName);
  return OPAQUE_ID.test(id) ? id : null;
}

export function roleForField(label: string): CredentialRole {
  if (/password|passphrase/i.test(label)) return "password";
  if (/pin|otp|code/i.test(label)) return "pin";
  return /user|email|login/i.test(label) ? "username" : "other";
}

export function credentialReferenceId(value: string | undefined): string | null {
  if (value === undefined) return null;
  const match = REFERENCE.exec(value);
  const id = match?.[1]?.trim();
  return id === undefined || id === "" ? null : id;
}

export function credentialIdsIn(value: string | undefined): readonly string[] {
  if (value === undefined) return [];
  const found: string[] = [];
  for (const match of value.matchAll(ANY_REFERENCE)) {
    const id = match[1]?.trim();
    if (id !== undefined && id !== "") found.push(id);
  }
  return found;
}

export function credentialValue(id: string): string {
  return `{credential: ${id}}`;
}

/**
 * CRED-01: a new identity is opaque and says nothing about the value, the person
 * or the project it was created in.
 */
export function newCredentialId(randomHex: () => string): string {
  return `cred_${randomHex()}`;
}

export function siteOf(address: string): string {
  try {
    const { origin } = new URL(address);
    return origin === "null" ? address : origin;
  } catch {
    return address;
  }
}

export function sameSite(left: string, right: string): boolean {
  return siteOf(left) === siteOf(right);
}

export function isSensitive(role: CredentialRole): boolean {
  return SENSITIVE_ROLES.includes(role);
}

/** CRED-01: what the owner reads on the timeline — the local name, never the value. */
export function describeFill(
  reference: Pick<CredentialReference, "field">,
  localName: string | null,
): string {
  return localName === null
    ? `Fill ${reference.field} using a saved value that is not bound here`
    : `Fill ${reference.field} using ${localName}`;
}

export function referencesIn(
  steps: readonly {
    readonly action?: string;
    readonly value?: string;
    readonly target?: { readonly label?: string; readonly name?: string };
  }[],
  baseUrl: string,
  startingOn: string = baseUrl,
): readonly CredentialReference[] {
  const found = new Map<string, CredentialReference>();
  let site = siteOf(startingOn);
  for (const { action, value, target } of steps) {
    if (action === "goto") {
      const opened = resolveAddress(value ?? "", baseUrl);
      if (opened.ok) site = opened.origin;
      continue;
    }
    const id = credentialReferenceId(value);
    if (id === null || found.has(id)) continue;
    const field = target?.label ?? target?.name ?? "Saved value";
    const role = LEGACY_ALIASES[id] ?? roleForField(field);
    found.set(id, { id, role: role === "other" ? "password" : role, site, field });
  }
  return [...found.values()];
}

export interface MissingBinding {
  readonly referenceId: string;
  readonly role: CredentialRole;
  readonly site: string;
  readonly field: string;
  /** CRED-01: where it is used, so ten uses of one reference ask once. */
  readonly usedBy: readonly string[];
  readonly blocks: readonly string[];
}

export interface NeededUse {
  readonly referenceId: string;
  readonly destination: string;
  readonly where: string;
  readonly block?: string;
}

export interface ValueNeed extends MissingBinding {
  readonly caseUuids: readonly string[];
}

export type ConnectionSource =
  | { readonly kind: "existing"; readonly valueId: string }
  | { readonly kind: "new"; readonly localName: string; readonly value: string };

export interface ValueConnection {
  readonly referenceId: string;
  readonly site: string;
  readonly source: ConnectionSource;
}

export function parseConnectionSource(raw: unknown): ConnectionSource | null {
  if (typeof raw !== "object" || raw === null) return null;
  const { kind, valueId, localName, value } = raw as Record<string, unknown>;
  if (kind === "existing" && typeof valueId === "string") return { kind, valueId };
  if (kind === "new" && typeof localName === "string" && typeof value === "string") return { kind, localName, value };
  return null;
}

export interface ValueChoice {
  readonly valueId: string;
  readonly localName: string;
  readonly savedFor: string | null;
}

export interface ValueRequest {
  readonly key: string;
  readonly field: string;
  readonly role: CredentialRole;
  readonly site: string;
  readonly usedBy: readonly string[];
  readonly blocks: readonly string[];
  readonly choices: readonly ValueChoice[];
}

export function isConnected(
  { referenceId, site }: Pick<MissingBinding, "referenceId" | "site">,
  entries: readonly CredentialEntry[],
): boolean {
  return entries.some((entry) => entry.stored && entry.referenceId === referenceId && sameSite(entry.site, site));
}

export function valueRequest(
  key: string,
  needed: MissingBinding,
  entries: readonly CredentialEntry[],
  values: readonly SavedValueEntry[],
): ValueRequest {
  const choices = values
    .filter((value) => value.stored && value.role === needed.role)
    .map(({ valueId, localName, usedIn }) => {
      const uses = entries.filter((entry) => entry.valueId === valueId);
      const here = uses.some((entry) => sameSite(entry.site, needed.site));
      const elsewhere = uses[0]?.site ?? usedIn.join(", ");
      return { valueId, localName, savedFor: here || elsewhere === "" ? null : elsewhere };
    });
  const { field, role, site, usedBy, blocks } = needed;
  return { key, field, role, site, usedBy, blocks, choices };
}

/**
 * CRED-01: everything that has to be bound before a run, gathered once and
 * deduplicated by reference and destination. Ten uses of Login need one binding.
 */
const LEGACY_FIELDS: Readonly<Record<string, string>> = {
  "qa.username": "Username",
  "qa.password": "Password",
};

export function missingBindings(
  uses: readonly NeededUse[],
  references: readonly CredentialReference[],
  bound: readonly string[],
): readonly MissingBinding[] {
  const byKey = new Map<string, { entry: MissingBinding; places: Set<string>; blocks: Set<string> }>();

  for (const use of uses) {
    if (bound.includes(use.referenceId)) continue;
    const reference = references.find((candidate) => candidate.id === use.referenceId);
    const key = `${use.referenceId}@${use.destination}`;
    const existing = byKey.get(key);
    if (existing !== undefined) {
      existing.places.add(use.where);
      if (use.block !== undefined) existing.blocks.add(use.block);
      continue;
    }
    byKey.set(key, {
      entry: {
        referenceId: use.referenceId,
        role: reference?.role ?? LEGACY_ALIASES[use.referenceId] ?? "other",
        site: use.destination,
        field: reference?.field ?? LEGACY_FIELDS[use.referenceId] ?? "Saved value",
        usedBy: [],
        blocks: [],
      },
      places: new Set([use.where]),
      blocks: new Set(use.block === undefined ? [] : [use.block]),
    });
  }

  return [...byKey.values()].map(({ entry, places, blocks }) => ({
    ...entry,
    usedBy: [...places],
    blocks: [...blocks],
  }));
}

export class CredentialRefused extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = "CredentialRefused";
  }
}
