import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { KEY_BYTES, type VaultPlatform } from "./local-vault.js";
import { AuthenticationRefused, SecretStoreUnavailable, type VaultStatus } from "./secret-store.js";

const READY: VaultStatus = { state: "ready", reason: null };

function codeOf(cause: unknown): string | undefined {
  return (cause as NodeJS.ErrnoException).code;
}

export class KeyFile implements VaultPlatform {
  readonly authenticates = false;
  readonly #file: string;

  constructor(file: string) {
    this.#file = file;
  }

  async status(): Promise<VaultStatus> {
    try {
      await this.readKey();
      return READY;
    } catch (cause) {
      return { state: "unavailable", reason: (cause as Error).message };
    }
  }

  unlock(): Promise<VaultStatus> {
    return this.status();
  }

  async authenticate(): Promise<void> {
    throw new AuthenticationRefused("Saved values can’t be shown on this computer. You can change them instead.");
  }

  async readKey(): Promise<Buffer | null> {
    const stored = await this.#read();
    if (stored === null) return null;
    const key = Buffer.from(stored, "base64");
    if (key.length === KEY_BYTES) return key;
    throw new SecretStoreUnavailable(
      `${this.#file} is damaged, so your saved values can’t be opened. Restore it from a backup, or delete it and enter your values again.`,
    );
  }

  async #read(): Promise<string | null> {
    try {
      return await readFile(this.#file, "utf8");
    } catch (cause) {
      if (codeOf(cause) === "ENOENT") return null;
      throw new SecretStoreUnavailable(
        `Atomy can’t read ${this.#file}, which protects your saved values. Check that you can open it, then check again.`,
      );
    }
  }

  async addKey(key: Buffer): Promise<void> {
    try {
      await mkdir(dirname(this.#file), { recursive: true, mode: 0o700 });
      await writeFile(this.#file, key.toString("base64"), { flag: "wx", mode: 0o600 });
    } catch (cause) {
      if (codeOf(cause) === "EEXIST") return;
      throw new SecretStoreUnavailable(
        `Atomy couldn’t write ${this.#file}, so nothing was saved. Check that you can write there, then try again.`,
      );
    }
  }

  close(): void {}
}
