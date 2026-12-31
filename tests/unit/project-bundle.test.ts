import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import JSZip from "jszip";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AssetVault,
  bundleContents,
  evaluateBundle,
  importBundle,
  openBundle,
  readBundleFile,
  reviewBundle,
  StaleImport,
  supplyEarlier,
  WorkspaceStore,
  writeProjectBundle,
  writeRunWorkbook,
  type BundleSession,
  type StoredRun,
} from "@atomy/backend";
import { useEnvironment } from "../support/environments.js";
import { freezePlan } from "@atomy/core";
import type { BundleAnswers, BundleReview, BundleSide, CaseDefinition, Step } from "@atomy/core";

const IMAGE = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
const IMAGE_SHA = createHash("sha256").update(IMAGE).digest("hex");

let root: string;
let made = 0;

class Project {
  readonly store: WorkspaceStore;
  readonly id: string;
  readonly vault: AssetVault;

  constructor(name: string, beside?: Project) {
    made += 1;
    this.store = beside?.store ?? new WorkspaceStore(join(root, `${made}.sqlite`));
    this.vault = beside?.vault ?? new AssetVault(join(root, `${made}-images`));
    this.id = this.store.createWorkspace(name).id;
  }

  get source() {
    return { store: this.store, workspaceId: this.id, assets: { readAsset: (id: string) => this.vault.read(id) }, secrets: ["sup3r-secret"] };
  }

  export(): Promise<{ readonly name: string; readonly bytes: Buffer }> {
    return writeProjectBundle(this.source, bundleContents(this.source).basis);
  }

  async open(bytes: Buffer): Promise<BundleSession> {
    return openBundle(this.store, this.id, { fileName: "Shared.atomy", ...(await readBundleFile(bytes)) });
  }

  review(session: BundleSession, answers?: BundleAnswers): BundleReview {
    return reviewBundle(this.store, this.id, session, answers, this.vault);
  }

  import(session: BundleSession, answers: BundleAnswers = { picks: {}, accepted: [] }) {
    return importBundle(this.store, this.id, session, answers, this.review(session, answers).basis, this.vault);
  }

  async receive(from: Project, choose: Readonly<Record<string, BundleSide>> = {}) {
    const session = await this.open((await from.export()).bytes);
    return this.import(session, this.answer(session, choose));
  }

  answer(session: BundleSession, choose: Readonly<Record<string, BundleSide>> = {}): BundleAnswers {
    let answers: BundleAnswers = { picks: {}, accepted: [] };
    for (let round = 0; round < 3; round += 1) {
      const review = this.review(session, answers);
      const picks = Object.fromEntries(
        review.decisions.flatMap((decision) => {
          const side = choose[decision.name];
          return side === undefined ? [] : [[decision.key, { side, print: decision.print }] as const];
        }),
      );
      answers = { picks, accepted: review.changes.filter((change) => change.needsAcceptance).map((change) => change.key) };
    }
    return answers;
  }

  block(id: string, name: string, steps: readonly Step[]): string {
    const uuid = this.store.createBlock(this.id, id, name);
    this.store.saveBlock(uuid, { schemaVersion: 2, kind: "block", uuid, id, name, revisionId: randomUUID(), inputs: [], steps: [...steps] });
    return uuid;
  }

  case(id: string, name: string, steps: readonly Step[], more: Partial<CaseDefinition> = {}): string {
    const uuid = this.store.createCase(this.id, id, name);
    this.store.saveSnapshot(uuid, {
      schemaVersion: 2, kind: "case", uuid, id, name, revisionId: randomUUID(),
      sections: [{ id: "main", name: "Main", steps: [...steps] }], ...more,
    });
    return uuid;
  }

  editCase(uuid: string, steps: readonly Step[], more: Partial<CaseDefinition> = {}): string {
    const current = this.store.readActive(uuid)!;
    return this.store.saveSnapshot(uuid, { ...current, ...more, sections: [{ ...current.sections[0]!, steps: [...steps] }] }).revisionId;
  }

  editBlock(uuid: string, steps: readonly Step[]): string {
    return this.store.saveBlock(uuid, { ...this.store.readActiveBlock(uuid)!, steps: [...steps] }).revisionId;
  }

  named(name: string, kind: "case" | "block" | "dataset" = "case") {
    return this.store.listCases(this.id, { kind }).find((row) => row.name === name)!;
  }

  steps(name: string): readonly string[] {
    return this.store.readActive(this.named(name).uuid)!.sections.flatMap((section) => section.steps.map((step) => step.target?.name ?? step.value ?? step.id));
  }

