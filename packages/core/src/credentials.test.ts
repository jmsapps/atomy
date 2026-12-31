import { describe, expect, it } from "vitest";
import {
  LEGACY_ALIASES,
  credentialIdsIn,
  credentialReferenceId,
  credentialValue,
  describeFill,
  isConnected,
  isCredentialId,
  isLegacyAlias,
  isSensitive,
  missingBindings,
  newCredentialId,
  parseConnectionSource,
  valueRequest,
  type CredentialEntry,
  type SavedValueEntry,
  type CredentialReference,
} from "./credentials.js";

const ADMIN = newCredentialId(() => "0123456789abcdef0123456789abcdef");
const SECRET = newCredentialId(() => "fedcba9876543210fedcba9876543210");

const references: readonly CredentialReference[] = [
  { id: ADMIN, role: "username", site: "https://portal.example.test", field: "Email" },
  { id: SECRET, role: "password", site: "https://portal.example.test", field: "Password" },
];

describe("portable saved-value identities (CRED-01, ST-6.1)", () => {
  it("mints an opaque identity that says nothing about the value", () => {
    expect(ADMIN).toMatch(/^cred_[0-9a-f]{32}$/);
    expect(ADMIN).not.toContain("Email");
    expect(isCredentialId(ADMIN)).toBe(true);
    expect(isCredentialId("admin@example.test")).toBe(false);
    expect(isCredentialId("cred_short")).toBe(false);
  });

  it("keeps the POC's two aliases readable and bindable (§8.2)", () => {
    expect(isLegacyAlias("qa.username")).toBe(true);
    expect(isLegacyAlias("qa.anything")).toBe(false);
    expect(LEGACY_ALIASES["qa.password"]).toBe("password");
    expect(isCredentialId("qa.password")).toBe(true);
  });

  it("reads a reference out of a step value, and nothing else", () => {
    expect(credentialReferenceId(credentialValue(ADMIN))).toBe(ADMIN);
    expect(credentialReferenceId("admin@example.test")).toBeNull();
    expect(credentialReferenceId(undefined)).toBeNull();
    expect(credentialIdsIn(`${credentialValue(ADMIN)} and ${credentialValue(SECRET)}`)).toEqual([
      ADMIN,
      SECRET,
    ]);
  });

  it("knows which roles must be masked", () => {
    expect(isSensitive("password")).toBe(true);
    expect(isSensitive("pin")).toBe(true);
    expect(isSensitive("username")).toBe(false);
  });

  it("describes a fill by its local name, never its value", () => {
    expect(describeFill({ field: "Email" }, "Admin email")).toBe("Fill Email using Admin email");
    expect(describeFill({ field: "Email" }, null)).toContain("not bound here");
  });
});

describe("what a run still needs bound (CRED-01, ST-6.1)", () => {
  const use = (referenceId: string, where: string, destination = "https://portal.example.test") => ({
    referenceId,
    destination,
    where,
  });

  it("asks once for ten uses of the same reference at one destination", () => {
    const missing = missingBindings(
      [use(ADMIN, "Login"), use(ADMIN, "Login"), use(ADMIN, "Checkout")],
      references,
      [],
    );

    expect(missing).toHaveLength(1);
    expect(missing[0]).toMatchObject({ referenceId: ADMIN, role: "username", field: "Email" });
    expect([...(missing[0]?.usedBy ?? [])].sort()).toEqual(["Checkout", "Login"]);
  });

  it("asks separately for the same reference at another destination", () => {
    const missing = missingBindings(
      [use(ADMIN, "Login"), use(ADMIN, "Login", "https://staging.example.test")],
      references,
      [],
    );

    expect(missing).toHaveLength(2);
    expect(missing.map((entry) => entry.site).sort()).toEqual([
      "https://portal.example.test",
      "https://staging.example.test",
    ]);
  });

  it("leaves out what this project has already bound", () => {
    expect(missingBindings([use(ADMIN, "Login"), use(SECRET, "Login")], references, [ADMIN])).toEqual([
      expect.objectContaining({ referenceId: SECRET, role: "password" }),
    ]);
    expect(missingBindings([use(ADMIN, "Login")], references, [ADMIN])).toEqual([]);
  });

  it("still describes a legacy alias it has no declaration for", () => {
    const missing = missingBindings([use("qa.password", "Login")], [], []);
    expect(missing[0]).toMatchObject({ referenceId: "qa.password", role: "password" });
  });

  it("names the blocks that fill the value, once each", () => {
    const [missing] = missingBindings(
      [{ ...use(ADMIN, "ACC-001"), block: "Login" }, { ...use(ADMIN, "ACC-002"), block: "Login" }, use(ADMIN, "ACC-003")],
      references,
      [],
    );
    expect(missing).toMatchObject({ usedBy: ["ACC-001", "ACC-002", "ACC-003"], blocks: ["Login"] });
  });

  it("never falls back to showing the raw reference", () => {
    expect(missingBindings([use(ADMIN, "ACC-001")], [], [])[0]!.field).toBe("Saved value");
  });
});

