import type { EnvironmentRowMessage, ProjectRow } from "@atomy/core";
import { createContext } from "react";

export const BaseUrl = createContext<string | null>(null);

export function selectedEnvironment(project: ProjectRow | null): EnvironmentRowMessage | null {
  return project?.environments.find(({ id }) => id === project.environmentId) ?? null;
}

export function activeEnvironments({ environments }: ProjectRow): readonly EnvironmentRowMessage[] {
  return environments.filter(({ archived }) => !archived);
}
