import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  LocalVault,
  MacSecurity,
  newSecretHandle,
  openLocalVault,
  SecretMissing,
  SecretStoreUnavailable,
  type VaultPlatform,
  type VaultStatus,
} from "@atomy/backend";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const CANARY = "canary-synthetic-value";

let root: string;
let folder: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "atomy-vault-"));
  folder = join(root, "vault");
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

function contents(): string {
  return readdirSync(folder).map((name) => name + readFileSync(join(folder, name), "utf8")).join("\n");
}

class MemoryPlatform implements VaultPlatform {
  readonly authenticates = true;
  key: Buffer | null = null;
  current: VaultStatus = { state: "ready", reason: null };
  keepsKeys = true;

  async status(): Promise<VaultStatus> {
    return this.current;
  }
  async unlock(): Promise<VaultStatus> {
    this.current = { state: "ready", reason: null };
    return this.current;
  }
  async authenticate(): Promise<void> {}
  async readKey(): Promise<Buffer | null> {
    return this.key;
  }
  async addKey(key: Buffer): Promise<void> {
    if (this.keepsKeys) this.key ??= key;
  }
  close(): void {}
}

describe("the local vault (ST-24.1, CRED-01)", () => {
  it("keeps values encrypted in files only this user can read", async () => {
    const platform = new MemoryPlatform();
    const vault = new LocalVault(folder, platform);
    const handle = newSecretHandle();
    await vault.write(handle, CANARY);

    expect(await vault.use(handle)).toBe(CANARY);
    expect(contents()).not.toContain(CANARY);
    expect(contents()).not.toContain(platform.key!.toString("base64"));
    expect(statSync(folder).mode & 0o777).toBe(0o700);
    expect(statSync(join(folder, `${handle}.json`)).mode & 0o777).toBe(0o600);
    expect(await new LocalVault(folder, platform).use(handle)).toBe(CANARY);
  });

  it("refuses an entry that was moved to another handle or altered", async () => {
    const vault = new LocalVault(folder, new MemoryPlatform());
    const [first, second] = [newSecretHandle(), newSecretHandle()];
    await vault.write(first, CANARY);
    await vault.write(second, "another-value");
    writeFileSync(join(folder, `${second}.json`), readFileSync(join(folder, `${first}.json`)));

    await expect(vault.use(second)).rejects.toThrow(SecretMissing);
    expect(vault.has(second)).toBe(false);
    await vault.write(second, "entered-again");
    expect(await vault.use(second)).toBe("entered-again");
  });

  it("asks for values again when the key is gone, and never invents one while reading", async () => {
    const platform = new MemoryPlatform();
    const handle = newSecretHandle();
    await new LocalVault(folder, platform).write(handle, CANARY);
    platform.key = null;

    await expect(new LocalVault(folder, platform).use(handle)).rejects.toThrow(SecretMissing);
    expect(platform.key).toBeNull();
  });

  it("writes nothing when the platform is locked or does not keep the key", async () => {
    const platform = new MemoryPlatform();
    platform.current = { state: "locked", reason: "Locked." };
    await expect(new LocalVault(folder, platform).write(newSecretHandle(), CANARY)).rejects.toThrow("Locked.");

    platform.current = { state: "ready", reason: null };
    platform.keepsKeys = false;
    await expect(new LocalVault(folder, platform).write(newSecretHandle(), CANARY)).rejects.toThrow(SecretStoreUnavailable);
    expect(readdirSync(root)).toEqual([]);
  });
});

