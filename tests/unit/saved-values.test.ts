import {
  FakeProtectedStore,
  SavedValues,
  SavedValuesUnreachable,
  WorkspaceStore,
  type ProjectView,
} from "@atomy/backend";
import type { CredentialReference } from "@atomy/core";
import { useEnvironment } from "../support/environments.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const SITE = "https://portal.example.test";
const EMAIL: CredentialReference = { id: `cred_${"a".repeat(32)}`, role: "username", site: SITE, field: "Email" };
const PIN: CredentialReference = { id: `cred_${"b".repeat(32)}`, role: "pin", site: SITE, field: "PIN" };

const manager = {};
const at = (site: string) => () => site;
let store: WorkspaceStore;
let workspace: string;
let project: ProjectView;
let answer: boolean;
let vault: FakeProtectedStore;
let saved: SavedValues;

beforeEach(() => {
  store = new WorkspaceStore(":memory:");
  workspace = store.createWorkspace("Customer Portal").id;
  useEnvironment(store, workspace, SITE);
  project = store.project(workspace);
  answer = true;
  vault = new FakeProtectedStore({ authenticate: () => answer });
  saved = new SavedValues(vault);
});

afterEach(() => store.close());

const valueIdOf = (reference: CredentialReference): string =>
  saved.entries(project).find((entry) => entry.referenceId === reference.id)!.valueId;

