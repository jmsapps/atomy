import type { ProjectView, TargetController, WorkspaceStore } from "@atomy/backend";
import type { CredentialReference } from "@atomy/core";

export const PRACTICE_SITE = "http://127.0.0.1:5174";

export interface EnvironmentAt {
  readonly name?: string;
  readonly sites?: readonly string[];
}

export function useEnvironment(
  store: WorkspaceStore,
  workspaceId: string,
  url: string = PRACTICE_SITE,
  { name = "LOCAL", sites = [] }: EnvironmentAt = {},
): string {
  const fields = { name, baseUrl: new URL(url).origin, sites };
  const existing = store.environmentNamed(workspaceId, name);
  if (existing !== null) store.updateEnvironment(existing.id, fields);
  const id = existing?.id ?? store.createEnvironment(workspaceId, fields);
  store.selectEnvironment(workspaceId, id);
  return id;
}

export function connectValue(project: ProjectView, reference: CredentialReference, localName: string, handle: string): void {
  project.saveValue({ handle, localName, role: reference.role, field: reference.field });
  project.bindCredential(reference, handle);
}

export async function openEnvironmentAt(
  controller: TargetController,
  url: string,
  sites: readonly string[] = [],
): Promise<void> {
  const baseUrl = new URL(url).origin;
  await controller.openEnvironment({ id: "test-environment", name: "LOCAL", baseUrl, sites });
  if (controller.page !== null && controller.page.url() !== url) await controller.page.goto(url);
}
