import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  blockReferences,
  blockUses,
  combineRevisions,
  contentOf,
  followsLatest,
  stepsIn,
  validateRevisionBundle,
  type BlockBinding,
  type BlockDefinition,
  type BlockResolver,
  type BundleAlternative,
  type BundleAnswers,
  type BundleChange,
  type BundleDecision,
  type BundleKind,
  type BundleReview,
  type BundleSide,
  type CaseDefinition,
  type CombineContext,
  type CombineDecisions,
  type DatasetDefinition,
  type HistoryRecord,
  type IncomingComparison,
  type IncomingEnvironment,
  type IncomingItem,
  type Side,
  type VersionedDefinition,
} from "@atomy/core";
import type { AssetVault } from "./asset-vault.js";
import { compareLines, plainLines } from "./bundle-lines.js";
import { carriedSources, type GraphPackage } from "./graph-package.js";
import { derivedId, localize, translated, type LocalizedPackage } from "./portable-identity.js";
import { projectBasis } from "./project-bundle.js";
import { compareIncoming } from "./revision-comparison.js";
import { expansionProblem, type PortableId, type WorkspaceStore } from "./workspace-store.js";

export interface BundleSession {
  readonly id: string;
  readonly fileName: string;
  readonly graph: GraphPackage;
  readonly supplied: readonly GraphPackage[];
  readonly notes: readonly string[];
}

export interface Publication {
  readonly definition: VersionedDefinition;
  readonly parents: readonly string[] | null;
  readonly activate: boolean;
  readonly authoredHere: boolean;
}

export interface Settlement {
  readonly name: string;
  readonly outcome: "added" | "updated" | "combined" | "kept" | "none";
  readonly publish: readonly Publication[];
  readonly unarchive: string | null;
  readonly group: string | null;
}

export interface Evaluation {
  readonly review: BundleReview;
  readonly settlements: readonly Settlement[];
  readonly carried: ReadonlyMap<string, VersionedDefinition>;
  readonly records: readonly HistoryRecord[];
  readonly remembered: readonly PortableId[];
}

const NO_ANSWERS: BundleAnswers = { picks: {}, accepted: [] };

const THING: Record<BundleKind, string> = { case: "case", block: "block", dataset: "table" };