  groups(): Readonly<Record<string, string>> {
    return Object.fromEntries(this.store.collectionCases(this.id).map((member) => [this.store.getCase(member.uuid)!.name, member.groupName]));
  }
}

const sees = (id: string, name = id): Step =>
  ({ id, kind: "assert", enabled: true, property: "visibility", operator: "visible", target: { role: "heading", name } });

const goes = (id: string, value: string): Step => ({ id, kind: "action", enabled: true, action: "goto", value });

function uses(project: Project, block: string, follow: "latest" | "pinned" = "latest", id = "use"): Step {
  const { revisionId, id: name } = project.store.readActiveBlock(block)!;
  return { id, kind: "block", enabled: true, occurrenceId: id, blockRef: { uuid: block, revisionId, id: name, follow } };
}

const failedRun = (caseUuid: string, revisionId: string, environmentId: string): StoredRun => ({
  runId: randomUUID(), caseUuid, revisionId, environmentId, tcid: "A-1", caseName: "Orders", environmentLabel: "Local", baseUrl: "http://private.test",
  startedAt: "2026-01-01T00:00:00.000Z", durationMs: 1, outcome: "failed", reason: "private reason", stale: false, datasetRowId: null,
  profile: null, browser: null, blockPins: [], steps: [],
});

const titles = (review: BundleReview): readonly string[] => review.decisions.map((decision) => decision.name);
const effects = (review: BundleReview): readonly string[] => review.changes.map((change) => `${change.effect} ${change.name}`);

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "atomy-bundle-"));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("exporting a whole project", () => {
  it("carries saved active cases, nested and standalone blocks, exact pins and only the tables and images they need", async () => {
    const mine = new Project("Practice team");
    mine.vault.stage("shot", IMAGE, IMAGE_SHA);
    mine.vault.commitStaged();
    const inner = mine.block("BLK-IN", "Enter credentials", [sees("in")]);
    const outer = mine.block("BLK-OUT", "Sign in", [uses(mine, inner)]);
    const pinned = uses(mine, outer, "pinned", "pinned");
    mine.editBlock(outer, [uses(mine, inner), sees("welcome")]);
    mine.block("BLK-ALONE", "Standalone", [sees("alone")]);
    const table = (id: string, name: string) => {
      const uuid = mine.store.createDataset(mine.id, id, name);
      const { revisionId } = mine.store.saveDataset(uuid, {
        schemaVersion: 1, kind: "dataset", uuid, id, name, revisionId: randomUUID(),
        columns: [{ name: "name", type: "text", required: true }], rows: [{ id: "ada", values: { name: "Ada Fairweather" } }],
      });
      return { uuid, revisionId };
    };
    const used = table("DATA-USED", "Customers");
    table("DATA-IDLE", "Unused rows");
    mine.case("CUST-1", "Customer search", [
      goes("open", "https://practice.test/customers"),
      uses(mine, outer),
      pinned,
      { ...sees("table"), screenshot: { area: "viewport", caption: "list", baseline: { assetId: "shot", sha256: IMAGE_SHA, approved: true } } } as Step,
    ], { dataset: { uuid: used.uuid, revisionId: used.revisionId, id: "DATA-USED", rows: ["ada"] } });
    const old = mine.case("CUST-2", "Archived case", [sees("old")]);
    mine.store.setArchived(old, true);
    mine.store.createCase(mine.id, "CUST-3", "Never saved");
    mine.store.saveDraft(mine.named("Customer search").uuid, "{}", mine.store.readActive(mine.named("Customer search").uuid)!.revisionId);

    const contents = bundleContents(mine.source);
    expect(contents.cases.map((entry) => entry.name)).toEqual(["Customer search"]);
    expect(contents.blocks.map((entry) => entry.name).sort()).toEqual(["Enter credentials", "Sign in", "Standalone"]);
    expect(contents.sites).toEqual(["https://practice.test"]);
    expect(contents.testData).toContainEqual({ name: "Customers", rows: ["Ada Fairweather"] });
    expect(contents.testData.map((entry) => entry.name)).not.toContain("Unused rows");
    expect(contents.excluded.join(" ")).toMatch(/Never saved has never been saved.*|Customer search has unsaved edits/);

    const { name, bytes } = await mine.export();
    expect(name).toBe("Practice team.atomy");
    const text = await Promise.all(Object.values((await JSZip.loadAsync(bytes)).files).filter((file) => !file.dir).map((file) => file.async("string")));
    expect(text.join("\n")).not.toMatch(/Practice team|Never saved|Archived case|Unused rows/);

    const theirs = new Project("Recipient");
    await theirs.receive(mine);
    expect(theirs.store.readActive(mine.named("Customer search").uuid)).toEqual(mine.store.readActive(mine.named("Customer search").uuid));
    expect(theirs.store.readBlockRevision(pinned.blockRef!.revisionId)).toEqual(mine.store.readBlockRevision(pinned.blockRef!.revisionId));
    expect(theirs.store.readActiveBlock(outer)!.steps).toHaveLength(2);
    expect(theirs.named("Standalone", "block")).toBeDefined();
    expect(theirs.store.listCases(theirs.id, { kind: "dataset" }).map((row) => row.name)).toEqual(["Customers"]);
    expect(theirs.vault.read("shot")).toEqual(IMAGE);
  });

  it("does not change when a case has been run", async () => {
    const mine = new Project("Mine");
    const uuid = mine.case("A-1", "Orders", [sees("orders")]);
    const names = async () => Object.keys((await JSZip.loadAsync((await mine.export()).bytes)).files).sort();
    useEnvironment(mine.store, mine.id);
    const before = await names();
    const { revisionId } = mine.store.readActive(uuid)!;
    mine.store.recordRun(failedRun(uuid, revisionId, useEnvironment(mine.store, mine.id)));
    expect(await names()).toEqual(before);
    const text = await Promise.all(Object.values((await JSZip.loadAsync((await mine.export()).bytes)).files).filter((file) => !file.dir).map((file) => file.async("string")));
    expect(text.join("\n")).not.toMatch(/private/);
  });

  it("refuses private values, missing images, an old preview and an empty project", async () => {
    const mine = new Project("Mine");
    await expect(mine.export()).rejects.toThrow("Save a case or block");
    const uuid = mine.case("A-1", "Orders", [goes("open", "https://practice.test/?key=sup3r-secret")]);
    expect(bundleContents(mine.source).problems).not.toEqual([]);
    await expect(mine.export()).rejects.toThrow();
    mine.editCase(uuid, [{ ...sees("table"), screenshot: { area: "viewport", caption: "list", baseline: { assetId: "gone", sha256: IMAGE_SHA, approved: true } } } as Step]);
    expect(bundleContents(mine.source).problems.join(" ")).toMatch(/image/);
    await expect(mine.export()).rejects.toThrow(/image/);
    mine.editCase(uuid, [sees("orders")]);
    const { basis } = bundleContents(mine.source);
    mine.editCase(uuid, [sees("orders"), sees("more")]);
    await expect(writeProjectBundle(mine.source, basis)).rejects.toThrow("changed since");
  });
});