describe.each(["win32", "linux"] as const)("the vault on %s, where Atomy keeps the key itself (CRED-01)", (platform) => {
  const open = () => openLocalVault({ folder, platform });

  it("saves values and reads them back after a restart, with no value on disk", async () => {
    const handle = newSecretHandle();
    expect(await open().status()).toEqual({ state: "ready", reason: null });
    await open().write(handle, CANARY);

    expect(await open().use(handle)).toBe(CANARY);
    expect(contents()).not.toContain(CANARY);
    expect(contents()).not.toContain(readFileSync(`${folder}.key`, "utf8"));
    expect(readdirSync(root).sort()).toEqual(["vault", "vault.key"]);
  });

  it("keeps one key when two windows save their first value together", async () => {
    const [first, second] = [newSecretHandle(), newSecretHandle()];
    await Promise.all([open().write(first, CANARY), open().write(second, "another-value")]);
    expect(await open().use(first)).toBe(CANARY);
    expect(await open().use(second)).toBe("another-value");
  });

  it("asks for values again when the key file is deleted, then works with the new ones", async () => {
    const handle = newSecretHandle();
    await open().write(handle, CANARY);
    rmSync(`${folder}.key`);
    const vault = open();
    await expect(vault.use(handle)).rejects.toThrow(SecretMissing);
    await vault.write(handle, "entered-again");
    expect(await open().use(handle)).toBe("entered-again");
  });

  it("says which file is wrong when the key cannot be read", async () => {
    mkdirSync(`${folder}.key`);
    expect(await open().status()).toMatchObject({ state: "unavailable", reason: expect.stringContaining(`${folder}.key`) });
    await expect(open().write(newSecretHandle(), CANARY)).rejects.toThrow(SecretStoreUnavailable);
  });

  it("explains a damaged key and never replaces it", async () => {
    await open().write(newSecretHandle(), CANARY);
    writeFileSync(`${folder}.key`, "damaged");
    expect(await open().status()).toMatchObject({ state: "unavailable", reason: expect.stringContaining("is damaged") });
    await expect(open().write(newSecretHandle(), CANARY)).rejects.toThrow("is damaged");
    expect(readFileSync(`${folder}.key`, "utf8")).toBe("damaged");
  });

  it("never confirms who is asking", async () => {
    expect(open().authenticates).toBe(false);
    await expect(open().authenticate("manage")).rejects.toThrow("can’t be shown");
  });
});

describe.skipIf(process.platform !== "darwin")("a real macOS keychain (ST-24.1, U-1)", () => {
  const password = randomBytes(12).toString("hex");
  const security = (...args: string[]): void => void execFileSync("/usr/bin/security", args, { stdio: "ignore" });
  let keychain: string;

  beforeEach(() => {
    keychain = join(root, "disposable.keychain-db");
    security("create-keychain", "-p", password, keychain);
    security("set-keychain-settings", keychain);
  });

  afterEach(() => security("delete-keychain", keychain));

  it("keeps the key across restarts, and stops when the keychain locks", async () => {
    const handle = newSecretHandle();
    await new LocalVault(folder, new MacSecurity(keychain)).write(handle, CANARY);

    const restarted = new LocalVault(folder, new MacSecurity(keychain));
    expect(await restarted.status()).toEqual({ state: "ready", reason: null });
    expect(await restarted.use(handle)).toBe(CANARY);
    expect(readFileSync(keychain).includes(CANARY)).toBe(false);

    security("lock-keychain", keychain);
    const locked = new LocalVault(folder, new MacSecurity(keychain));
    expect((await locked.status()).state).toBe("locked");
    await expect(locked.use(handle)).rejects.toThrow("locked");
    await expect(locked.write(newSecretHandle(), CANARY)).rejects.toThrow("locked");
    expect(readdirSync(folder)).toHaveLength(1);

    security("unlock-keychain", "-p", password, keychain);
    expect(await new LocalVault(folder, new MacSecurity(keychain)).use(handle)).toBe(CANARY);
  });

  it("says how to restore access when the keychain is missing", async () => {
    const vault = new LocalVault(folder, new MacSecurity(join(root, "missing.keychain-db")));
    expect(await vault.status()).toMatchObject({ state: "unavailable", reason: expect.stringContaining("Keychain Access") });
    await expect(vault.write(newSecretHandle(), CANARY)).rejects.toThrow(SecretStoreUnavailable);
  });
});