export function counted(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

function namesOf(items: readonly { readonly name: string }[]): string {
  const shown = items.slice(0, 3).map((item) => item.name);
  const rest = items.length - shown.length;
  return new Intl.ListFormat("en").format(rest === 0 ? shown : [...shown, `${rest} more`]);
}

function versioned(graph: GraphPackage): VersionedDefinition[] {
  return graph.entities.flatMap(({ definition }) => (definition.kind === "suite" ? [] : [definition]));
}

function withoutSuites(graph: GraphPackage): GraphPackage {
  const suites = graph.entities.flatMap(({ definition }) => (definition.kind === "suite" ? [definition] : []));
  if (suites.length === 0) return graph;
  const members = suites.flatMap((suite) => suite.entries.map((entry) => ({ kind: "case" as const, revisionId: entry.revisionId })));
  return {
    ...graph,
    roots: [...graph.roots.filter((root) => root.kind !== "suite"), ...members],
    entities: graph.entities.filter(({ kind }) => kind !== "suite"),
  };
}

function comparedItems(store: WorkspaceStore, workspaceId: string, graph: GraphPackage, supplied: readonly GraphPackage[], unarchived: ReadonlySet<string>): Extract<IncomingComparison, { ok: true }>["items"] {
  const comparison = compareIncoming(store, workspaceId, {
    snapshots: versioned(graph),
    supplied: supplied.flatMap(versioned),
    ...(graph.history === undefined ? {} : { history: [...graph.history] }),
  }, unarchived);
  if (!comparison.ok) throw new Error(comparison.problems.join("; "));
  return comparison.items;
}

function incomingEnvironments(
  store: WorkspaceStore,
  workspaceId: string,
  { environments }: GraphPackage,
): readonly IncomingEnvironment[] {
  return environments.map((incoming) => {
    const found = store.environmentNamed(workspaceId, incoming.name);
    if (found === null) return { incoming, outcome: "added", current: null };
    const current = { name: found.name, baseUrl: found.baseUrl, sites: found.sites };
    if (found.archived) return { incoming, outcome: "archived", current };
    const same = current.baseUrl === incoming.baseUrl && isDeepStrictEqual([...current.sites].sort(), [...incoming.sites].sort());
    return { incoming, outcome: same ? "same" : "kept", current };
  });
}

export function openBundle(
  store: WorkspaceStore,
  workspaceId: string,
  received: { readonly fileName: string; readonly graph: GraphPackage },
): BundleSession {
  const graph = withoutSuites(received.graph);
  const notes = graph === received.graph ? [] : ["Suites are personal, so the suites in this file were left out."];
  const session = { id: randomUUID(), fileName: received.fileName, graph, supplied: [], notes };
  comparedItems(store, workspaceId, localize(store, workspaceId, graph).graph, [], new Set());
  return session;
}

export function supplyEarlier(session: BundleSession, earlier: GraphPackage): BundleSession {
  return {
    ...session,
    graph: { ...session.graph, assets: [...session.graph.assets, ...earlier.assets] },
    supplied: [...session.supplied, withoutSuites(earlier)],
  };
}

interface Lead {
  readonly item: IncomingItem;
  readonly incoming: VersionedDefinition;
  readonly published: boolean;
}

function leadsOf(graph: GraphPackage, items: readonly IncomingItem[]): readonly Lead[] {
  const definitions = versioned(graph);
  const byRevision = new Map(definitions.map((definition) => [definition.revisionId, definition]));
  const itemOf = new Map(items.map((item) => [item.revisionId, item]));
  const resolve = carriedSources(definitions, graph.roots).resolveBlock!;
  const followed = definitions.flatMap((definition) =>
    blockReferences(definition).filter(followsLatest).flatMap((reference) => resolve(reference)?.revisionId ?? []),
  );
  const leads = new Map<string, Lead>();
  const consider = (revisionId: string, published: boolean): void => {
    const incoming = byRevision.get(revisionId);
    const item = itemOf.get(revisionId);
    if (incoming === undefined || item === undefined || leads.has(incoming.uuid)) return;
    leads.set(incoming.uuid, { item, incoming, published });
  };
  for (const root of graph.roots) consider(root.revisionId, true);
  for (const revisionId of followed) consider(revisionId, true);
  for (const definition of definitions.toReversed()) consider(definition.revisionId, false);
  return dependenciesFirst([...leads.values()]);
}

const KIND_ORDER: readonly BundleKind[] = ["dataset", "block", "case"];

function dependenciesFirst(leads: readonly Lead[]): readonly Lead[] {
  const blocks = new Map(leads.filter((lead) => lead.item.kind === "block").map((lead) => [lead.incoming.uuid, lead]));
  const ordered = new Set<Lead>();
  const visiting = new Set<Lead>();
  const visit = (lead: Lead): void => {
    if (ordered.has(lead) || visiting.has(lead)) return;
    visiting.add(lead);
    for (const { uuid } of blockReferences(lead.incoming)) {
      const needed = blocks.get(uuid);
      if (needed !== undefined) visit(needed);
    }
    ordered.add(lead);
  };
  for (const kind of KIND_ORDER) for (const lead of leads) if (lead.item.kind === kind) visit(lead);
  return [...ordered];
}

function printOf(...parts: readonly unknown[]): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 24);
}

interface Proposal {
  readonly key: string;
  readonly context: string;
  readonly current: BundleAlternative;
  readonly incoming: BundleAlternative;
}

function firstChange(lines: BundleAlternative["lines"]): string {
  return (lines.find((line) => line.changed) ?? lines[0])?.text.split("\n").at(-1) ?? "";
}

function readsTheSame(left: VersionedDefinition, right: VersionedDefinition): boolean {
  const lines = compareLines(left, right);
  return [...lines.current, ...lines.incoming].every((line) => !line.changed);
}

class Evaluator {
  readonly #active = new Map<string, VersionedDefinition>();
  readonly #carried: ReadonlyMap<string, VersionedDefinition>;
  readonly #originals: BlockResolver;
  readonly #standIns = new Map<string, string>();
  readonly #datasetPins = new Map<string, string>();
  readonly #localCases: readonly CaseDefinition[];
  readonly #incomingCases: ReadonlyMap<string, CaseDefinition>;
  readonly #kept: ReadonlySet<string>;
  readonly settlements: Settlement[] = [];
  readonly decisions: BundleDecision[] = [];
  readonly changes: BundleChange[] = [];
  readonly remembered: PortableId[] = [];
  readonly unchanged: Record<BundleKind, number> = { case: 0, block: 0, dataset: 0 };
  readonly highlights: string[] = [];
  readonly notes: string[] = [];
  newerHere = 0;
  archivedHere = 0;
  keptSeparate = 0;
  needsEarlierBundle = false;
  ready = true;