describe("opening a file", () => {
  it("rejects a results spreadsheet, other files and a damaged or tampered bundle", async () => {
    const mine = new Project("Mine");
    const uuid = mine.case("A-1", "Orders", [sees("orders")]);
    const definition = mine.store.readActive(uuid)!;
    const results = await writeRunWorkbook({
      definition, groupName: "Ungrouped", revisionNumber: 1, runs: [failedRun(uuid, definition.revisionId)], resolveBlock: () => null, dataset: null,
    });
    await expect(readBundleFile(results)).rejects.toThrow("spreadsheet, not a project bundle");
    await expect(readBundleFile(Buffer.from("hello"))).rejects.toThrow("not an Atomy project bundle");
    await expect(readBundleFile(await new JSZip().file("a.txt", "a").generateAsync({ type: "nodebuffer" }))).rejects.toThrow("not an Atomy project bundle");

    const { bytes } = await mine.export();
    await expect(readBundleFile(bytes.subarray(0, bytes.length / 2))).rejects.toThrow();
    const changed = async (edit: (archive: JSZip, path: string) => Promise<void>) => {
      const archive = await JSZip.loadAsync(bytes);
      await edit(archive, Object.keys(archive.files).find((path) => path.startsWith("cases/"))!);
      return archive.generateAsync({ type: "nodebuffer" });
    };
    await expect(readBundleFile(await changed(async (archive, path) => void archive.file(path, `${await archive.file(path)!.async("string")}\n`)))).rejects.toThrow();
    await expect(readBundleFile(await changed(async (archive) => void archive.file("cases/../../escape.yaml", "x")))).rejects.toThrow();
    await expect(readBundleFile(await changed(async (archive, path) => void archive.remove(path)))).rejects.toThrow();
  });
});

