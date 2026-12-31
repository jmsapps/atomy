import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { KeyFile } from "./key-file.js";
import { MacSecurity } from "./mac-security.js";
import {
  SecretMissing,
  SecretStoreUnavailable,
  type ProtectedStore,
  type VaultStatus,
} from "./secret-store.js";

const CIPHER = "aes-256-gcm";
export const KEY_BYTES = 32;
const NONCE_BYTES = 12;
const STATUS_LIFETIME_MS = 1000;
const HANDLE = /^vault_[0-9a-f]{32}$/;

interface SealedValue {
  readonly version: 1;
  readonly nonce: string;
  readonly tag: string;
  readonly data: string;
}

export interface VaultPlatform {
  readonly authenticates: boolean;
  status(): Promise<VaultStatus>;
  unlock(): Promise<VaultStatus>;
  authenticate(purpose: string): Promise<void>;
  readKey(): Promise<Buffer | null>;
  addKey(key: Buffer): Promise<void>;
  close(): void;
}

function seal(key: Buffer, handle: string, value: string): SealedValue {
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv(CIPHER, key, nonce).setAAD(Buffer.from(handle));
  const data = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return {
    version: 1,
    nonce: nonce.toString("base64"),
    tag: cipher.getAuthTag().toString("base64"),
    data: data.toString("base64"),
  };
}

function unseal(key: Buffer, handle: string, sealed: SealedValue): string {
  const decipher = createDecipheriv(CIPHER, key, Buffer.from(sealed.nonce, "base64"), { authTagLength: 16 })
    .setAAD(Buffer.from(handle))
    .setAuthTag(Buffer.from(sealed.tag, "base64"));
  return Buffer.concat([decipher.update(Buffer.from(sealed.data, "base64")), decipher.final()]).toString("utf8");
}
export class LocalVault implements ProtectedStore {
  readonly name = "atomy";
  readonly #folder: string;
  readonly #platform: VaultPlatform;
  readonly #unreadable = new Set<string>();
  #key: Buffer | null = null;
  #checked: { readonly at: number; readonly status: Promise<VaultStatus> } | null = null;

  constructor(folder: string, platform: VaultPlatform) {
    this.#folder = folder;
    this.#platform = platform;
  }

  get authenticates(): boolean {
    return this.#platform.authenticates;
  }

  async status(): Promise<VaultStatus> {
    if (this.#checked === null || Date.now() - this.#checked.at > STATUS_LIFETIME_MS) {
      this.#checked = { at: Date.now(), status: this.#platform.status() };
    }
    return this.#remember(await this.#checked.status);
  }

  async unlock(): Promise<VaultStatus> {
    this.#checked = null;
    return this.#remember(await this.#platform.unlock());
  }

  async authenticate(purpose: string): Promise<void> {
    await this.#requireReady();
    await this.#platform.authenticate(purpose);
  }

  has(handle: string): boolean {
    return !this.#unreadable.has(handle) && existsSync(this.#fileFor(handle));
  }

  async use(handle: string): Promise<string> {
    await this.#requireReady();
    if (!this.has(handle)) throw new SecretMissing();
    this.#key ??= await this.#platform.readKey();
    try {
      if (this.#key === null) throw new SecretMissing();
      return unseal(this.#key, handle, JSON.parse(await readFile(this.#fileFor(handle), "utf8")) as SealedValue);
    } catch {
      this.#unreadable.add(handle);
      throw new SecretMissing();
    }
  }

  async write(handle: string, value: string): Promise<void> {
    await this.#requireReady();
    const sealed = seal(await this.#keyForWriting(), handle, value);
    const file = this.#fileFor(handle);
    const incoming = `${file}.${randomBytes(4).toString("hex")}.tmp`;
    try {
      await mkdir(this.#folder, { recursive: true, mode: 0o700 });
      await writeFile(incoming, JSON.stringify(sealed), { mode: 0o600 });
      await rename(incoming, file);
    } catch {
      await rm(incoming, { force: true }).catch(() => undefined);
      throw new SecretStoreUnavailable(`Atomy couldn’t write to ${this.#folder}. Check that you can write there, then try again.`);
    }
    this.#unreadable.delete(handle);
  }

  async erase(handle: string): Promise<void> {
    await rm(this.#fileFor(handle), { force: true });
    this.#unreadable.delete(handle);
  }

  close(): void {
    this.#key = null;
    this.#platform.close();
  }

  #remember(status: VaultStatus): VaultStatus {
    if (status.state !== "ready") this.#key = null;
    return status;
  }

  async #requireReady(): Promise<void> {
    const { state, reason } = await this.status();
    if (state !== "ready") throw new SecretStoreUnavailable(reason ?? "Your saved values can’t be reached.");
  }

  async #keyForWriting(): Promise<Buffer> {
    this.#key ??= await this.#platform.readKey();
    if (this.#key === null) {
      await this.#platform.addKey(randomBytes(KEY_BYTES));
      this.#key = await this.#platform.readKey();
    }
    if (this.#key?.length !== KEY_BYTES) {
      this.#key = null;
      throw new SecretStoreUnavailable("Atomy couldn’t keep the key that protects your saved values, so nothing was saved. Try again.");
    }
    return this.#key;
  }

  #fileFor(handle: string): string {
    if (!HANDLE.test(handle)) throw new SecretMissing();
    return join(this.#folder, `${handle}.json`);
  }
}

export interface VaultLocation {
  readonly folder?: string;
  readonly keychain?: string;
  readonly keyFile?: string;
  readonly platform?: NodeJS.Platform;
}

export function openLocalVault(location: VaultLocation = {}): ProtectedStore {
  const folder = resolve(location.folder ?? join(homedir(), ".atomy", "vault"));
  const usesKeychain = location.keyFile === undefined && (location.platform ?? process.platform) === "darwin";
  return new LocalVault(
    folder,
    usesKeychain
      ? new MacSecurity(resolve(location.keychain ?? join(homedir(), "Library", "Keychains", "login.keychain-db")))
      : new KeyFile(resolve(location.keyFile ?? `${folder}.key`)),
  );
}