describe("choosing a saved value for what is missing (T-26)", () => {
  const SITE = "https://portal.example.test";
  const [needed] = missingBindings([{ referenceId: SECRET, destination: SITE, where: "ACC-001" }], references, []);
  const entry = (changes: Partial<CredentialEntry>): CredentialEntry => ({
    referenceId: ADMIN, valueId: "one", localName: "Password", role: "password", site: SITE, field: "Password", stored: true, ...changes,
  });

  const value = (changes: Partial<SavedValueEntry>): SavedValueEntry => ({
    valueId: "one", localName: "Password", role: "password", field: "Password", stored: true, connected: false, usedIn: [], ...changes,
  });

  it("offers stored values of the same kind and marks the ones saved for another site", () => {
    const { choices } = valueRequest(
      "0",
      needed!,
      [entry({ valueId: "here" }), entry({ valueId: "elsewhere", site: "https://other.example.test" })],
      [
        value({ valueId: "here", localName: "Mine" }),
        value({ valueId: "elsewhere", localName: "Theirs" }),
        value({ valueId: "gone", stored: false }),
        value({ valueId: "email", role: "username" }),
      ],
    );
    expect(choices).toEqual([
      { valueId: "here", localName: "Mine", savedFor: null },
      { valueId: "elsewhere", localName: "Theirs", savedFor: "https://other.example.test" },
    ]);
  });

  it("lists a value once when it is connected in several places", () => {
    const { choices } = valueRequest(
      "0",
      needed!,
      [entry({ site: "https://other.example.test" }), entry({ referenceId: "qa.password" })],
      [value({})],
    );
    expect(choices).toEqual([{ valueId: "one", localName: "Password", savedFor: null }]);
  });

  it("names the environments that use a value this one hasn't connected", () => {
    const { choices } = valueRequest("0", needed!, [], [value({ usedIn: ["LOCAL", "SIT"] }), value({ valueId: "two", localName: "Spare" })]);
    expect(choices).toEqual([
      { valueId: "one", localName: "Password", savedFor: "LOCAL, SIT" },
      { valueId: "two", localName: "Spare", savedFor: null },
    ]);
  });

  it("counts only the required reference at the required site as connected", () => {
    expect(isConnected(needed!, [entry({})])).toBe(false);
    expect(isConnected(needed!, [entry({ referenceId: SECRET, site: "https://other.example.test" })])).toBe(false);
    expect(isConnected(needed!, [entry({ referenceId: SECRET, stored: false })])).toBe(false);
    expect(isConnected(needed!, [entry({ referenceId: SECRET })])).toBe(true);
  });

  it("accepts an answer only in one of its two shapes", () => {
    expect(parseConnectionSource({ kind: "existing", valueId: "one", extra: 1 })).toEqual({ kind: "existing", valueId: "one" });
    expect(parseConnectionSource({ kind: "new", localName: "Mine", value: "v" })).toEqual({ kind: "new", localName: "Mine", value: "v" });
    for (const raw of [null, "one", { kind: "existing" }, { kind: "new", localName: "Mine" }, { kind: "other", valueId: "one" }]) {
      expect(parseConnectionSource(raw)).toBeNull();
    }
  });
});