describe("importing into another project", () => {
  let mine: Project;
  let theirs: Project;

  beforeEach(() => {
    mine = new Project("Mine");
    theirs = new Project("Theirs");
  });

  it("places new cases once and leaves local moves, order, names, suites and local cases alone", async () => {
    const orders = mine.case("A-1", "Orders", [sees("orders")]);
    mine.case("A-2", "Loose", [sees("loose")]);
    mine.store.moveCase(mine.id, orders, mine.store.createGroup(mine.id, "Accounts"));
    await theirs.receive(mine);
    expect(theirs.groups()).toEqual({ Orders: "Accounts", Loose: "Ungrouped" });

    const local = theirs.case("L-1", "Local only", [sees("local")]);
    theirs.store.moveCase(theirs.id, orders, theirs.store.createGroup(theirs.id, "My place"));
    const suite = theirs.store.createSuite(theirs.id, "S-1", "Personal");
    theirs.store.saveSuite(suite, { schemaVersion: 1, kind: "suite", uuid: suite, id: "S-1", name: "Personal", revisionId: randomUUID(), entries: [{ caseUuid: local, revisionId: theirs.store.readActive(local)!.revisionId, id: "L-1" }] });
    mine.editCase(orders, [sees("orders"), sees("total")]);
    mine.store.moveCase(mine.id, orders, mine.store.createGroup(mine.id, "Elsewhere"));
    const session = await theirs.open((await mine.export()).bytes);
    expect(theirs.review(session)).toMatchObject({ decisions: [], ready: true, unchanged: { case: 1 } });
    theirs.import(session);
    expect(theirs.groups()).toEqual({ Orders: "My place", Loose: "Ungrouped", "Local only": "Ungrouped" });
    expect(theirs.steps("Orders")).toEqual(["orders", "total"]);
    expect(theirs.store.listCases(theirs.id, { kind: "suite" }).map((row) => row.name)).toEqual(["Personal"]);
  });

  it("asks once when both sides move the same step, and keeps local case and group order", async () => {
    const orders = mine.case("A-1", "Orders", [sees("a"), sees("b"), sees("c"), sees("d")]);
    const second = mine.case("A-2", "Second", [sees("x")]);
    mine.store.moveCase(mine.id, orders, mine.store.createGroup(mine.id, "One"));
    mine.store.moveCase(mine.id, second, mine.store.createGroup(mine.id, "Two"));
    await theirs.receive(mine);
    const groups = theirs.store.listGroups(theirs.id);
    expect(groups.map((group) => group.name)).toEqual(["One", "Two"]);
    theirs.store.reorderGroups(theirs.id, groups.map((group) => group.id).reverse());
    mine.editCase(orders, [sees("b"), sees("c"), sees("a"), sees("d")]);
    theirs.editCase(orders, [sees("b"), sees("c"), sees("d"), sees("a")]);
    const session = await theirs.open((await mine.export()).bytes);
    expect(titles(theirs.review(session))).toEqual(["Orders"]);
    theirs.import(session, theirs.answer(session, { Orders: "incoming" }));
    expect(theirs.steps("Orders")).toEqual(["b", "c", "a", "d"]);
    expect(theirs.store.listGroups(theirs.id).map((group) => group.name)).toEqual(["Two", "One"]);
  });

  it("does nothing for its own file and never goes back to an older version", async () => {
    const orders = mine.case("A-1", "Orders", [sees("orders")]);
    const { bytes } = await mine.export();
    expect(mine.review(await mine.open(bytes))).toMatchObject({ changes: [], decisions: [], ready: true, unchanged: { case: 1 } });
    mine.editCase(orders, [sees("orders"), sees("newer")]);
    const session = await mine.open(bytes);
    expect(mine.review(session)).toMatchObject({ changes: [], decisions: [], ready: true, newerHere: 1 });
    mine.import(session);
    expect(mine.steps("Orders")).toEqual(["orders", "newer"]);
  });

  it("combines separate edits, asks about the same line, and records both parents", async () => {
    const orders = mine.case("A-1", "Orders", [sees("a"), sees("b"), sees("c")]);
    await theirs.receive(mine);
    const left = mine.editCase(orders, [sees("a", "a2"), sees("b"), sees("c")]);
    const right = theirs.editCase(orders, [sees("a"), sees("b"), sees("c", "c2")]);
    let session = await theirs.open((await mine.export()).bytes);
    expect(effects(theirs.review(session))).toEqual(["combined Orders"]);
    theirs.import(session);
    const merged = theirs.store.readActive(orders)!.revisionId;
    expect(theirs.steps("Orders")).toEqual(["a2", "b", "c2"]);
    expect([...theirs.store.lineage(merged)!.parentRevisionIds!].sort()).toEqual([left, right].sort());

    await mine.receive(theirs);
    mine.editCase(orders, [sees("a", "mine"), sees("b"), sees("c", "c2")]);
    theirs.editCase(orders, [sees("a", "theirs"), sees("b", "b2"), sees("c", "c2")]);
    session = await theirs.open((await mine.export()).bytes);
    const open = theirs.review(session);
    expect(titles(open)).toEqual(["Orders"]);
    expect(open.ready).toBe(false);
    expect(open.decisions[0]!.incoming.lines.filter((line) => line.changed)).toHaveLength(1);
    expect(() => theirs.import(session)).toThrow("Finish reviewing");
    theirs.import(session, theirs.answer(session, { Orders: "incoming" }));
    expect(theirs.steps("Orders")).toEqual(["mine", "b2", "c2"]);
    expect(theirs.review(await theirs.open((await mine.export()).bytes))).toMatchObject({ changes: [], decisions: [], ready: true });
    await mine.receive(theirs);
    expect(mine.steps("Orders")).toEqual(["mine", "b2", "c2"]);
  });

  it("remembers a decision to keep the current version", async () => {
    const orders = mine.case("A-1", "Orders", [sees("a")]);
    await theirs.receive(mine);
    mine.editCase(orders, [sees("a", "mine")]);
    theirs.editCase(orders, [sees("a", "theirs")]);
    await theirs.receive(mine, { Orders: "current" });
    expect(theirs.steps("Orders")).toEqual(["theirs"]);
    expect(theirs.review(await theirs.open((await mine.export()).bytes))).toMatchObject({ changes: [], decisions: [], ready: true });
    const back = await mine.open((await theirs.export()).bytes);
    expect(effects(mine.review(back))).toEqual(["updated Orders"]);
  });

  it("asks for an earlier bundle when the shared version is missing, and combines once it is supplied", async () => {
    const orders = mine.case("A-1", "Orders", [sees("a"), sees("b")]);
    const earlier = (await mine.export()).bytes;
    mine.editCase(orders, [sees("a", "a2"), sees("b")]);
    const baseRevision = (await readBundleFile(earlier)).graph.roots[0]!.revisionId;
    const session = await theirs.open((await mine.export()).bytes);
    theirs.import(session);
    theirs.editCase(orders, [sees("a", "a2"), sees("b", "b2")]);
    const branch = new Project("Branch");
    branch.import(await branch.open(earlier));
    branch.editCase(orders, [sees("a"), sees("b"), sees("c")]);
    expect(theirs.store.readRevision(baseRevision)).toBeNull();

    const unknown = await theirs.open((await branch.export()).bytes);
    expect(theirs.review(unknown)).toMatchObject({ needsEarlierBundle: true, ready: false });
    const supplied = supplyEarlier(unknown, (await readBundleFile(earlier)).graph);
    expect(theirs.review(supplied)).toMatchObject({ needsEarlierBundle: false, decisions: [], ready: true });
    theirs.import(supplied);
    expect(theirs.steps("Orders")).toEqual(["a2", "b2", "c"]);
  });

  it("refuses a stale review, undoes an interrupted import and accepts it once", async () => {
    const orders = mine.case("A-1", "Orders", [sees("a")]);
    await theirs.receive(mine);
    const incoming = mine.editCase(orders, [sees("a", "a2")]);
    const session = await theirs.open((await mine.export()).bytes);
    const { basis } = theirs.review(session);
    const none = { picks: {}, accepted: [] };
    theirs.store.saveDraft(orders, "{}", theirs.store.readActive(orders)!.revisionId);
    expect(() => importBundle(theirs.store, theirs.id, session, none, basis, theirs.vault)).toThrow(StaleImport);

    const active = theirs.store.readActive(orders)!.revisionId;
    const interrupted = vi.spyOn(theirs.store, "saveImportReceipt").mockImplementationOnce(() => { throw new Error("interrupted"); });
    expect(() => theirs.import(session)).toThrow("interrupted");
    expect(theirs.store.readActive(orders)!.revisionId).toBe(active);
    expect(theirs.store.readRevision(incoming)).toBeNull();
    interrupted.mockRestore();
    expect(theirs.review(session).notes.join(" ")).toContain("Your unsaved edits to Orders are kept.");
    const receipt = theirs.import(session);
    expect(theirs.import(session)).toEqual(receipt);
    expect(theirs.store.readActive(orders)!.revisionId).toBe(incoming);
    expect(theirs.store.readDraft(orders)).not.toBeNull();
  });

  it("asks before touching an archived case and remembers the answer", async () => {
    const orders = mine.case("A-1", "Orders", [sees("a")]);
    await theirs.receive(mine);
    theirs.store.setArchived(orders, true);
    expect(theirs.review(await theirs.open((await mine.export()).bytes))).toMatchObject({ decisions: [], archivedHere: 1, ready: true });
    mine.editCase(orders, [sees("a", "a2")]);
    await theirs.receive(mine, { Orders: "current" });
    expect(theirs.store.getCase(orders)!.archived).toBe(true);
    expect(theirs.review(await theirs.open((await mine.export()).bytes))).toMatchObject({ decisions: [], ready: true });
    mine.editCase(orders, [sees("a", "a3")]);
    await theirs.receive(mine, { Orders: "incoming" });
    expect(theirs.store.getCase(orders)!.archived).toBe(false);
    expect(theirs.steps("Orders")).toEqual(["a3"]);
  });

  it("carries where a block's saved value belongs and what kind it is", async () => {
    const id = `cred_${"a".repeat(32)}`;
    const reference = { id, role: "username", site: "https://login.example.test", field: "someone@example.test" } as const;
    useEnvironment(mine.store, mine.id, "https://app.example.test", { sites: [reference.site] });
    const project = mine.store.project(mine.id);
    project.saveValue({ handle: "local-handle", localName: "Tester", role: "username", field: reference.field });
    project.bindCredential(reference, "local-handle");
    const fill: Step = { id: "user", kind: "action", enabled: true, action: "fill", target: { label: reference.field }, value: `{credential: ${id}}` };
    const login = mine.block("BLK-LOGIN", "Login", [fill]);
    mine.case("C-1", "Sign in", [goes("open", "/"), uses(mine, login)]);
    expect(mine.store.readActiveBlock(login)!.credentials).toEqual([reference]);

    const exported = await mine.export();
    expect(bundleContents(mine.source).sites).toContain(reference.site);
    theirs.import(await theirs.open(exported.bytes));
    const here = theirs.store.readActiveBlock(theirs.named("Login", "block").uuid)!;
    expect(here.credentials).toEqual([reference]);
    expect(JSON.stringify(here)).not.toMatch(/local-handle|Tester/);
    expect(freezePlan(theirs.store.readActive(theirs.named("Sign in").uuid)!, {
      baseUrl: "https://app.example.test", resolveBlock: theirs.store.blockResolver(),
    }).credentialSites).toEqual({ [id]: reference.site });

    mine.editBlock(login, [sees("welcome")]);
    expect(mine.store.readActiveBlock(login)!.credentials).toBeUndefined();
  });

  it("leaves a deleted block out of the export, asks before bringing it back, and restores it when a case needs it", async () => {
    const login = mine.block("BLK-LOGIN", "Login", [sees("a")]);
    await theirs.receive(mine);
    const here = theirs.named("Login", "block").uuid;
    theirs.case("C-1", "Other", [sees("other")]);
    theirs.store.deleteBlock(here);
    expect(bundleContents(theirs.source).blocks).toEqual([]);

    mine.editBlock(login, [sees("a", "a2")]);
    const session = await theirs.open((await mine.export()).bytes);
    expect(theirs.review(session).decisions).toMatchObject([
      { name: "Login", context: "You deleted this block, and it has changed in the bundle.", current: { action: "Keep it deleted" } },
    ]);
    theirs.import(session, theirs.answer(session, { Login: "current" }));
    expect(theirs.store.getCase(here)!.archived).toBe(true);

    mine.case("C-2", "Orders", [uses(mine, login)]);
    await theirs.receive(mine);
    expect(theirs.store.getCase(here)!.archived).toBe(false);
  });

  it("binds ten cases to the login block here with one answer, and does not ask again", async () => {
    const login = mine.block("BLK-LOGIN", "Login", [sees("their-login")]);
    for (let index = 0; index < 10; index += 1) mine.case(`C-${index}`, `Case ${index}`, [uses(mine, login), sees(`check-${index}`)]);
    const own = theirs.block("BLK-LOGIN", "Our login", [sees("our-login")]);
    const session = await theirs.open((await mine.export()).bytes);
    expect(titles(theirs.review(session))).toEqual(["Login"]);
    theirs.import(session, theirs.answer(session, { Login: "current" }));
    for (let index = 0; index < 10; index += 1) {
      expect(theirs.store.readActive(theirs.named(`Case ${index}`).uuid)!.sections[0]!.steps[0]!.blockRef!.uuid).toBe(own);
    }
    expect(theirs.store.listCases(theirs.id, { kind: "block" }).map((row) => row.name)).toEqual(["Our login"]);
    expect(theirs.review(await theirs.open((await mine.export()).bytes))).toMatchObject({ changes: [], decisions: [], ready: true });
  });

  it("does not offer the block here when a case needs an exact version of the incoming one", async () => {
    const login = mine.block("BLK-LOGIN", "Login", [sees("their-login")]);
    mine.case("C-1", "Pinned", [uses(mine, login, "pinned")]);
    theirs.block("BLK-LOGIN", "Our login", [sees("our-login")]);
    const session = await theirs.open((await mine.export()).bytes);
    const { current } = theirs.review(session).decisions[0]!;
    expect(current.problem).toContain("Pinned needs the incoming block");
    theirs.import(session, theirs.answer(session, { Login: "incoming" }));
    expect(theirs.store.listCases(theirs.id, { kind: "block" })).toHaveLength(2);
    expect(theirs.review(await theirs.open((await mine.export()).bytes))).toMatchObject({ changes: [], decisions: [], ready: true });
  });

  it("asks when a shared block no longer fits the cases that follow it here", async () => {
    const login = mine.block("BLK-LOGIN", "Login", [sees("login")]);
    mine.case("C-1", "Follows", [uses(mine, login)]);
    await theirs.receive(mine);
    theirs.case("C-9", "Only here", [uses(theirs, login)]);
    const current = mine.store.readActiveBlock(login)!;
    mine.store.saveBlock(login, { ...current, inputs: [{ name: "username", type: "text", required: true }] });
    const session = await theirs.open((await mine.export()).bytes);
    const review = theirs.review(session);
    const decision = review.decisions.find((entry) => entry.name === "Login")!;
    expect(decision.incoming.problem).toContain("Only here");
    expect(decision.current.problem).toBeNull();
    theirs.import(session, theirs.answer(session, { Login: "current" }));
    expect(theirs.store.readActiveBlock(login)!.inputs).toEqual([]);
  });
});

