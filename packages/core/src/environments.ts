import { siteOf } from "./credentials.js";
import { parseTargetUrl } from "./targets.js";

export interface EnvironmentFields {
  readonly name: string;
  readonly baseUrl: string;
  readonly sites: readonly string[];
}

export interface Environment extends EnvironmentFields {
  readonly id: string;
  readonly archived: boolean;
  readonly reviewed: boolean;
}

export type EnvironmentSnapshot = Pick<Environment, "id" | "name" | "baseUrl" | "sites">;

export interface RunDestination {
  readonly environmentId: string;
  readonly environmentLabel: string;
  readonly baseUrl: string;
  readonly approvedOrigins: readonly string[];
}

export interface SiteAssignment {
  readonly site: string;
  readonly replaces: string | null;
  readonly environmentIds: readonly string[];
}

export type EnvironmentField = keyof EnvironmentFields;

export class InvalidEnvironment extends Error {
  constructor(
    readonly field: EnvironmentField,
    reason: string,
  ) {
    super(reason);
    this.name = "InvalidEnvironment";
  }
}

export const ENVIRONMENT_SITE = "/";

export function environmentKey(name: string): string {
  return name.trim().normalize("NFC").toLowerCase();
}

function originFrom(input: string, field: EnvironmentField): string {
  const parsed = parseTargetUrl(input);
  if (!parsed.ok) throw new InvalidEnvironment(field, parsed.message);
  if (parsed.url !== `${parsed.origin}/`) {
    throw new InvalidEnvironment(field, `Enter only the site, for example ${parsed.origin}. Cases keep the page paths.`);
  }
  return parsed.origin;
}

export function readSite(input: string): string {
  return originFrom(input, "sites");
}

export function readEnvironmentFields(input: EnvironmentFields): EnvironmentFields {
  const name = input.name.trim();
  if (name === "") throw new InvalidEnvironment("name", "Enter a name for this environment.");
  const baseUrl = originFrom(input.baseUrl, "baseUrl");
  const listed = input.sites.filter((site) => site.trim() !== "").map(readSite);
  return { name, baseUrl, sites: [...new Set(listed)].filter((site) => site !== baseUrl) };
}

function approvedSites({ baseUrl, sites }: Pick<EnvironmentFields, "baseUrl" | "sites">): readonly string[] {
  return [baseUrl, ...sites];
}

export function destinationOf(environment: EnvironmentSnapshot): RunDestination {
  return {
    environmentId: environment.id,
    environmentLabel: environment.name,
    baseUrl: environment.baseUrl,
    approvedOrigins: approvedSites(environment),
  };
}

export function portableSite(site: string, baseUrl: string): string {
  return resolveSite(site, baseUrl) === siteOf(baseUrl) ? ENVIRONMENT_SITE : siteOf(site);
}

export function resolveSite(site: string, baseUrl: string): string {
  return site === ENVIRONMENT_SITE ? siteOf(baseUrl) : siteOf(site);
}