  constructor(
    readonly store: WorkspaceStore,
    readonly workspaceId: string,
    readonly session: BundleSession,
    readonly localized: LocalizedPackage,
    readonly leads: readonly Lead[],
    readonly answers: BundleAnswers,
    readonly copied: ReadonlyMap<string, BundleDecision>,
  ) {
    const definitions = versioned(localized.graph);
    this.#carried = new Map([
      ...session.supplied.flatMap((graph) => versioned(localize(store, workspaceId, graph).graph)),
      ...definitions,
    ].map((definition) => [definition.revisionId, definition]));
    const sources = carriedSources(definitions, localized.graph.roots);
    this.#originals = (binding) =>
      followsLatest(binding) ? sources.resolveBlock!(binding) : sources.readBlock(binding.revisionId);
    this.#localCases = store.activeDefinitions(workspaceId, "case") as readonly CaseDefinition[];
    this.#incomingCases = new Map(
      leads.flatMap(({ incoming }) => (incoming.kind === "case" ? [[incoming.uuid, incoming] as const] : [])),
    );
    this.#kept = new Set(store.portableIds(workspaceId).filter((entry) => entry.kind === "kept").map((entry) => entry.portableId));
  }

  run(): void {
    for (const lead of this.leads) this.#settle(lead);
  }

  #read(revisionId: string): VersionedDefinition | null {
    return this.#carried.get(revisionId) ?? (this.store.readRevision(revisionId) as VersionedDefinition | null);
  }

  #resolver(override?: BlockDefinition): BlockResolver {
    return (binding: BlockBinding) => {
      if (followsLatest(binding)) {
        if (override?.uuid === binding.uuid) return override;
        const active = this.#active.get(binding.uuid) ?? this.store.readActiveBlock(binding.uuid) ?? this.#originals(binding);
        if (active?.kind === "block") return active;
      }
      const pinned = this.#read(binding.revisionId);
      return pinned?.kind === "block" && pinned.uuid === binding.uuid ? pinned : null;
    };
  }

  get #context(): CombineContext {
    return {
      resolveBlock: this.#resolver() as NonNullable<CombineContext["resolveBlock"]>,
      dataset: (definition) =>
        definition.dataset === undefined ? null : (this.#pinnedDataset(definition.dataset.revisionId) as DatasetDefinition | null),
    };
  }

  #pinnedDataset(revisionId: string): VersionedDefinition | null {
    return [...this.#active.values()].find((entry) => entry.revisionId === revisionId) ?? this.#read(revisionId);
  }

  #portable(id: string): string {
    return this.localized.portableOf.get(id) ?? id;
  }

  #pick(proposal: Proposal, lead: Lead): BundleSide | null {
    const print = printOf(proposal.context, proposal.current, proposal.incoming);
    const wanted = this.answers.picks[proposal.key];
    const valid = wanted !== undefined && wanted.print === print && proposal[wanted.side].problem === null;
    this.#present(proposal, lead, print, valid ? wanted.side : null);
    return valid ? wanted.side : null;
  }

  #present(proposal: Proposal, lead: Lead, print: string, picked: BundleSide | null): void {
    if (picked === null) this.ready = false;
    this.decisions.push({ ...proposal, print, kind: lead.item.kind, name: lead.incoming.name, picked });
  }

  #settle(lead: Lead): void {
    const { item } = lead;
    const copy = this.copied.get(this.#portable(lead.incoming.uuid));
    if (copy !== undefined) this.decisions.push(copy);

    if (item.outcome === "identity-conflict") return this.#settleIdentity(lead);
    if (!lead.published) return;

    const incoming = this.#standingIn(lead.incoming);
    const local = item.localRevisionId === null ? null : (this.store.readRevision(item.localRevisionId) as VersionedDefinition | null);
    const archived = item.localUuid !== null && this.store.getCase(item.localUuid)?.archived === true;
    const settled = item.outcome === "unchanged" || item.outcome === "older";

    if (archived) {
      if (settled || this.#kept.has(this.#portable(item.revisionId))) {
        this.archivedHere += 1;
        return;
      }
      if (this.#unarchives(lead, local!) !== "incoming") return;
    }
    if (item.outcome === "unchanged") {
      this.unchanged[item.kind] += 1;
      return;
    }
    if (item.outcome === "older") {
      this.newerHere += 1;
      return;
    }

    const unarchive = archived ? item.localUuid : null;
    if (local === null) return this.#settleNew(lead, incoming);
    if (item.outcome === "update") return this.#settleUpdate(lead, local, incoming, unarchive);
    this.#settleDivergence(lead, local, incoming, unarchive);
  }

  #standingIn(definition: VersionedDefinition): VersionedDefinition {
    return this.#standIns.size === 0 ? definition : translated(definition, { ids: this.#standIns, businessIds: new Map() });
  }

  #arriving(lead: Lead, incoming: VersionedDefinition): Publication {
    const rewritten = contentOf(incoming) !== contentOf(lead.incoming);
    return {
      definition: rewritten
        ? { ...incoming, revisionId: derivedId(this.session.id, "rewritten", lead.incoming.revisionId) }
        : incoming,
      parents: rewritten ? [lead.incoming.revisionId] : this.#parentsOf(lead.incoming.revisionId),
      activate: true,
      authoredHere: false,
    };
  }

  #parentsOf(revisionId: string): readonly string[] | null {
    const known = this.store.lineage(revisionId)?.parentRevisionIds;
    if (known != null) return known;
    const declared = (this.localized.graph.history ?? []) as readonly HistoryRecord[];
    return declared.find((record) => record.revisionId === revisionId)?.parentRevisionIds ?? null;
  }

  #record(lead: Lead, outcome: Settlement["outcome"], publish: readonly Publication[], unarchive: string | null = null): void {
    const active = publish.findLast((entry) => entry.activate)?.definition;
    if (active !== undefined) this.#active.set(active.uuid, active);
    this.settlements.push({
      name: lead.incoming.name,
      outcome,
      publish,
      unarchive,
      group: outcome === "added" ? (this.localized.graph.groups?.get(lead.item.revisionId) ?? null) : null,
    });
  }

  #settleNew(lead: Lead, incoming: VersionedDefinition): void {
    const problem = this.#problemWith(incoming, lead, null);
    if (problem !== null) {
      this.#pick({
        key: `new:${this.#portable(lead.incoming.uuid)}`,
        context: `This ${THING[lead.item.kind]} is new, but it cannot run with the choices so far.`,
        current: { lines: [], action: "Leave it out", summary: "Not imported", problem: null },
        incoming: { lines: plainLines(incoming), action: "Add it", summary: "Added", problem },
      }, lead);
      return;
    }
    this.#announce(lead, "added", [], null, false);
    this.#record(lead, "added", [this.#arriving(lead, incoming)]);
  }

  #settleUpdate(lead: Lead, local: VersionedDefinition, incoming: VersionedDefinition, unarchive: string | null): void {
    const problem = this.#problemWith(incoming, lead, local);
    const details = this.#detailsOf(local, incoming);
    if (problem === null) {
      const { impact, following } = this.#impactOf(local, incoming);
      this.#announce(lead, "updated", details, impact, following > 0);
      this.#record(lead, "updated", [this.#arriving(lead, incoming)], unarchive);
      return;
    }
    const lines = compareLines(local, incoming);
    this.#choose(lead, {
      context: `The incoming version is newer, but it does not fit this project. ${this.#consequence(local)}`,
      alternatives: { current: local, incoming },
      lines,
      problems: { current: null, incoming: problem },
      incoming,
      local,
      unarchive,
    });
  }

  #settleDivergence(lead: Lead, local: VersionedDefinition, incoming: VersionedDefinition, unarchive: string | null): void {
    const [mine, theirs] = this.#alignedPins(local, incoming);
    const { sharedRevisions } = lead.item;
    const base = sharedRevisions.length === 1 && sharedRevisions[0]!.available ? this.#read(sharedRevisions[0]!.revisionId) : null;

    if (base === null) {
      this.needsEarlierBundle ||= sharedRevisions.length === 1;
      return this.#choose(lead, {
        context: `Atomy cannot see how these versions are related, so compare them as a whole. ${this.#consequence(local)}`,
        alternatives: { current: mine, incoming: theirs },
        lines: compareLines(mine, theirs),
        problems: { current: null, incoming: this.#problemWith(theirs, lead, local) },
        incoming,
        local,
        unarchive,
      });
    }

    const combined = combineRevisions(base, mine, theirs, {}, this.#context);
    const conflicts = combined.changes.filter((change) => change.conflict);
    const problem = combined.problems[0] ?? this.#problemWith(combined.definition, lead, local);
    if (conflicts.length === 0 && problem === null) {
      const { impact, following } = this.#impactOf(local, combined.definition);
      this.#announce(lead, "combined", [...this.#detailsOf(local, combined.definition), ...combined.notices], impact, following > 0);
      this.#record(lead, "combined", this.#merged(lead, local, incoming, combined.definition), unarchive);
      return;
    }

    const towards = (side: Side) => this.#combinedTowards(side, base, [mine, theirs], lead, local);
    const sides = { mine: towards("mine"), theirs: towards("theirs") };
    const separable = conflicts.length > 0 && (sides.mine.problem === null || sides.theirs.problem === null);
    const alternatives = separable
      ? { current: sides.mine.definition, incoming: sides.theirs.definition }
      : { current: mine, incoming: theirs };
    const safe = combined.changes.length - conflicts.length;
    this.#choose(lead, {
      context: [
        this.#consequence(local),
        separable && safe > 0 ? "Both versions keep the other changes, which do not conflict." : "",
        separable ? "Choose which version of the highlighted lines to use." : "These edits cannot be combined, so choose one version.",
      ].filter((part) => part !== "").join(" "),
      alternatives,
      lines: compareLines(alternatives.current, alternatives.incoming),
      problems: separable
        ? { current: sides.mine.problem, incoming: sides.theirs.problem }
        : { current: null, incoming: this.#problemWith(theirs, lead, local) },
      incoming,
      local,
      unarchive,
    });
  }

  #combinedTowards(
    side: Side,
    base: VersionedDefinition,
    [mine, theirs]: readonly [VersionedDefinition, VersionedDefinition],
    lead: Lead,
    local: VersionedDefinition,
  ) {
    const decisions: Record<string, CombineDecisions[string]> = {};
    let result = combineRevisions(base, mine, theirs, decisions, this.#context);
    while (result.unresolved.length > 0) {
      for (const key of result.unresolved) decisions[key] = { side };
      result = combineRevisions(base, mine, theirs, decisions, this.#context);
    }
    return { definition: result.definition, problem: result.problems[0] ?? this.#problemWith(result.definition, lead, local) };
  }

  #choose(lead: Lead, choice: {
    readonly context: string;
    readonly alternatives: Readonly<Record<BundleSide, VersionedDefinition>>;
    readonly lines: ReturnType<typeof compareLines>;
    readonly problems: Readonly<Record<BundleSide, string | null>>;
    readonly incoming: VersionedDefinition;
    readonly local: VersionedDefinition;
    readonly unarchive: string | null;
  }): void {
    const { alternatives, lines, problems, local } = choice;
    const alternative = (side: BundleSide): BundleAlternative => ({
      lines: lines[side],
      action: side === "current" ? "Keep current" : "Use incoming",
      summary: [firstChange(lines[side]), this.#outcomeFor(side, local, alternatives[side])].filter((part) => part !== "").join("\n"),
      problem: problems[side],
    });
    const side = this.#pick({
      key: `choose:${this.#portable(lead.incoming.uuid)}`,
      context: `${local.kind === "case" ? `${local.id} · ` : ""}${choice.context.trim()}`,
      current: alternative("current"),
      incoming: alternative("incoming"),
    }, lead);
    const chosen = alternatives[side ?? "current"];
    this.#record(
      lead,
      readsTheSame(local, chosen) ? "kept" : readsTheSame(choice.incoming, chosen) ? "updated" : "combined",
      this.#merged(lead, local, choice.incoming, chosen),
      choice.unarchive,
    );
  }

  #merged(lead: Lead, local: VersionedDefinition, incoming: VersionedDefinition, content: VersionedDefinition): readonly Publication[] {
    const arriving = { ...this.#arriving(lead, incoming), activate: false };
    const merged = { ...content, revisionId: derivedId(this.session.id, "merged", lead.incoming.revisionId) } as VersionedDefinition;
    if (merged.kind === "dataset") {
      this.#datasetPins.set(local.revisionId, merged.revisionId);
      this.#datasetPins.set(lead.incoming.revisionId, merged.revisionId);
    }
    return [arriving, {
      definition: merged,
      parents: [local.revisionId, arriving.definition.revisionId],
      activate: true,
      authoredHere: contentOf(content) === contentOf(local) && !this.store.isImportedRevision(local.revisionId),
    }];
  }

  #alignedPins(local: VersionedDefinition, incoming: VersionedDefinition): readonly [VersionedDefinition, VersionedDefinition] {
    if (local.kind !== "case" || incoming.kind !== "case") return [local, incoming];
    const mine = this.#datasetPins.get(local.dataset?.revisionId ?? "");
    const theirs = this.#datasetPins.get(incoming.dataset?.revisionId ?? "");
    if (mine === undefined || mine !== theirs) return [local, incoming];
    const repinned = (definition: CaseDefinition): CaseDefinition =>
      ({ ...definition, dataset: { ...definition.dataset!, revisionId: mine } });
    return [repinned(local), repinned(incoming)];
  }

  #unarchives(lead: Lead, local: VersionedDefinition): BundleSide | null {
    const lines = compareLines(local, lead.incoming);
    const deleted = lead.item.kind === "block";
    const side = this.#pick({
      key: `archived:${this.#portable(lead.incoming.uuid)}`,
      context: deleted
        ? "You deleted this block, and it has changed in the bundle."
        : `This ${THING[lead.item.kind]} is archived here and has changed in the bundle.`,
      current: {
        lines: lines.current,
        action: deleted ? "Keep it deleted" : "Keep it archived",
        summary: deleted ? "Stays deleted" : "Stays archived",
        problem: null,
      },
      incoming: {
        lines: lines.incoming,
        action: "Bring it back and compare",
        summary: deleted ? "Brought back" : "Brought back from the archive",
        problem: null,
      },
    }, lead);
    if (side === "current") {
      this.archivedHere += 1;
      this.remembered.push({ portableId: this.#portable(lead.item.revisionId), localId: lead.item.localUuid!, kind: "kept" });
    }
    return side;
  }

  #settleIdentity(lead: Lead): void {
    const { item, incoming } = lead;
    const portableRevision = this.#portable(item.revisionId);
    const remembered = this.#kept.has(portableRevision);
    const proposal = identityProposal(this.store, this.workspaceId, lead, this.#portable(incoming.uuid), this.leads);
    const settled = remembered && proposal.current.problem === null;
    this.#standFor(lead);
    if (!settled && this.#pick(proposal, lead) !== "current") return;
    this.keptSeparate += 1;
    if (!settled) {
      this.remembered.push({ portableId: portableRevision, localId: item.localUuid ?? incoming.uuid, kind: "kept" });
    }
  }

  #standFor(lead: Lead): void {
    const { item, incoming } = lead;
    if (incoming.kind !== "block" || item.localUuid === null || item.localRevisionId === null) return;
    if (this.store.getCase(item.localUuid)?.kind !== "block") return;
    this.#standIns.set(incoming.uuid, item.localUuid);
    for (const definition of versioned(this.localized.graph)) {
      if (definition.uuid === incoming.uuid) this.#standIns.set(definition.revisionId, item.localRevisionId);
    }
  }

  #problemWith(candidate: VersionedDefinition, lead: Lead, local: VersionedDefinition | null): string | null {
    if (candidate.kind === "case") {
      const problem = expansionProblem(candidate, this.#resolver());
      const already =
        (lead.incoming.kind === "case" && expansionProblem(lead.incoming, this.#originals) !== null) ||
        (local?.kind === "case" && expansionProblem(local, this.store.blockResolver()) !== null);
      return already ? null : problem;
    }
    if (candidate.kind === "dataset") return null;
    const before = this.#resolver();
    const after = this.#resolver(candidate);
    const breaks = (definition: CaseDefinition): string | null =>
      expansionProblem(definition, before) === null ? expansionProblem(definition, after) : null;
    const broken = this.#localCases.flatMap((definition) => {
      if (blockUses(definition, candidate.uuid, before).every((use) => !use.follows)) return [];
      const reason = breaks(definition);
      if (reason === null) return [];
      const arriving = this.#incomingCases.get(definition.uuid);
      return arriving !== undefined && expansionProblem(arriving, after) === null ? [] : [{ name: definition.name, reason }];
    });
    return broken.length === 0
      ? null
      : `${namesOf(broken)} would stop working with this version. ${broken[0]!.reason.replace(/ — at .*$/, "")}.`;
  }

  #uses(uuid: string): { readonly following: number; readonly pinned: number } {
    const resolve = this.#resolver();
    const uses = this.#localCases.map((definition) => blockUses(definition, uuid, resolve)).filter((entries) => entries.length > 0);
    const following = uses.filter((entries) => entries.some((entry) => entry.follows)).length;
    return { following, pinned: uses.length - following };
  }

  #impactOf(local: VersionedDefinition, candidate: VersionedDefinition): { readonly impact: string | null; readonly following: number } {
    if (candidate.kind !== "block") return { impact: null, following: 0 };
    const { following, pinned } = this.#uses(local.uuid);
    if (following === 0) return { impact: null, following };
    this.highlights.push(`${counted(following, "case follows", "cases follow")} ${local.name}.`);
    return {
      following,
      impact: `${counted(following, "case", "cases")} will use the new ${candidate.name} steps.${pinnedWords(pinned)}`,
    };
  }

  #consequence(local: VersionedDefinition): string {
    if (local.kind !== "block") return "";
    const { following, pinned } = this.#uses(local.uuid);
    if (following === 0) return `No case follows ${local.name}.${pinnedWords(pinned)}`;
    this.highlights.push(`${counted(following, "case follows", "cases follow")} ${local.name}.`);
    return `${counted(following, "case follows", "cases follow")} ${local.name}. Your choice applies to ${
      following === 1 ? "it" : "all of them"}.${pinnedWords(pinned)}`;
  }

  #outcomeFor(side: BundleSide, local: VersionedDefinition, chosen: VersionedDefinition): string {
    if (local.kind !== "block") return "";
    const { following } = this.#uses(local.uuid);
    if (following === 0) return "";
    return side === "current"
      ? `${counted(following, "case keeps", "cases keep")} the current ${chosen.name} steps.`
      : `${counted(following, "case", "cases")} will use the incoming ${chosen.name} steps.`;
  }

  #detailsOf(local: VersionedDefinition, result: VersionedDefinition): readonly string[] {
    const changed = compareLines(local, result).incoming.filter((line) => line.changed).map((line) => line.text);
    const shown = changed.slice(0, 6);
    return changed.length > shown.length ? [...shown, `${counted(changed.length - shown.length, "more change")}`] : shown;
  }

  #announce(lead: Lead, effect: BundleChange["effect"], details: readonly string[], impact: string | null, needsAcceptance: boolean): void {
    const { incoming, item } = lead;
    const key = this.#portable(incoming.uuid);
    if (needsAcceptance && !this.answers.accepted.includes(key)) this.ready = false;
    if (item.localUuid !== null && this.store.readDraft(item.localUuid) !== null) {
      this.notes.push(`Your unsaved edits to ${incoming.name} are kept.`);
    }
    this.changes.push({ key, kind: item.kind, id: incoming.id, name: incoming.name, effect, details, impact, needsAcceptance });
  }
}

