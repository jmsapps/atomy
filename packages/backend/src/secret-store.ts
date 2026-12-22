import { randomBytes } from "node:crypto";

export type SecretPurpose = "reveal" | "edit";

/**
 * CRED-01: platform-protected storage, behind the narrowest interface Atomy can
 * work with. Revealing or editing a stored value authenticates separately; an
 * approved run reads nothing back and so never prompts.
 */
export interface ProtectedStore {
  readonly name: string;
  /** Whether the platform store can be reached right now. */
  available(): boolean;
  /** How to restore access when it cannot. Shown instead of the prompt. */
  unavailableReason(): string;
  write(handle: string, value: string): Promise<void>;
  /** Reading back a value is a reveal or an edit, and authenticates first. */
  read(handle: string, purpose: SecretPurpose): Promise<string>;
  /** What a fill needs: the value, without a prompt, for an approved binding. */
  use(handle: string): Promise<string>;
  erase(handle: string): Promise<void>;
}

export class SecretStoreUnavailable extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = "SecretStoreUnavailable";
  }
}

export class AuthenticationRefused extends Error {
  constructor(purpose: SecretPurpose) {
    super(`Authentication is required before you can ${purpose} a stored value.`);
    this.name = "AuthenticationRefused";
  }
}

export function newSecretHandle(): string {
  return `vault_${randomBytes(16).toString("hex")}`;
}

/**
 * The state a machine with no configured protected storage is in. It holds
 * nothing, and says what to do about it rather than falling back to somewhere
 * a value would not be protected.
 */
export class NoProtectedStore implements ProtectedStore {
  readonly name = "none";
  readonly #reason: string;

  constructor(reason?: string) {
    this.#reason =
      reason ??
      "This machine has no protected storage configured for Atomy. Set up the platform keychain, then open Project settings to bind saved values again.";
  }

  available(): boolean {
    return false;
  }

  unavailableReason(): string {
    return this.#reason;
  }

  async write(): Promise<void> {
    throw new SecretStoreUnavailable(this.#reason);
  }

  async read(): Promise<string> {
    throw new SecretStoreUnavailable(this.#reason);
  }

  async use(): Promise<string> {
    throw new SecretStoreUnavailable(this.#reason);
  }

  async erase(): Promise<void> {
    throw new SecretStoreUnavailable(this.#reason);
  }
}

export interface FakeProtectedStoreOptions {
  /** Stands in for the platform's own prompt. Mapping logic only; see U-1. */
  readonly authenticate?: (purpose: SecretPurpose) => boolean | Promise<boolean>;
  readonly locked?: boolean;
}

/**
 * CRED-01: a stand-in that establishes the mapping rules — handles, separate
 * authentication, locking and erasure — without claiming any real protection.
 * Nothing in it is a substitute for verifying the platform store on a machine.
 */
export class FakeProtectedStore implements ProtectedStore {
  readonly name = "fake";
  readonly #values = new Map<string, string>();
  readonly #authenticate: (purpose: SecretPurpose) => boolean | Promise<boolean>;
  #locked: boolean;
  #prompts = 0;

  constructor(options: FakeProtectedStoreOptions = {}) {
    this.#authenticate = options.authenticate ?? (() => true);
    this.#locked = options.locked ?? false;
  }

  get prompts(): number {
    return this.#prompts;
  }

  lock(): void {
    this.#locked = true;
  }

  unlock(): void {
    this.#locked = false;
  }

  available(): boolean {
    return !this.#locked;
  }

  unavailableReason(): string {
    return "The protected store is locked. Unlock it on this machine, then try again.";
  }

  #require(): void {
    if (this.#locked) throw new SecretStoreUnavailable(this.unavailableReason());
  }

  async write(handle: string, value: string): Promise<void> {
    this.#require();
    this.#values.set(handle, value);
  }

  async read(handle: string, purpose: SecretPurpose): Promise<string> {
    this.#require();
    this.#prompts += 1;
    if (!(await this.#authenticate(purpose))) throw new AuthenticationRefused(purpose);
    const value = this.#values.get(handle);
    if (value === undefined) throw new SecretStoreUnavailable("That saved value is no longer stored.");
    return value;
  }

  async use(handle: string): Promise<string> {
    this.#require();
    const value = this.#values.get(handle);
    if (value === undefined) throw new SecretStoreUnavailable("That saved value is no longer stored.");
    return value;
  }

  async erase(handle: string): Promise<void> {
    this.#require();
    this.#values.delete(handle);
  }
}