describe("environments in a bundle", () => {
  it("adds missing environments for review and keeps the ones already here", async () => {
    const mine = new Project("Mine");
    mine.case("A-1", "Orders", [goes("open", "/orders")]);
    useEnvironment(mine.store, mine.id, "https://sit.example.test", { name: "SIT", sites: ["https://login.example.test"] });
    useEnvironment(mine.store, mine.id, "http://127.0.0.1:5174", { name: "LOCAL" });
    const retired = mine.store.createEnvironment(mine.id, { name: "OLD", baseUrl: "https://old.example.test", sites: [] });
    mine.store.archiveEnvironment(retired, true);

    const theirs = new Project("Recipient");
    const local = useEnvironment(theirs.store, theirs.id, "http://127.0.0.1:5175", { name: "local" });
    const session = await theirs.open((await mine.export()).bytes);
    expect(theirs.review(session).environments.map(({ incoming, outcome }) => [incoming.name, outcome])).toEqual([["SIT", "added"], ["LOCAL", "kept"]]);

    expect(theirs.import(session, theirs.answer(session)).environments).toEqual(["SIT"]);
    expect(theirs.store.listEnvironments(theirs.id)).toEqual([
      expect.objectContaining({ id: local, name: "local", baseUrl: "http://127.0.0.1:5175", reviewed: true }),
      expect.objectContaining({ name: "SIT", baseUrl: "https://sit.example.test", sites: ["https://login.example.test"], reviewed: false }),
    ]);
    expect(theirs.store.selectedEnvironment(theirs.id)?.id).toBe(local);

    const returning = await theirs.open((await mine.export()).bytes);
    expect(theirs.review(returning).environments.map(({ outcome }) => outcome)).toEqual(["same", "kept"]);
  });

  it("never carries runs, saved-value connections or which environment is selected", async () => {
    const mine = new Project("Mine");
    const uuid = mine.case("A-1", "Orders", [goes("open", "/orders")]);
    const environment = useEnvironment(mine.store, mine.id);
    const project = mine.store.project(mine.id);
    project.saveValue({ handle: "vault_private", localName: "Private name", role: "username", field: "Email" });
    project.bindCredential({ id: "cred_1", role: "username", site: "/", field: "Email" }, "vault_private");
    mine.store.recordRun(failedRun(uuid, mine.store.readActive(uuid)!.revisionId, environment));

    const files = Object.values((await JSZip.loadAsync((await mine.export()).bytes)).files).filter((file) => !file.dir);
    const text = (await Promise.all(files.map((file) => file.async("string")))).join("\n");
    expect(text).not.toMatch(/vault_private|Private name|private reason/);
    expect(text).not.toContain(environment);
  });
});

