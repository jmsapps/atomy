import { createHash } from "node:crypto";
import {
  isLegacyAlias,
  siteOf,
  type CredentialBinding,
  type CredentialEntry,
  type CredentialReference,
  type VaultState,
} from "@atomy/core";
import type { CredentialPair } from "./step-execution.js";
import {
  AuthenticationRefused,
  newSecretHandle,
  SecretMissing,
  SecretStoreUnavailable,
  type ProtectedStore,
  type VaultStatus,
} from "./secret-store.js";
import type { ProjectView } from "./workspace-store.js";

function valueIdOf({ handle }: CredentialBinding): string {
  return createHash("sha256").update(handle).digest("hex").slice(0, 16);
}

const MANAGING_MS = 5 * 60_000;

export interface ResolvedValues {
  readonly values: Map<string, string>;
  readonly unbound: readonly string[];
}

export class ValueRemoved extends Error {
  constructor(localName: string) {
    super(`${localName} was removed from saved values, so this stopped`);
    this.name = "ValueRemoved";
  }
}
export interface ValueUse {
  readonly removed: AbortSignal;
  end(): void;
}

interface ActiveUse {
  readonly handles: ReadonlyMap<string, string>;
  readonly values: Map<string, string>;
  readonly controller: AbortController;
}
export class SavedValues {
  readonly #vault: ProtectedStore;
  readonly #active = new Set<ActiveUse>();
  #lastState: VaultState = "ready";
  #managing = new WeakMap<object, { readonly handle: string; readonly until: number }>();

  constructor(vault: ProtectedStore) {
    this.#vault = vault;
  }

  get authenticates(): boolean {
    return this.#vault.authenticates;
  }

  get reachable(): boolean {
    return this.#lastState === "ready";
  }

  async status(): Promise<VaultStatus> {
    return this.#remember(await this.#vault.status());
  }

  async unlock(): Promise<VaultStatus> {
    return this.#remember(await this.#vault.unlock());
  }

  entries(project: ProjectView): readonly CredentialEntry[] {
    return project.listCredentials().map((binding) => ({
      referenceId: binding.referenceId,
      valueId: valueIdOf(binding),
      localName: binding.localName,
      role: binding.role,
      site: binding.site,
      field: binding.field,
      stored: this.#vault.has(binding.handle),
    }));
  }

  async resolve(
    project: ProjectView,
    referenceIds: readonly string[],
    destination: string,
    session?: CredentialPair,
  ): Promise<ResolvedValues> {
    const values = new Map<string, string>();
    const unbound: string[] = [];
    for (const referenceId of referenceIds) {
      const binding = project.credentialFor(referenceId, destination);
      const value = binding === null ? null : await this.#stored(binding);
      if (value !== null) values.set(referenceId, value);
      else if (binding === null && session !== undefined && isLegacyAlias(referenceId)) {
        values.set(referenceId, referenceId === "qa.username" ? session.username : session.password);
      } else unbound.push(referenceId);
    }
    return { values, unbound };
  }
  async allValues(project: ProjectView): Promise<readonly string[]> {
    const values = new Set<string>();
    for (const binding of project.listCredentials()) {
      const value = await this.#stored(binding);
      if (value !== null) values.add(value);
    }
    return [...values];
  }

