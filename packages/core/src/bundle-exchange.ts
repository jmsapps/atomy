import type { EnvironmentFields } from "./environments.js";
import type { EntityKind } from "./package-graph.js";

export type BundleKind = Exclude<EntityKind, "suite">;

export type BundleSide = "current" | "incoming";

export interface BundleItemName {
  readonly id: string;
  readonly name: string;
}

export interface BundleContents {
  readonly fileName: string;
  readonly basis: string;
  readonly cases: readonly BundleItemName[];
  readonly blocks: readonly BundleItemName[];
  readonly environments: readonly EnvironmentFields[];
  readonly sites: readonly string[];
  readonly testData: readonly { readonly name: string; readonly rows: readonly string[] }[];
  readonly excluded: readonly string[];
  readonly problems: readonly string[];
}

export interface BundlePick {
  readonly side: BundleSide;
  readonly print: string;
}

export interface BundleAnswers {
  readonly picks: Readonly<Record<string, BundlePick>>;
  readonly accepted: readonly string[];
}

export interface BundleLine {
  readonly number: number | null;
  readonly text: string;
  readonly changed: boolean;
}

export interface BundleAlternative {
  readonly lines: readonly BundleLine[];
  readonly action: string;
  readonly summary: string;
  readonly problem: string | null;
}

export interface BundleDecision {
  readonly key: string;
  readonly print: string;
  readonly kind: BundleKind;
  readonly name: string;
  readonly context: string;
  readonly current: BundleAlternative;
  readonly incoming: BundleAlternative;
  readonly picked: BundleSide | null;
}

export interface BundleChange {
  readonly key: string;
  readonly kind: BundleKind;
  readonly id: string;
  readonly name: string;
  readonly effect: "added" | "updated" | "combined";
  readonly details: readonly string[];
  readonly impact: string | null;
  readonly needsAcceptance: boolean;
}

export interface IncomingEnvironment {
  readonly incoming: EnvironmentFields;
  readonly outcome: "added" | "same" | "kept" | "archived";
  readonly current: EnvironmentFields | null;
}

export interface BundleReview {
  readonly environments: readonly IncomingEnvironment[];
  readonly id: string;
  readonly fileName: string;
  readonly basis: string;
  readonly unchanged: Readonly<Record<BundleKind, number>>;
  readonly newerHere: number;
  readonly archivedHere: number;
  readonly keptSeparate: number;
  readonly changes: readonly BundleChange[];
  readonly decisions: readonly BundleDecision[];
  readonly highlights: readonly string[];
  readonly notes: readonly string[];
  readonly needsEarlierBundle: boolean;
  readonly missingImages: readonly string[];
  readonly ready: boolean;
}

export interface BundleReceipt {
  readonly environments: readonly string[];
  readonly added: readonly string[];
  readonly updated: readonly string[];
  readonly combined: readonly string[];
  readonly kept: readonly string[];
}

export type BundleReply<Result> = Result | { readonly stale: string } | { readonly error: string };