describe("two projects in one Atomy with the same identities", () => {
  it("keeps both sets apart, updates the right one and sends the original identities back", async () => {
    const mine = new Project("Mine");
    const login = mine.block("BLK-LOGIN", "Login", [sees("login")]);
    const orders = mine.case("A-1", "Orders", [uses(mine, login), sees("a")]);
    const beside = new Project("Beside", mine);
    await beside.receive(mine);
    const before = mine.store.readActive(orders);
    expect(beside.named("Orders").uuid).not.toBe(orders);
    expect(beside.store.readActive(beside.named("Orders").uuid)!.sections[0]!.steps[0]!.blockRef!.uuid).toBe(beside.named("Login", "block").uuid);
    expect(beside.review(await beside.open((await mine.export()).bytes))).toMatchObject({ changes: [], decisions: [], ready: true });

    beside.editCase(beside.named("Orders").uuid, [...beside.store.readActive(beside.named("Orders").uuid)!.sections[0]!.steps, sees("b")]);
    expect(mine.store.readActive(orders)).toEqual(before);
    const session = await mine.open((await beside.export()).bytes);
    expect(effects(mine.review(session))).toEqual(["updated Orders"]);
    mine.import(session);
    expect(mine.store.readActive(orders)!.sections[0]!.steps.map((step) => step.id)).toEqual(["use", "a", "b"]);
    expect(mine.store.listCases(mine.id)).toHaveLength(1);
  });
});