function pinnedWords(pinned: number): string {
  return pinned === 0 ? "" : ` ${counted(pinned, "pinned case stays on its", "pinned cases stay on their")} saved version.`;
}

function identityProposal(
  store: WorkspaceStore,
  workspaceId: string,
  lead: Lead,
  portableUuid: string,
  leads: readonly Lead[],
): Proposal {
  const { item, incoming } = lead;
  const thing = THING[item.kind];
  const local = item.localRevisionId === null ? null : (store.readRevision(item.localRevisionId) as VersionedDefinition | null);
  const users = leads.filter((entry) =>
    blockReferences(entry.incoming).some((reference) => reference.uuid === incoming.uuid) ||
    (entry.incoming.kind === "case" && entry.incoming.dataset?.uuid === incoming.uuid));
  const following = users.filter((entry) =>
    blockReferences(entry.incoming).every((reference) => reference.uuid !== incoming.uuid || followsLatest(reference)) &&
    incoming.kind === "block");
  const usable = users.length === 0 || (following.length === users.length && local?.kind === "block");
  const sameKind = local !== null && local.kind === incoming.kind;
  const lines = sameKind ? compareLines(local, incoming) : { current: [], incoming: plainLines(incoming) };
  const using = users.map((entry) => ({ name: entry.incoming.name }));
  return {
    key: `identity:${portableUuid}`,
    context: local === null
      ? `${incoming.id} is already used by something else in this project or this bundle.`
      : `${incoming.id} means a different ${thing} in this project: ${local.name}.`,
    current: {
      lines: lines.current,
      action: "Keep current",
      summary: users.length === 0 ? "The incoming one is left out" : `${namesOf(using)} will use the current ${thing}`,
      problem: usable ? null : `${namesOf(using)} ${users.length === 1 ? "needs" : "need"} the incoming ${thing}, so it has to be added.`,
    },
    incoming: {
      lines: lines.incoming,
      action: "Add as a separate copy",
      summary: `Added as ${store.freeTcid(workspaceId, incoming.id)}`,
      problem: null,
    },
  };
}

