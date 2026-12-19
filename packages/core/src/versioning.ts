import { SCHEMA_VERSION } from "./definition.js";

/** OPS-03: the three version lines, each moving on its own. */
export const PACKAGE_FORMAT = 2;
export const APP_VERSION = "0.1.0";

export const SUPPORTED_SCHEMA_VERSIONS: readonly number[] = [SCHEMA_VERSION];
export const SUPPORTED_PACKAGE_FORMATS: readonly number[] = [1, PACKAGE_FORMAT];

export type VersionVerdict = "current" | "migratable" | "unsupported";

export interface VersionLine {
  readonly line: "schema" | "package";
  readonly found: number;
  readonly current: number;
  readonly verdict: VersionVerdict;
  readonly reason: string;
}

/**
 * OPS-03: the application version is recorded and compared, but it never decides on
 * its own whether something can be read. A package from a newer build whose schema
 * and format this build knows is readable; a package from this exact build whose
 * format this build does not know is not.
 */
export interface ProducerNote {
  readonly found: string;
  readonly current: string;
  readonly matches: boolean;
}

export interface VersionStamp {
  readonly schemaVersion: number;
  readonly packageFormat: number;
  readonly producerVersion: string;
}

export interface VersionReport {
  readonly schema: VersionLine;
  readonly package: VersionLine;
  readonly producer: ProducerNote;
  readonly verdict: VersionVerdict;
  readonly problems: readonly string[];
}

function judge(
  line: "schema" | "package",
  found: unknown,
  current: number,
  supported: readonly number[],
): VersionLine {
  const noun = line === "schema" ? "definition schema" : "package format";
  if (typeof found !== "number" || !Number.isInteger(found) || found < 0) {
    return {
      line,
      found: -1,
      current,
      verdict: "unsupported",
      reason: `the ${noun} version is missing or not a whole number`,
    };
  }
  if (found === current) {
    return { line, found, current, verdict: "current", reason: `${noun} ${found} is current` };
  }
  if (found > current) {
    return {
      line,
      found,
      current,
      verdict: "unsupported",
      reason: `${noun} ${found} was written by a newer build; this one understands up to ${current}`,
    };
  }
  if (supported.includes(found)) {
    return {
      line,
      found,
      current,
      verdict: "migratable",
      reason: `${noun} ${found} can be migrated to ${current}`,
    };
  }
  return {
    line,
    found,
    current,
    verdict: "unsupported",
    reason: `${noun} ${found} has no migration to ${current}`,
  };
}

const RANK: Record<VersionVerdict, number> = { current: 0, migratable: 1, unsupported: 2 };

/** OPS-03: judge each line separately, then report the worst of them. */
export function checkVersions(stamp: {
  schemaVersion?: unknown;
  packageFormat?: unknown;
  producerVersion?: unknown;
}): VersionReport {
  const schema = judge("schema", stamp.schemaVersion, SCHEMA_VERSION, SUPPORTED_SCHEMA_VERSIONS);
  const pkg = judge("package", stamp.packageFormat, PACKAGE_FORMAT, SUPPORTED_PACKAGE_FORMATS);
  const producer = {
    found: typeof stamp.producerVersion === "string" ? stamp.producerVersion : "unknown",
    current: APP_VERSION,
    matches: stamp.producerVersion === APP_VERSION,
  };

  const verdict = RANK[schema.verdict] >= RANK[pkg.verdict] ? schema.verdict : pkg.verdict;
  const problems = [schema, pkg].filter((entry) => entry.verdict === "unsupported").map((entry) => entry.reason);

  return { schema, package: pkg, producer, verdict, problems };
}
