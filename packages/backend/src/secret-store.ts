import { randomBytes } from "node:crypto";
import type { VaultState } from "@atomy/core";

export interface VaultStatus {
  readonly state: VaultState;
  readonly reason: string | null;
}

export interface ProtectedStore {
  readonly name: string;
  readonly authenticates: boolean;
  status(): Promise<VaultStatus>;
  unlock(): Promise<VaultStatus>;
  authenticate(purpose: string): Promise<void>;
  has(handle: string): boolean;
  use(handle: string): Promise<string>;
  write(handle: string, value: string): Promise<void>;
  erase(handle: string): Promise<void>;
  close(): void;
}

export class SecretStoreUnavailable extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = "SecretStoreUnavailable";
  }
}

export class SecretMissing extends Error {
  constructor() {
    super("That saved value is no longer stored on this machine. Enter it again.");
    this.name = "SecretMissing";
  }
}

export class AuthenticationRefused extends Error {
  constructor(reason = "You weren’t authenticated, so nothing was shown or changed.") {
    super(reason);
    this.name = "AuthenticationRefused";
  }
}

export function newSecretHandle(): string {
  return `vault_${randomBytes(16).toString("hex")}`;
}

export class NoProtectedStore implements ProtectedStore {
  readonly name = "none";
  readonly authenticates = false;
  readonly #reason: string;

  constructor(
    reason = "Atomy can’t protect saved values on this computer, so it won’t store any. You can still record and run cases that don’t use them.",
  ) {
    this.#reason = reason;
  }

  async status(): Promise<VaultStatus> {
    return { state: "unsupported", reason: this.#reason };
  }

  unlock(): Promise<VaultStatus> {
    return this.status();
  }

  has(): boolean {
    return false;
  }

  async authenticate(): Promise<void> {
    throw new SecretStoreUnavailable(this.#reason);
  }

  async use(): Promise<string> {
    throw new SecretStoreUnavailable(this.#reason);
  }

  async write(): Promise<void> {
    throw new SecretStoreUnavailable(this.#reason);
  }

  async erase(): Promise<void> {}

  close(): void {}
}

export interface FakeProtectedStoreOptions {
  readonly authenticate?: (purpose: string) => boolean | Promise<boolean>;
  readonly locked?: boolean;
  readonly unlocks?: boolean;
}

export class FakeProtectedStore implements ProtectedStore {
  readonly name = "fake";
  readonly authenticates = true;
  readonly #values = new Map<string, string>();
  readonly #authenticate: (purpose: string) => boolean | Promise<boolean>;
  readonly #unlocks: boolean;
  #locked: boolean;
  #prompts = 0;

  constructor(options: FakeProtectedStoreOptions = {}) {
    this.#authenticate = options.authenticate ?? (() => true);
    this.#locked = options.locked ?? false;
    this.#unlocks = options.unlocks ?? true;
  }

  get prompts(): number {
    return this.#prompts;
  }

  lock(): void {
    this.#locked = true;
  }

  async status(): Promise<VaultStatus> {
    return this.#locked
      ? { state: "locked", reason: "Your saved values are locked." }
      : { state: "ready", reason: null };
  }

  async unlock(): Promise<VaultStatus> {
    if (this.#unlocks) this.#locked = false;
    return await this.status();
  }

  async authenticate(purpose: string): Promise<void> {
    this.#requireUnlocked();
    this.#prompts += 1;
    if (!(await this.#authenticate(purpose))) throw new AuthenticationRefused();
  }

  has(handle: string): boolean {
    return this.#values.has(handle);
  }

  async use(handle: string): Promise<string> {
    this.#requireUnlocked();
    const value = this.#values.get(handle);
    if (value === undefined) throw new SecretMissing();
    return value;
  }

  async write(handle: string, value: string): Promise<void> {
    this.#requireUnlocked();
    this.#values.set(handle, value);
  }

  async erase(handle: string): Promise<void> {
    this.#values.delete(handle);
  }

  close(): void {}

  #requireUnlocked(): void {
    if (this.#locked) throw new SecretStoreUnavailable("Your saved values are locked.");
  }
}