function missingImages(store: WorkspaceStore, graph: GraphPackage, vault: AssetVault | undefined): readonly string[] {
  const supplied = new Map(graph.assets.map((asset) => [asset.assetId, asset.bytes]));
  return [...new Set(versioned(graph).flatMap((definition) =>
    stepsIn(definition).flatMap((step) => {
      const baseline = step.screenshot?.baseline;
      if (baseline === undefined || store.readRevision(definition.revisionId) !== null) return [];
      const bytes = supplied.get(baseline.assetId) ?? vault?.read(baseline.assetId) ?? null;
      const intact = bytes !== null && createHash("sha256").update(bytes).digest("hex") === baseline.sha256;
      return intact ? [] : [definition.name];
    }),
  ))];
}

function copiesChosen(
  store: WorkspaceStore,
  workspaceId: string,
  session: BundleSession,
  answers: BundleAnswers,
  unarchived: ReadonlySet<string>,
) {
  const plain = localize(store, workspaceId, session.graph);
  const items = comparedItems(store, workspaceId, plain.graph, session.supplied, unarchived);
  const leads = leadsOf(plain.graph, items);
  const taken = new Set(leads.map((lead) => lead.incoming.id));
  const copies = new Map<string, string>();
  const decisions = new Map<string, BundleDecision>();
  for (const lead of leads) {
    if (lead.item.outcome !== "identity-conflict") continue;
    const portableUuid = plain.portableOf.get(lead.incoming.uuid) ?? lead.incoming.uuid;
    const proposal = identityProposal(store, workspaceId, lead, portableUuid, leads);
    const print = printOf(proposal.context, proposal.current, proposal.incoming);
    const wanted = answers.picks[proposal.key];
    if (wanted?.side !== "incoming" || wanted.print !== print) continue;
    let copyId = store.freeTcid(workspaceId, lead.incoming.id);
    for (let suffix = 2; taken.has(copyId) || store.findByTcid(workspaceId, copyId) !== null; suffix += 1) {
      copyId = `${lead.incoming.id}-${suffix}`;
    }
    taken.add(copyId);
    copies.set(portableUuid, copyId);
    const incoming = { ...proposal.incoming, summary: `Added as ${copyId}` };
    decisions.set(portableUuid, { ...proposal, incoming, print, kind: lead.item.kind, name: lead.incoming.name, picked: "incoming" });
  }
  return { copies, decisions, plain, items };
}