  use(
    project: ProjectView,
    destination: string,
    values: Map<string, string>,
    onRemoved?: () => void,
  ): ValueUse {
    const handles = new Map(
      [...values.keys()].flatMap((id) => {
        const binding = project.credentialFor(id, destination);
        return binding === null ? [] : [[id, binding.handle] as const];
      }),
    );
    const active: ActiveUse = { handles, values, controller: new AbortController() };
    this.#active.add(active);
    if (onRemoved !== undefined) {
      active.controller.signal.addEventListener("abort", onRemoved, { once: true });
    }
    return { removed: active.controller.signal, end: () => this.#active.delete(active) };
  }

  async save(
    project: ProjectView,
    holder: object,
    reference: CredentialReference,
    localName: string,
    value: string,
  ): Promise<void> {
    if (localName.trim() === "") throw new Error("A saved value needs a local name.");
    if (value === "") throw new Error("Enter a value to save.");
    const existing = project.credentialFor(reference.id, reference.site);
    if (existing !== null) this.#requireReplaceable(holder, existing.handle);
    const handle = existing?.handle ?? newSecretHandle();
    await this.#vault.write(handle, value);
    project.bindCredential({ ...reference, site: siteOf(reference.site) }, { localName, handle });
  }

  requireCompatible(project: ProjectView, { role, field }: Pick<CredentialReference, "role" | "field">, valueId: string): CredentialBinding {
    const source = this.#binding(project, valueId);
    if (!this.#vault.has(source.handle)) throw new SecretMissing();
    if (source.role !== role) throw new Error(`${source.localName} isn’t the kind of value ${field} needs. Choose another or save a new one.`);
    return source;
  }

  bind(project: ProjectView, reference: CredentialReference, fromValueId: string): void {
    const source = this.requireCompatible(project, reference, fromValueId);
    project.bindCredential(
      { ...reference, site: siteOf(reference.site) },
      { localName: source.localName, handle: source.handle },
    );
  }

  async authenticate(
    project: ProjectView,
    holder: object,
    valueId: string,
    projectName: string,
  ): Promise<void> {
    const binding = this.#binding(project, valueId);
    await this.#vault.authenticate(`manage “${binding.localName}” for ${projectName} in Atomy`);
    this.#managing.set(holder, { handle: binding.handle, until: Date.now() + MANAGING_MS });
  }

  endManaging(holder: object): void {
    this.#managing.delete(holder);
  }

  async reveal(project: ProjectView, holder: object, valueId: string): Promise<string> {
    const { handle } = this.#binding(project, valueId);
    this.#requireManaging(holder, handle);
    return await this.#vault.use(handle);
  }

  async update(project: ProjectView, holder: object, valueId: string, value: string): Promise<void> {
    if (value === "") throw new Error("Enter a value to save.");
    const { handle } = this.#binding(project, valueId);
    this.#requireReplaceable(holder, handle);
    await this.#vault.write(handle, value);
  }

  rename(project: ProjectView, valueId: string, localName: string): void {
    const { referenceId, site } = this.#binding(project, valueId);
    project.renameCredential(referenceId, localName, site);
  }

  async remove(project: ProjectView, valueId: string): Promise<void> {
    const { handle, localName, referenceId, site } = this.#binding(project, valueId);
    project.revokeCredential(referenceId, site);
    this.#managing = new WeakMap();
    for (const active of this.#active) {
      const affected = [...active.handles].filter(([, used]) => used === handle).map(([id]) => id);
      if (affected.length === 0) continue;
      active.controller.abort(new ValueRemoved(localName));
      for (const id of affected) active.values.delete(id);
    }
    await this.#vault.erase(handle);
  }

  close(): void {
    this.#managing = new WeakMap();
    this.#vault.close();
  }

  #remember(status: VaultStatus): VaultStatus {
    this.#lastState = status.state;
    return status;
  }

  async #stored(binding: CredentialBinding): Promise<string | null> {
    if (!this.#vault.has(binding.handle)) return null;
    try {
      return await this.#vault.use(binding.handle);
    } catch (cause) {
      if (cause instanceof SecretMissing) return null;
      if (cause instanceof SecretStoreUnavailable) throw new SavedValuesUnreachable(await this.status());
      throw cause;
    }
  }

  #binding(project: ProjectView, valueId: string): CredentialBinding {
    const binding = project.listCredentials().find((entry) => valueIdOf(entry) === valueId);
    if (binding === undefined) throw new Error("That saved value is not bound in this project.");
    return binding;
  }

  #requireReplaceable(holder: object, handle: string): void {
    if (this.#vault.authenticates && this.#vault.has(handle)) this.#requireManaging(holder, handle);
  }

  #requireManaging(holder: object, handle: string): void {
    const managing = this.#managing.get(holder);
    if (managing?.handle === handle && managing.until > Date.now()) return;
    throw new AuthenticationRefused("Authenticate again to show or change this value.");
  }
}

const UNREACHABLE: Record<VaultState, string> = {
  locked: "Saved values are locked. Unlock them, then try again.",
  unavailable: "Atomy can’t reach this project’s saved values. Restore access, then try again.",
  unsupported: "This computer can’t protect saved values, so Atomy can’t use them here.",
  ready: "Atomy couldn’t read this project’s saved values. Try again.",
};

export class SavedValuesUnreachable extends SecretStoreUnavailable {
  constructor(status: VaultStatus) {
    super(UNREACHABLE[status.state]);
    this.name = "SavedValuesUnreachable";
  }
}