describe("one service for a project's saved values (ST-24.2, CRED-01)", () => {
  it("resolves a value only for the site it was approved for", async () => {
    await saved.save(project, manager, EMAIL, "Admin email", "first");

    expect([...(await saved.resolve(project, [EMAIL.id], at(`${SITE}/login`))).values]).toEqual([[EMAIL.id, "first"]]);
    expect(await saved.resolve(project, [EMAIL.id], at("https://elsewhere.example.test"))).toEqual({
      values: new Map(),
      unbound: [EMAIL.id],
    });
    expect(vault.prompts).toBe(0);
  });

  it("shows and changes a value only for the manager that authenticated, and only that value", async () => {
    await saved.save(project, manager, EMAIL, "Admin email", "first");
    await saved.save(project, manager, PIN, "Recovery PIN", "1234");
    const email = valueIdOf(EMAIL);

    await expect(saved.reveal(project, manager, email)).rejects.toThrow("Authenticate again");
    await expect(saved.update(project, manager, email, "second")).rejects.toThrow("Authenticate again");
    await expect(saved.save(project, manager, EMAIL, "Admin email", "second")).rejects.toThrow("Authenticate again");

    answer = false;
    await expect(saved.authenticate(project, manager, email, "Customer Portal")).rejects.toThrow("weren’t authenticated");
    await expect(saved.reveal(project, manager, email)).rejects.toThrow("Authenticate again");

    answer = true;
    await saved.authenticate(project, manager, email, "Customer Portal");
    expect(await saved.reveal(project, manager, email)).toBe("first");
    await expect(saved.reveal(project, {}, email)).rejects.toThrow("Authenticate again");
    await expect(saved.reveal(project, manager, valueIdOf(PIN))).rejects.toThrow("Authenticate again");

    await saved.update(project, manager, email, "second");
    saved.endManaging(manager);
    await expect(saved.reveal(project, manager, email)).rejects.toThrow("Authenticate again");
    expect((await saved.resolve(project, [EMAIL.id], at(SITE))).values.get(EMAIL.id)).toBe("second");
  });

  it("applies an update to the next run and leaves a run in progress alone", async () => {
    await saved.save(project, manager, EMAIL, "Admin email", "first");
    const running = (await saved.resolve(project, [EMAIL.id], at(SITE))).values;
    const use = saved.use(project, at(SITE), running);
    await saved.authenticate(project, manager, valueIdOf(EMAIL), "Customer Portal");
    await saved.update(project, manager, valueIdOf(EMAIL), "second");

    expect(running.get(EMAIL.id)).toBe("first");
    expect(use.removed.aborted).toBe(false);
  });

  it("stops the work that holds a removed value, clears it, and leaves other work running", async () => {
    await saved.save(project, manager, EMAIL, "Admin email", "first");
    await saved.save(project, manager, PIN, "Recovery PIN", "1234");
    const dependent = (await saved.resolve(project, [EMAIL.id], at(SITE))).values;
    const independent = (await saved.resolve(project, [PIN.id], at(SITE))).values;
    const stopped = saved.use(project, at(SITE), dependent);
    const untouched = saved.use(project, at(SITE), independent);

    await saved.remove(project, valueIdOf(EMAIL));

    expect((stopped.removed.reason as Error).message).toContain("Admin email was removed");
    expect(dependent.size).toBe(0);
    expect(untouched.removed.aborted).toBe(false);
    expect(independent.size).toBe(1);
    expect((await saved.resolve(project, [EMAIL.id], at(SITE))).unbound).toEqual([EMAIL.id]);
  });

  it("renames and removes a shared value everywhere it is used", async () => {
    await saved.save(project, manager, EMAIL, "Admin email", "first");
    const second = { ...EMAIL, id: `cred_${"c".repeat(32)}` };
    saved.bind(project, second, valueIdOf(EMAIL));
    expect(valueIdOf(second)).toBe(valueIdOf(EMAIL));

    saved.rename(project, valueIdOf(EMAIL), "Portal administrator");
    expect(saved.entries(project).map((entry) => entry.localName)).toEqual(["Portal administrator", "Portal administrator"]);

    await saved.remove(project, valueIdOf(second));
    expect(saved.entries(project)).toEqual([]);
  });

  it("keeps the same name in two projects apart", async () => {
    const second = store.createWorkspace("Second").id;
    useEnvironment(store, second, SITE);
    const other = store.project(second);
    await saved.save(project, manager, EMAIL, "Admin email", "first");
    await saved.save(other, manager, EMAIL, "Admin email", "other");

    await saved.remove(project, valueIdOf(EMAIL));
    expect((await saved.resolve(other, [EMAIL.id], at(SITE))).values.get(EMAIL.id)).toBe("other");
  });

  it("refuses the whole request when the vault is locked, rather than binding part of it", async () => {
    await saved.save(project, manager, EMAIL, "Admin email", "first");
    vault.lock();

    await expect(saved.resolve(project, [PIN.id, EMAIL.id], at(SITE))).rejects.toThrow(SavedValuesUnreachable);
    await expect(saved.allValues(project)).rejects.toThrow("Unlock them");
    await expect(saved.save(project, manager, PIN, "Recovery PIN", "1234")).rejects.toThrow("locked");
    expect(saved.entries(project)).toHaveLength(1);
  });

  it("connects one stored value to several environments under the same reference", async () => {
    await saved.save(project, manager, EMAIL, "Admin email", "first");
    const sit = store.project(workspace, store.createEnvironment(workspace, { name: "SIT", baseUrl: "https://sit.example.test", sites: [] }));

    expect(saved.entries(sit)).toEqual([]);
    expect(saved.values(sit)).toEqual([expect.objectContaining({ localName: "Admin email", connected: false, usedIn: ["LOCAL"] })]);

    const needed = { role: EMAIL.role, field: EMAIL.field, site: "https://sit.example.test" };
    expect(saved.connect(sit, needed, valueIdOf(EMAIL), () => "cred_new")).toBe(EMAIL.id);
    expect((await saved.resolve(sit, [EMAIL.id], at("/"))).values.get(EMAIL.id)).toBe("first");
    expect(saved.values(project)[0]!.usedIn).toEqual(["LOCAL", "SIT"]);
  });

  it("disconnects one environment without stopping work in another or erasing the value", async () => {
    await saved.save(project, manager, EMAIL, "Admin email", "first");
    const sit = store.project(workspace, store.createEnvironment(workspace, { name: "SIT", baseUrl: "https://sit.example.test", sites: [] }));
    saved.bind(sit, { ...EMAIL, site: "/" }, valueIdOf(EMAIL));
    const here = saved.use(project, at(SITE), (await saved.resolve(project, [EMAIL.id], at(SITE))).values);
    const there = saved.use(sit, at("/"), (await saved.resolve(sit, [EMAIL.id], at("/"))).values);

    saved.unlink(sit, valueIdOf(EMAIL));

    expect((there.removed.reason as Error).message).toContain("disconnected from this environment");
    expect(here.removed.aborted).toBe(false);
    expect((await saved.resolve(sit, [EMAIL.id], at("/"))).unbound).toEqual([EMAIL.id]);
    expect((await saved.resolve(project, [EMAIL.id], at(SITE))).values.get(EMAIL.id)).toBe("first");
  });

  it("writes a new value here instead of changing one another environment also uses", async () => {
    await saved.save(project, manager, EMAIL, "Admin email", "first");
    const sit = store.project(workspace, store.createEnvironment(workspace, { name: "SIT", baseUrl: "https://sit.example.test", sites: [] }));
    saved.bind(sit, { ...EMAIL, site: "/" }, valueIdOf(EMAIL));

    await saved.save(sit, manager, { ...EMAIL, site: "/" }, "SIT email", "second");

    expect((await saved.resolve(project, [EMAIL.id], at(SITE))).values.get(EMAIL.id)).toBe("first");
    expect((await saved.resolve(sit, [EMAIL.id], at("/"))).values.get(EMAIL.id)).toBe("second");
  });
});