export function evaluateBundle(
  store: WorkspaceStore,
  workspaceId: string,
  session: BundleSession,
  answers: BundleAnswers = NO_ANSWERS,
  vault?: AssetVault,
): Evaluation {
  const archived = new Set(
    (["case", "block", "dataset"] as const).flatMap((kind) =>
      store.listCases(workspaceId, { kind, includeArchived: true }).filter((row) => row.archived).map((row) => row.uuid)),
  );
  const chosen = copiesChosen(store, workspaceId, session, answers, archived);
  const localized = chosen.copies.size === 0 ? chosen.plain : localize(store, workspaceId, session.graph, chosen.copies);
  const items = chosen.copies.size === 0
    ? chosen.items
    : comparedItems(store, workspaceId, localized.graph, session.supplied, archived);
  const evaluator = new Evaluator(
    store, workspaceId, session, localized, leadsOf(localized.graph, items), answers, chosen.decisions,
  );
  evaluator.run();

  const carried = new Map(versioned(localized.graph).map((definition) => [definition.revisionId, definition]));
  const lost = missingImages(store, localized.graph, vault);
  return {
    review: {
      id: session.id,
      fileName: session.fileName,
      environments: incomingEnvironments(store, workspaceId, session.graph),
      basis: projectBasis(store, workspaceId),
      unchanged: evaluator.unchanged,
      newerHere: evaluator.newerHere,
      archivedHere: evaluator.archivedHere,
      keptSeparate: evaluator.keptSeparate,
      changes: evaluator.changes,
      decisions: evaluator.decisions,
      highlights: [...new Set(evaluator.highlights)],
      notes: [...session.notes, ...evaluator.notes],
      needsEarlierBundle: evaluator.needsEarlierBundle || lost.length > 0,
      missingImages: lost,
      ready: evaluator.ready && lost.length === 0,
    },
    settlements: evaluator.settlements,
    carried,
    records: validateRevisionBundle(
      { snapshots: [...carried.values()], ...(localized.graph.history === undefined ? {} : { history: localized.graph.history }) },
      store.localRevisions(),
    ).records,
    remembered: [...localized.remembered, ...evaluator.remembered],
  };
}

export function reviewBundle(...input: Parameters<typeof evaluateBundle>): BundleReview {
  return evaluateBundle(...input).review;
}
