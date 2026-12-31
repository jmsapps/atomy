import { createHash } from "node:crypto";
import {
  isLegacyAlias,
  type CredentialBinding,
  type CredentialEntry,
  type CredentialReference,
  type SavedValueEntry,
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
import type { ProjectView, SavedValueRow } from "./workspace-store.js";

function valueIdOf({ handle }: Pick<SavedValueRow, "handle">): string {
  return createHash("sha256").update(handle).digest("hex").slice(0, 16);
}

const MANAGING_MS = 5 * 60_000;

export interface ResolvedValues {
  readonly values: Map<string, string>;
  readonly unbound: readonly string[];
}

export type SiteFor = (referenceId: string) => string;

export class ValueRemoved extends Error {
  constructor(localName: string, change: string) {
    super(`${localName} was ${change}, so this stopped`);
    this.name = "ValueRemoved";
  }
}

export interface ValueUse {
  readonly removed: AbortSignal;
  end(): void;
}

interface ActiveUse {
  readonly environmentId: string | null;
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

  values(project: ProjectView): readonly SavedValueEntry[] {
    const connected = new Set(project.listCredentials().map(({ handle }) => handle));
    return project.listValues().map((value) => ({
      valueId: valueIdOf(value),
      localName: value.localName,
      role: value.role,
      field: value.field,
      stored: this.#vault.has(value.handle),
      connected: connected.has(value.handle),
      usedIn: project.environmentsUsing(value.handle).map(({ name }) => name),
    }));
  }

  async resolve(
    project: ProjectView,
    referenceIds: readonly string[],
    siteFor: SiteFor,
    session?: CredentialPair,
  ): Promise<ResolvedValues> {
    const values = new Map<string, string>();
    const unbound: string[] = [];
    for (const referenceId of referenceIds) {
      const binding = project.credentialFor(referenceId, siteFor(referenceId));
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
    for (const binding of project.listValues()) {
      const value = await this.#stored(binding);
      if (value !== null) values.add(value);
    }
    return [...values];
  }

  use(
    project: ProjectView,
    siteFor: SiteFor,
    values: Map<string, string>,
    onRemoved?: () => void,
  ): ValueUse {
    const handles = new Map(
      [...values.keys()].flatMap((id) => {
        const binding = project.credentialFor(id, siteFor(id));
        return binding === null ? [] : [[id, binding.handle] as const];
      }),
    );
    const active: ActiveUse = { environmentId: project.environmentId, handles, values, controller: new AbortController() };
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
    const owned = existing !== null && project.environmentsUsing(existing.handle).length === 1 ? existing : null;
    if (owned !== null) this.#requireReplaceable(holder, owned.handle);
    const handle = owned?.handle ?? newSecretHandle();
    await this.#vault.write(handle, value);
    project.saveValue({ handle, localName, role: reference.role, field: reference.field });
    project.bindCredential(reference, handle);
  }

  requireCompatible(project: ProjectView, { role, field }: Pick<CredentialReference, "role" | "field">, valueId: string): SavedValueRow {
    const source = this.#value(project, valueId);
    if (!this.#vault.has(source.handle)) throw new SecretMissing();
    if (source.role !== role) throw new Error(`${source.localName} isn’t the kind of value ${field} needs. Choose another or save a new one.`);
    return source;
  }

  bind(project: ProjectView, reference: CredentialReference, fromValueId: string): void {
    project.bindCredential(reference, this.requireCompatible(project, reference, fromValueId).handle);
  }

  connect(
    project: ProjectView,
    reference: Omit<CredentialReference, "id">,
    fromValueId: string,
    newReferenceId: () => string,
  ): string {
    const { handle } = this.requireCompatible(project, reference, fromValueId);
    const id = project.sharedReference(handle, reference.site) ?? newReferenceId();
    project.bindCredential({ ...reference, id }, handle);
    return id;
  }

  async authenticate(
    project: ProjectView,
    holder: object,
    valueId: string,
    projectName: string,
  ): Promise<void> {
    const binding = this.#value(project, valueId);
    await this.#vault.authenticate(`manage “${binding.localName}” for ${projectName} in Atomy`);
    this.#managing.set(holder, { handle: binding.handle, until: Date.now() + MANAGING_MS });
  }

  endManaging(holder: object): void {
    this.#managing.delete(holder);
  }

  async reveal(project: ProjectView, holder: object, valueId: string): Promise<string> {
    const { handle } = this.#value(project, valueId);
    this.#requireManaging(holder, handle);
    return await this.#vault.use(handle);
  }

  async update(project: ProjectView, holder: object, valueId: string, value: string): Promise<void> {
    if (value === "") throw new Error("Enter a value to save.");
    const { handle } = this.#value(project, valueId);
    this.#requireReplaceable(holder, handle);
    await this.#vault.write(handle, value);
  }

  rename(project: ProjectView, valueId: string, localName: string): void {
    project.renameValue(this.#value(project, valueId).handle, localName);
  }

  unlink(project: ProjectView, valueId: string): void {
    const { handle, localName } = this.#value(project, valueId);
    project.unlinkValue(handle);
    this.#stopUsing(handle, new ValueRemoved(localName, "disconnected from this environment"), (use) =>
      use.environmentId === project.environmentId);
  }

  async remove(project: ProjectView, valueId: string): Promise<void> {
    const { handle, localName } = this.#value(project, valueId);
    project.deleteValue(handle);
    this.#managing = new WeakMap();
    this.#stopUsing(handle, new ValueRemoved(localName, "removed from saved values"), () => true);
    await this.#vault.erase(handle);
  }

  async eraseAll(handles: readonly string[]): Promise<void> {
    this.#managing = new WeakMap();
    await Promise.all(handles.map((handle) => this.#vault.erase(handle)));
  }

  #stopUsing(handle: string, reason: ValueRemoved, affects: (use: ActiveUse) => boolean): void {
    for (const active of this.#active) {
      const affected = [...active.handles].filter(([, used]) => used === handle).map(([id]) => id);
      if (affected.length === 0 || !affects(active)) continue;
      active.controller.abort(reason);
      for (const id of affected) active.values.delete(id);
    }
  }

  close(): void {
    this.#managing = new WeakMap();
    this.#vault.close();
  }

  #remember(status: VaultStatus): VaultStatus {
    this.#lastState = status.state;
    return status;
  }

  async #stored(binding: Pick<SavedValueRow, "handle">): Promise<string | null> {
    if (!this.#vault.has(binding.handle)) return null;
    try {
      return await this.#vault.use(binding.handle);
    } catch (cause) {
      if (cause instanceof SecretMissing) return null;
      if (cause instanceof SecretStoreUnavailable) throw new SavedValuesUnreachable(await this.status());
      throw cause;
    }
  }

  #value(project: ProjectView, valueId: string): SavedValueRow {
    const value = project.listValues().find((entry) => valueIdOf(entry) === valueId);
    if (value === undefined) throw new Error("That saved value is no longer in this project.");
    return value;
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