describe("a shared block used by hundreds of cases", () => {
  it("asks once for the block and once for the case that conflicts", async () => {
    const mine = new Project("Mine");
    const theirs = new Project("Theirs");
    const login = mine.block("BLK-LOGIN", "Login", [sees("form")]);
    const cases = mine.store.transaction(() => Array.from({ length: 500 }, (_, index) =>
      mine.case(`F-${index}`, `Follower ${index}`, [uses(mine, login), sees("a"), sees("b"), sees("c")])));
    const pinned = mine.case("P-1", "Pinned", [uses(mine, login, "pinned"), sees("a")]);
    await theirs.receive(mine);

    mine.editBlock(login, [sees("form", "Incoming form")]);
    theirs.editBlock(login, [sees("form", "Current form")]);
    const blockOnly = await theirs.open((await mine.export()).bytes);
    expect(titles(theirs.review(blockOnly))).toEqual(["Login"]);

    const edit = (project: Project, index: number, steps: readonly Step[]) =>
      project.editCase(cases[index]!, [project.store.readActive(cases[index]!)!.sections[0]!.steps[0]!, ...steps]);
    for (const index of [0, 1]) {
      edit(mine, index, [sees("a", "mine"), sees("b"), sees("c")]);
      edit(theirs, index, [sees("a"), sees("b"), sees("c", "theirs")]);
    }
    edit(mine, 2, [sees("a", "mine"), sees("b"), sees("c")]);
    edit(theirs, 2, [sees("a", "theirs"), sees("b"), sees("c")]);

    const session = await theirs.open((await mine.export()).bytes);
    const started = performance.now();
    const review = theirs.review(session);
    expect(performance.now() - started).toBeLessThan(10_000);
    expect(titles(review)).toEqual(["Login", "Follower 2"]);
    expect(review.decisions[0]!.context).toContain("500 cases follow Login. Your choice applies to all of them. 1 pinned case stays on its saved version.");
    expect(effects(review)).toEqual(["combined Follower 0", "combined Follower 1"]);
    expect(review.unchanged.case).toBe(498);

    const pin = theirs.store.readActive(pinned);
    const receipt = theirs.import(session, theirs.answer(session, { Login: "incoming", "Follower 2": "current" }));
    expect(receipt.combined).toEqual(["Follower 0", "Follower 1"]);
    expect(theirs.store.readActiveBlock(login)!.steps[0]!.target!.name).toBe("Incoming form");
    expect(theirs.steps("Follower 0").slice(1)).toEqual(["mine", "b", "theirs"]);
    expect(theirs.steps("Follower 2").slice(1)).toEqual(["theirs", "b", "c"]);
    expect(theirs.store.readActive(pinned)).toEqual(pin);
    expect(theirs.review(await theirs.open((await mine.export()).bytes))).toMatchObject({ changes: [], decisions: [], ready: true });
  }, 60_000);

  it("treats a nested block as its own change", async () => {
    const mine = new Project("Mine");
    const theirs = new Project("Theirs");
    const inner = mine.block("BLK-IN", "Credentials", [sees("in")]);
    const outer = mine.block("BLK-OUT", "Login", [uses(mine, inner), sees("out")]);
    mine.case("C-1", "Orders", [uses(mine, outer)]);
    await theirs.receive(mine);
    mine.editBlock(inner, [sees("in", "changed")]);
    const session = await theirs.open((await mine.export()).bytes);
    const review = theirs.review(session);
    expect(effects(review)).toEqual(["updated Credentials"]);
    expect(review.changes[0]).toMatchObject({ needsAcceptance: true, impact: "1 case will use the new Credentials steps." });
    expect(review.ready).toBe(false);
    theirs.import(session, theirs.answer(session));
    expect(evaluateBundle(theirs.store, theirs.id, session).settlements).toEqual([]);
    expect(theirs.store.readActiveBlock(inner)!.steps[0]!.target!.name).toBe("changed");
  });
});
