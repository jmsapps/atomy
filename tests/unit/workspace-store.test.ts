import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import type { DatabaseSync as Database } from "node:sqlite";
import {
  AuthenticationRefused,
  DuplicateGroupError,
  DuplicateTcidError,
  FakeProtectedStore,
  ForeignToProjectError,
  NoProtectedStore,
  SecretStoreUnavailable,
  StaleWriteError,
  WorkspaceStore,
  newSecretHandle,
  type ProjectView,
} from "@atomy/backend";
import { useEnvironment } from "../support/environments.js";
import {
  ancestorsOf,
  newCredentialId,
  newUuid,
  planSuite,
  type BlockDefinition,
  type CaseDefinition,
  InvalidEnvironment,
  type CredentialReference,
} from "@atomy/core";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as { DatabaseSync: typeof Database };

let root: string;
let store: WorkspaceStore;
let workspace: string;
let environment: string;

function definitionFor(uuid: string, tcid: string, name = "Successful login"): CaseDefinition {
  return {
    schemaVersion: 1,
    kind: "case",
    uuid,
    id: tcid,
    name,
    revisionId: newUuid(),
    sections: [
      {
        id: "credentials",
        name: "Enter credentials",
        steps: [
          { id: "open", kind: "action", enabled: true, action: "goto", value: "/login" },
          {
            id: "email",
            kind: "action",
            enabled: true,
            action: "fill",
            target: { label: "Email" },
            value: "{credential: qa.username}",
          },
        ],
      },
    ],
  };
}

function runIn(environmentId: string, caseUuid: string, revisionId: string, runId: string, evidencePath?: string) {
  return {
    runId, caseUuid, revisionId, environmentId, tcid: "LOGIN-001", caseName: "Login", environmentLabel: "LOCAL",
    baseUrl: "http://127.0.0.1:5174", startedAt: "2026-12-29T00:00:00Z", durationMs: 1, outcome: "passed" as const,
    reason: null, datasetRowId: null, profile: null, browser: null, blockPins: [],
    steps: evidencePath === undefined ? [] : [
      { occurrence: "open", stepId: "open", instruction: "Open /login.", status: "passed" as const, durationMs: 1, evidencePath },
    ],
  };
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "atomy-store-"));
  store = new WorkspaceStore(join(root, "workspace.sqlite"));
  workspace = store.createWorkspace("Practice").id;
  environment = useEnvironment(store, workspace);
});

afterEach(() => {
  store.close();
  rmSync(root, { recursive: true, force: true });
});

describe("snapshots and the active pointer (ST-6.2)", () => {
  it("round-trips a definition across a restart and keeps action order", () => {
    const uuid = store.createCase(workspace, "LOGIN-001", "Successful login");
    store.saveSnapshot(uuid, definitionFor(uuid, "LOGIN-001"), { expectedActiveRevisionId: null });
    const file = join(root, "workspace.sqlite");
    store.close();

    store = new WorkspaceStore(file);
    const reopened = store.readActive(uuid);
    expect(reopened?.sections[0]?.steps.map((step) => step.id)).toEqual(["open", "email"]);
    expect(store.getCase(uuid)?.activeNumber).toBe(1);
  });

  it("keeps exactly one active revision as snapshots accumulate", () => {
    const uuid = store.createCase(workspace, "LOGIN-001", "Successful login");
    let expected: string | null = null;
    for (let index = 0; index < 4; index += 1) {
      const saved = store.saveSnapshot(uuid, definitionFor(uuid, "LOGIN-001"), {
        expectedActiveRevisionId: expected,
      });
      expected = saved.revisionId;
    }
    const history = store.history(uuid);
    expect(history.map((row) => row.number)).toEqual([1, 2, 3, 4]);
    expect(history.filter((row) => row.active)).toHaveLength(1);
    expect(history.at(-1)?.active).toBe(true);
  });

  it("gives every snapshot a fresh revision UUID", () => {
    const uuid = store.createCase(workspace, "LOGIN-001", "Successful login");
    const definition = definitionFor(uuid, "LOGIN-001");
    const first = store.saveSnapshot(uuid, definition, { expectedActiveRevisionId: null });
    const second = store.saveSnapshot(uuid, definition, { expectedActiveRevisionId: first.revisionId });
    expect(second.revisionId).not.toBe(first.revisionId);
    expect(store.readRevision(first.revisionId)?.revisionId).toBe(first.revisionId);
  });

  it("rolls back a failed transaction and leaves the previous bytes available", () => {
    const uuid = store.createCase(workspace, "LOGIN-001", "Successful login");
    const good = store.saveSnapshot(uuid, definitionFor(uuid, "LOGIN-001"), {
      expectedActiveRevisionId: null,
    });

    const broken = definitionFor(uuid, "LOGIN-001");
    const invalid = {
      ...broken,
      sections: [{ ...broken.sections[0]!, steps: [{ id: "x", kind: "evaluate" as never, enabled: true }] }],
    };
    expect(() => store.saveSnapshot(uuid, invalid, { expectedActiveRevisionId: good.revisionId })).toThrow();

    expect(store.getCase(uuid)?.activeRevisionId).toBe(good.revisionId);
    expect(store.history(uuid)).toHaveLength(1);
    expect(store.readActive(uuid)?.sections[0]?.steps).toHaveLength(2);
  });

  it("stores no credential value anywhere in the database", () => {
    const uuid = store.createCase(workspace, "LOGIN-001", "Successful login");
    store.saveSnapshot(uuid, definitionFor(uuid, "LOGIN-001"), { expectedActiveRevisionId: null });
    const serialized = JSON.stringify(store.readActive(uuid));
    expect(serialized).toContain("{credential: qa.username}");
    expect(serialized).not.toContain("practice-password");
  });
});

describe("workspaces and case identity (ST-6.3)", () => {
  it("allows identical TCIDs in different workspaces", () => {
    const other = store.createWorkspace("Second").id;
    const first = store.createCase(workspace, "LOGIN-001", "Successful login");
    const second = store.createCase(other, "LOGIN-001", "Successful login");
    expect(first).not.toBe(second);
    expect(store.listCases(workspace)).toHaveLength(1);
    expect(store.listCases(other)).toHaveLength(1);
  });

  it("rejects a duplicate TCID in one workspace, including an archived case", () => {
    const uuid = store.createCase(workspace, "LOGIN-001", "Successful login");
    expect(() => store.createCase(workspace, "LOGIN-001", "Another")).toThrow(DuplicateTcidError);

    store.setArchived(uuid, true);
    expect(() => store.createCase(workspace, "LOGIN-001", "Another")).toThrow(DuplicateTcidError);
  });

  it("archives and unarchives without losing history", () => {
    const uuid = store.createCase(workspace, "LOGIN-001", "Successful login");
    store.saveSnapshot(uuid, definitionFor(uuid, "LOGIN-001"), { expectedActiveRevisionId: null });

    store.setArchived(uuid, true);
    expect(store.listCases(workspace)).toHaveLength(0);
    expect(store.listCases(workspace, { includeArchived: true })).toHaveLength(1);
    expect(store.history(uuid)).toHaveLength(1);

    store.setArchived(uuid, false);
    expect(store.listCases(workspace)).toHaveLength(1);
  });

  it("duplicates under a new UUID and TCID starting at v1, leaving the source intact", () => {
    const uuid = store.createCase(workspace, "LOGIN-001", "Successful login");
    store.saveSnapshot(uuid, definitionFor(uuid, "LOGIN-001"), { expectedActiveRevisionId: null });
    store.saveSnapshot(uuid, definitionFor(uuid, "LOGIN-001"), {
      expectedActiveRevisionId: store.getCase(uuid)!.activeRevisionId,
    });

    const copy = store.duplicateCase(uuid, "LOGIN-002", "Copy of login");
    expect(copy).not.toBe(uuid);
    expect(store.history(copy)).toHaveLength(1);
    expect(store.getCase(copy)?.activeNumber).toBe(1);
    expect(store.readActive(copy)?.uuid).toBe(copy);
    expect(store.readActive(copy)?.id).toBe("LOGIN-002");

    expect(store.history(uuid)).toHaveLength(2);
    expect(store.getCase(uuid)?.tcid).toBe("LOGIN-001");
  });
});

describe("library search (ST-6.4)", () => {
  beforeEach(() => {
    for (const [tcid, name, suite, tags] of [
      ["LOGIN-001", "Successful login", "Auth", ["smoke", "auth"]],
      ["LOGIN-002", "Rejected login", "Auth", ["auth"]],
      ["CUST-001", "Edit a customer", "Customers", ["smoke"]],
    ] as const) {
      const uuid = store.createCase(workspace, tcid, name);
      store.setMetadata(uuid, { suite, tags });
      store.saveSnapshot(uuid, definitionFor(uuid, tcid, name), { expectedActiveRevisionId: null });
    }
  });

  it("searches by TCID and by title", () => {
    expect(store.listCases(workspace, { query: "login-00" })).toHaveLength(2);
    expect(store.listCases(workspace, { query: "customer" }).map((row) => row.tcid)).toEqual(["CUST-001"]);
  });

  it("filters by tag and suite, and combines filters", () => {
    expect(store.listCases(workspace, { tag: "smoke" })).toHaveLength(2);
    expect(store.listCases(workspace, { suite: "Auth" })).toHaveLength(2);
    expect(store.listCases(workspace, { tag: "smoke", suite: "Auth" }).map((row) => row.tcid)).toEqual([
      "LOGIN-001",
    ]);
  });

  it("returns an empty result rather than failing", () => {
    expect(store.listCases(workspace, { query: "no-such-case" })).toEqual([]);
  });

  it("reports the active revision number alongside each case", () => {
    const rows = store.listCases(workspace);
    expect(rows.every((row) => row.activeNumber === 1)).toBe(true);
    expect(rows.every((row) => row.activeRevisionId !== null)).toBe(true);
  });

  it("changing one case's metadata leaves the others untouched", () => {
    const before = store.listCases(workspace);
    const target = before.find((row) => row.tcid === "LOGIN-002")!;
    store.setMetadata(target.uuid, { tags: ["regression"] });

    const after = store.listCases(workspace);
    expect(after.find((row) => row.tcid === "LOGIN-002")?.tags).toEqual(["regression"]);
    expect(after.find((row) => row.tcid === "LOGIN-001")?.tags).toEqual(["smoke", "auth"]);
    expect(after.find((row) => row.tcid === "CUST-001")?.tags).toEqual(["smoke"]);
  });
});

describe("revisions and restore (ST-6.5)", () => {
  it("restoring v2 after v4 creates v5 holding v2's contents", () => {
    const uuid = store.createCase(workspace, "LOGIN-001", "Successful login");
    const names = ["v1", "v2", "v3", "v4"];
    let expected: string | null = null;
    const saved: string[] = [];
    for (const name of names) {
      const row = store.saveSnapshot(uuid, definitionFor(uuid, "LOGIN-001", name), {
        expectedActiveRevisionId: expected,
      });
      expected = row.revisionId;
      saved.push(row.revisionId);
    }

    const second = saved[1]!;
    const restored = store.restoreRevision(uuid, second);

    expect(restored.number).toBe(5);
    expect(store.getCase(uuid)?.activeRevisionId).toBe(restored.revisionId);
    expect(store.readActive(uuid)?.name).toBe("v2");
    // The restored snapshot is a new revision, not a reused one.
    expect(restored.revisionId).not.toBe(second);
    // Every earlier snapshot is still readable.
    expect(saved.every((revisionId) => store.readRevision(revisionId) !== null)).toBe(true);
    expect(store.history(uuid)).toHaveLength(5);
  });

  it("records an optional note and marks exactly one revision active", () => {
    const uuid = store.createCase(workspace, "LOGIN-001", "Successful login");
    const first = store.saveSnapshot(uuid, definitionFor(uuid, "LOGIN-001"), {
      expectedActiveRevisionId: null,
      note: "first pass",
    });
    store.saveSnapshot(uuid, definitionFor(uuid, "LOGIN-001"), {
      expectedActiveRevisionId: first.revisionId,
    });

    const history = store.history(uuid);
    expect(history[0]?.note).toBe("first pass");
    expect(history[1]?.note).toBeNull();
    expect(history.filter((row) => row.active)).toHaveLength(1);
  });
});

describe("draft recovery (ST-6.6)", () => {
  it("keeps a draft separate from the active revision and recovers it", () => {
    const uuid = store.createCase(workspace, "LOGIN-001", "Successful login");
    const saved = store.saveSnapshot(uuid, definitionFor(uuid, "LOGIN-001", "published"), {
      expectedActiveRevisionId: null,
    });

    store.saveDraft(uuid, JSON.stringify({ title: "work in progress" }), saved.revisionId);

    // Autosaving leaves the active revision exactly as it was.
    expect(store.readActive(uuid)?.name).toBe("published");
    expect(store.history(uuid)).toHaveLength(1);

    const file = join(root, "workspace.sqlite");
    store.close();
    store = new WorkspaceStore(file);

    const draft = store.readDraft(uuid);
    expect(draft?.payload).toContain("work in progress");
    expect(draft?.baseRevisionId).toBe(saved.revisionId);
  });

  it("discards a draft without changing the active content", () => {
    const uuid = store.createCase(workspace, "LOGIN-001", "Successful login");
    store.saveSnapshot(uuid, definitionFor(uuid, "LOGIN-001", "published"), {
      expectedActiveRevisionId: null,
    });
    store.saveDraft(uuid, JSON.stringify({ title: "discard me" }), null);

    store.discardDraft(uuid);

    expect(store.readDraft(uuid)).toBeNull();
    expect(store.readActive(uuid)?.name).toBe("published");
  });

  it("clears the draft once its edit is published", () => {
    const uuid = store.createCase(workspace, "LOGIN-001", "Successful login");
    const first = store.saveSnapshot(uuid, definitionFor(uuid, "LOGIN-001"), {
      expectedActiveRevisionId: null,
    });
    store.saveDraft(uuid, JSON.stringify({ title: "pending" }), first.revisionId);

    store.saveSnapshot(uuid, definitionFor(uuid, "LOGIN-001", "published"), {
      expectedActiveRevisionId: first.revisionId,
    });

    expect(store.readDraft(uuid)).toBeNull();
  });

  it("lists recoverable drafts for a workspace", () => {
    const first = store.createCase(workspace, "LOGIN-001", "One");
    const second = store.createCase(workspace, "LOGIN-002", "Two");
    store.saveDraft(first, "{}", null);
    store.saveDraft(second, "{}", null);
    expect(store.listDrafts(workspace)).toHaveLength(2);
  });
});

describe("stale writes (ST-6.7)", () => {
  it("blocks the second of two saves based on the same revision", () => {
    const uuid = store.createCase(workspace, "LOGIN-001", "Successful login");
    let expected: string | null = null;
    for (let index = 0; index < 4; index += 1) {
      expected = store.saveSnapshot(uuid, definitionFor(uuid, "LOGIN-001", `v${index + 1}`), {
        expectedActiveRevisionId: expected,
      }).revisionId;
    }
    const v4 = expected;

    const winner = store.saveSnapshot(uuid, definitionFor(uuid, "LOGIN-001", "window one"), {
      expectedActiveRevisionId: v4,
    });
    expect(winner.number).toBe(5);

    // The second window still believes v4 is active.
    store.saveDraft(uuid, JSON.stringify({ title: "window two" }), v4);
    expect(() =>
      store.saveSnapshot(uuid, definitionFor(uuid, "LOGIN-001", "window two"), {
        expectedActiveRevisionId: v4,
      }),
    ).toThrow(StaleWriteError);

    // Only v5 is active, and the losing draft survives for review.
    expect(store.history(uuid)).toHaveLength(5);
    expect(store.getCase(uuid)?.activeRevisionId).toBe(winner.revisionId);
    expect(store.readActive(uuid)?.name).toBe("window one");
    expect(store.readDraft(uuid)?.payload).toContain("window two");
  });

  it("survives a restart with the losing draft and every snapshot intact", () => {
    const uuid = store.createCase(workspace, "LOGIN-001", "Successful login");
    const first = store.saveSnapshot(uuid, definitionFor(uuid, "LOGIN-001", "v1"), {
      expectedActiveRevisionId: null,
    });
    const second = store.saveSnapshot(uuid, definitionFor(uuid, "LOGIN-001", "v2"), {
      expectedActiveRevisionId: first.revisionId,
    });
    store.saveDraft(uuid, JSON.stringify({ title: "loser" }), first.revisionId);
    expect(() =>
      store.saveSnapshot(uuid, definitionFor(uuid, "LOGIN-001", "loser"), {
        expectedActiveRevisionId: first.revisionId,
      }),
    ).toThrow(StaleWriteError);

    const file = join(root, "workspace.sqlite");
    store.close();
    store = new WorkspaceStore(file);

    expect(store.getCase(uuid)?.activeRevisionId).toBe(second.revisionId);
    expect(store.history(uuid)).toHaveLength(2);
    expect(store.readDraft(uuid)?.payload).toContain("loser");
  });

  it("reports which revision it expected and which it found", () => {
    const uuid = store.createCase(workspace, "LOGIN-001", "Successful login");
    const first = store.saveSnapshot(uuid, definitionFor(uuid, "LOGIN-001"), {
      expectedActiveRevisionId: null,
    });
    try {
      store.saveSnapshot(uuid, definitionFor(uuid, "LOGIN-001"), { expectedActiveRevisionId: null });
      expect.unreachable("the stale save should have been blocked");
    } catch (cause) {
      expect(cause).toBeInstanceOf(StaleWriteError);
      expect((cause as StaleWriteError).expected).toBeNull();
      expect((cause as StaleWriteError).actual).toBe(first.revisionId);
    }
  });
});

describe("shared blocks live beside cases (BLK-01, BLK-04)", () => {
  function loginBlock(uuid: string, landing = "Dashboard"): BlockDefinition {
    return {
      schemaVersion: 1,
      kind: "block",
      uuid,
      id: "BLK-LOGIN",
      name: "Sign in",
      revisionId: newUuid(),
      inputs: [{ name: "username", type: "credential", required: true }],
      steps: [
        { id: "open", kind: "action", enabled: true, action: "goto", value: "/login" },
        {
          id: "user",
          kind: "action",
          enabled: true,
          action: "fill",
          target: { role: "textbox", name: "Email" },
          value: "{input: username}",
        },
        { id: "landed", kind: "assert", enabled: true, operator: "visible", target: { name: landing } },
      ],
    };
  }

  function caseReferencing(uuid: string, tcid: string, pin: { uuid: string; revisionId: string }) {
    return {
      ...definitionFor(uuid, tcid),
      sections: [
        {
          id: "main",
          name: "Main",
          steps: [
            {
              id: "login-1",
              kind: "block" as const,
              enabled: true,
              occurrenceId: "login-1",
              blockRef: { uuid: pin.uuid, revisionId: pin.revisionId, id: "BLK-LOGIN" },
              bindings: { username: "{credential: qa.username}" },
            },
          ],
        },
      ],
    };
  }

  it("keeps blocks out of the case listing and lists them on their own", () => {
    const blockUuid = store.createBlock(workspace, "BLK-LOGIN", "Sign in");
    store.saveBlock(blockUuid, loginBlock(blockUuid));
    const caseUuid = store.createCase(workspace, "CUST-001", "Customer journey");
    store.saveSnapshot(caseUuid, definitionFor(caseUuid, "CUST-001"));

    expect(store.listCases(workspace).map((row) => row.tcid)).toEqual(["CUST-001"]);
    const blocks = store.listCases(workspace, { kind: "block" });
    expect(blocks.map((row) => row.tcid)).toEqual(["BLK-LOGIN"]);
    expect(blocks[0]?.kind).toBe("block");
  });

  it("finds a block by name as well as by id", () => {
    const blockUuid = store.createBlock(workspace, "BLK-LOGIN", "Sign in");
    store.saveBlock(blockUuid, loginBlock(blockUuid));
    expect(store.listCases(workspace, { kind: "block", query: "sign" })).toHaveLength(1);
    expect(store.listCases(workspace, { kind: "block", query: "logout" })).toHaveLength(0);
  });

  it("refuses a block whose steps reference an input it never declared", () => {
    const blockUuid = store.createBlock(workspace, "BLK-BAD", "Broken");
    const broken = loginBlock(blockUuid);
    expect(() =>
      store.saveBlock(blockUuid, { ...broken, inputs: [] }),
    ).toThrow(/unknown input username/);
  });

  it("resolves the pinned revision, not whatever is active now (BLK-04)", () => {
    const blockUuid = store.createBlock(workspace, "BLK-LOGIN", "Sign in");
    const first = store.saveBlock(blockUuid, loginBlock(blockUuid, "Dashboard"));
    store.saveBlock(blockUuid, loginBlock(blockUuid, "Customers"), {
      expectedActiveRevisionId: first.revisionId,
    });

    const resolve = store.blockResolver();
    const pinned = resolve({ uuid: blockUuid, revisionId: first.revisionId });
    expect(pinned?.steps.at(-1)?.target?.name).toBe("Dashboard");
    expect(store.readActiveBlock(blockUuid)?.steps.at(-1)?.target?.name).toBe("Customers");
  });

  it("will not resolve a revision belonging to another block", () => {
    const one = store.createBlock(workspace, "BLK-ONE", "One");
    const two = store.createBlock(workspace, "BLK-TWO", "Two");
    const saved = store.saveBlock(two, { ...loginBlock(two), id: "BLK-TWO" });
    expect(store.blockResolver()({ uuid: one, revisionId: saved.revisionId })).toBeNull();
  });

  it("reports every dependent case and the revision it pinned", () => {
    const blockUuid = store.createBlock(workspace, "BLK-LOGIN", "Sign in");
    const first = store.saveBlock(blockUuid, loginBlock(blockUuid));
    const second = store.saveBlock(blockUuid, loginBlock(blockUuid, "Customers"), {
      expectedActiveRevisionId: first.revisionId,
    });

    const a = store.createCase(workspace, "CUST-001", "First");
    store.saveSnapshot(a, caseReferencing(a, "CUST-001", { uuid: blockUuid, revisionId: first.revisionId }));
    const b = store.createCase(workspace, "CUST-002", "Second");
    store.saveSnapshot(b, caseReferencing(b, "CUST-002", { uuid: blockUuid, revisionId: second.revisionId }));
    const unrelated = store.createCase(workspace, "CUST-003", "Third");
    store.saveSnapshot(unrelated, definitionFor(unrelated, "CUST-003"));

    const usage = store.blockUsage(workspace, blockUuid);
    expect(usage.map((row) => row.tcid)).toEqual(["CUST-001", "CUST-002"]);
    expect(usage[0]?.occurrences).toEqual([
      { occurrenceId: "login-1", path: "login-1", direct: true, pinnedRevisionId: first.revisionId, follows: false },
    ]);
    expect(usage[1]?.occurrences[0]?.pinnedRevisionId).toBe(second.revisionId);
  });

  function savedLogin(id = "BLK-LOGIN", name = "Sign in"): { uuid: string; revisionId: string } {
    const uuid = store.createBlock(workspace, id, name);
    const { revisionId } = store.saveBlock(uuid, { ...loginBlock(uuid), id, name });
    return { uuid, revisionId };
  }

  function blockUsing(id: string, used: { uuid: string; revisionId: string }): { uuid: string; revisionId: string } {
    const uuid = store.createBlock(workspace, id, id);
    const [step] = caseReferencing(uuid, id, used).sections[0]!.steps;
    const { revisionId } = store.saveBlock(uuid, {
      ...loginBlock(uuid), id, name: id, inputs: [],
      steps: [{ ...step!, bindings: { username: "{credential: qa.username}" } }],
    });
    return { uuid, revisionId };
  }

  const blockNames = () => store.listCases(workspace, { kind: "block" }).map((row) => row.name);
  const usersOf = (uuid: string) =>
    (store.blockUsers(workspace).get(uuid) ?? []).map(({ name, unsaved }) => (unsaved ? `${name} (unsaved)` : name));

  it("hides an unused block and brings it back when an old case version needs it", () => {
    const login = savedLogin();
    const uuid = store.createCase(workspace, "CUST-001", "First");
    const using = store.saveSnapshot(uuid, caseReferencing(uuid, "CUST-001", login));
    expect(() => store.deleteBlock(login.uuid)).toThrow("“Sign in” is still used by “Successful login”");

    store.saveSnapshot(uuid, definitionFor(uuid, "CUST-001"));
    store.deleteBlock(login.uuid);
    expect(blockNames()).toEqual([]);
    expect(store.blockResolver()(login)?.name).toBe("Sign in");
    expect(() => store.deleteBlock(login.uuid)).toThrow("no longer here");
    expect(() => store.renameBlock(login.uuid, "Log in")).toThrow("no longer here");
    expect(() => store.reviewBlock(workspace, store.readActiveBlock(login.uuid)!)).toThrow("no longer here");

    store.restoreRevision(uuid, using.revisionId);
    expect(blockNames()).toEqual(["Sign in"]);
  });

  it("counts archived cases, turned-off steps, other blocks and unsaved changes as uses", () => {
    const login = savedLogin();
    const journey = blockUsing("Journey", login);
    expect(usersOf(login.uuid)).toEqual(["Journey"]);

    const archived = store.createCase(workspace, "CUST-001", "First");
    store.saveSnapshot(archived, { ...caseReferencing(archived, "CUST-001", journey), name: "Archived" });
    store.setArchived(archived, true);
    const off = store.createCase(workspace, "CUST-002", "Second");
    const definition = { ...caseReferencing(off, "CUST-002", login), name: "Off" };
    const [section] = definition.sections;
    store.saveSnapshot(off, { ...definition, sections: [{ ...section!, steps: section!.steps.map((step) => ({ ...step, enabled: false })) }] });
    const drafted = store.createCase(workspace, "CUST-003", "Drafted");
    store.saveDraft(drafted, JSON.stringify({ sections: caseReferencing(drafted, "CUST-003", login).sections }), null);

    expect(usersOf(login.uuid)).toEqual(["Archived", "Off", "Drafted (unsaved)", "Journey"]);
    expect(usersOf(journey.uuid)).toEqual(["Archived"]);
    expect(() => store.deleteBlock(login.uuid)).toThrow("Remove it there first");
  });

  it("restores a whole chain of deleted blocks", () => {
    const login = savedLogin();
    const journey = blockUsing("Journey", login);
    store.deleteBlock(journey.uuid);
    expect(usersOf(login.uuid)).toEqual([]);
    store.deleteBlock(login.uuid);
    const uuid = store.createCase(workspace, "CUST-001", "First");
    store.saveSnapshot(uuid, caseReferencing(uuid, "CUST-001", journey));
    expect(blockNames().sort()).toEqual(["Journey", "Sign in"]);
  });

  it("renames a block without touching the cases that use it", () => {
    const login = savedLogin();
    savedLogin("BLK-OTHER", "Sign out");
    const uuid = store.createCase(workspace, "CUST-001", "First");
    const { revisionId } = store.saveSnapshot(uuid, caseReferencing(uuid, "CUST-001", login));

    expect(() => store.renameBlock(login.uuid, "  ")).toThrow("Give the block a name.");
    expect(() => store.renameBlock(login.uuid, "sign OUT")).toThrow("already has that name");
    expect(() => store.renameBlock(uuid, "Case")).toThrow("no longer here");
    store.renameBlock(login.uuid, " Log in ");
    store.renameBlock(login.uuid, "Log in");

    expect(blockNames()).toEqual(["Log in", "Sign out"]);
    expect(store.readActiveBlock(login.uuid)).toMatchObject({ name: "Log in", id: "BLK-LOGIN" });
    expect(store.history(login.uuid).map(({ note }) => note)).toEqual([null, "Renamed from Sign in"]);
    expect(store.getCase(uuid)?.activeRevisionId).toBe(revisionId);
    expect(store.blockUsage(workspace, login.uuid)).toHaveLength(1);
  });
});

describe("taking a pinned block into a workspace (IMP-05)", () => {
  function block(uuid: string, revisionId: string, landing = "Dashboard"): BlockDefinition {
    return {
      schemaVersion: 1,
      kind: "block",
      uuid,
      id: "BLK-LOGIN",
      name: "Sign in",
      revisionId,
      inputs: [],
      steps: [
        { id: "open", kind: "action", enabled: true, action: "goto", value: "/login" },
        { id: "landed", kind: "assert", enabled: true, operator: "visible", target: { name: landing } },
      ],
    };
  }

  it("creates the identity and makes the pinned revision active when it is new", () => {
    const incoming = block(newUuid(), newUuid());
    const landed = store.importBlockRevision(workspace, incoming);

    expect(landed).toEqual({ uuid: incoming.uuid, revisionId: incoming.revisionId, outcome: "created" });
    expect(store.readActiveBlock(incoming.uuid)?.revisionId).toBe(incoming.revisionId);
  });

  it("does nothing when the exact revision is already here", () => {
    const incoming = block(newUuid(), newUuid());
    store.importBlockRevision(workspace, incoming);
    expect(store.importBlockRevision(workspace, incoming).outcome).toBe("reused");
    expect(store.history(incoming.uuid)).toHaveLength(1);
  });

  it("keeps the recipient's active revision when it takes an older pin (BLK-04)", () => {
    const uuid = store.createBlock(workspace, "BLK-LOGIN", "Sign in");
    const mine = store.saveBlock(uuid, block(uuid, newUuid(), "Customers"));

    const landed = store.importBlockRevision(workspace, block(uuid, newUuid(), "Dashboard"));
    expect(landed.outcome).toBe("added-revision");
    // The revision is available to pin, but nothing in this workspace moved onto it.
    expect(store.readBlockRevision(landed.revisionId)?.steps.at(-1)?.target?.name).toBe("Dashboard");
    expect(store.readActiveBlock(uuid)?.revisionId).toBe(mine.revisionId);
  });

  it("takes a copy rather than overwriting a revision UUID that means something else", () => {
    const uuid = store.createBlock(workspace, "BLK-LOGIN", "Sign in");
    const mine = store.saveBlock(uuid, block(uuid, newUuid(), "Customers"));

    const landed = store.importBlockRevision(workspace, {
      ...block(uuid, mine.revisionId, "Dashboard"),
    });
    expect(landed.outcome).toBe("copied");
    expect(landed.uuid).not.toBe(uuid);
    // Mine is untouched; the copy carries the incoming steps under a free ID.
    expect(store.readBlockRevision(mine.revisionId)?.steps.at(-1)?.target?.name).toBe("Customers");
    expect(store.readActiveBlock(landed.uuid)?.steps.at(-1)?.target?.name).toBe("Dashboard");
    expect(store.getCase(landed.uuid)?.tcid).toBe("BLK-LOGIN-2");
  });

  it("refuses a block that is not valid", () => {
    expect(() =>
      store.importBlockRevision(workspace, { ...block(newUuid(), newUuid()), steps: [] }),
    ).toThrow(/at least one step/);
  });
});

describe("a usage graph that follows nesting (ST-14.2)", () => {
  function innerBlock(uuid: string): BlockDefinition {
    return {
      schemaVersion: 1,
      kind: "block",
      uuid,
      id: "BLK-INNER",
      name: "Inner",
      revisionId: newUuid(),
      inputs: [],
      steps: [{ id: "typed", kind: "manual", enabled: true, description: "by hand" }],
    };
  }

  function outerBlock(uuid: string, inner: { uuid: string; revisionId: string }): BlockDefinition {
    return {
      schemaVersion: 1,
      kind: "block",
      uuid,
      id: "BLK-OUTER",
      name: "Outer",
      revisionId: newUuid(),
      inputs: [],
      steps: [
        { id: "open", kind: "action", enabled: true, action: "goto", value: "/login" },
        {
          id: "inner",
          kind: "block",
          enabled: true,
          occurrenceId: "inner",
          blockRef: { uuid: inner.uuid, revisionId: inner.revisionId, id: "BLK-INNER" },
        },
      ],
    };
  }

  function caseUsing(uuid: string, tcid: string, outer: { uuid: string; revisionId: string }) {
    return {
      ...definitionFor(uuid, tcid),
      sections: [
        {
          id: "main",
          name: "Main",
          steps: [
            {
              id: "flow-1",
              kind: "block" as const,
              enabled: true,
              occurrenceId: "flow-1",
              blockRef: { uuid: outer.uuid, revisionId: outer.revisionId, id: "BLK-OUTER" },
            },
          ],
        },
      ],
    };
  }

  function seedGraph(): { inner: string; outer: string; caseUuid: string } {
    const inner = store.createBlock(workspace, "BLK-INNER", "Inner");
    const innerSaved = store.saveBlock(inner, innerBlock(inner));
    const outer = store.createBlock(workspace, "BLK-OUTER", "Outer");
    const outerSaved = store.saveBlock(outer, outerBlock(outer, { uuid: inner, revisionId: innerSaved.revisionId }));
    const caseUuid = store.createCase(workspace, "CUST-001", "Customer journey");
    store.saveSnapshot(caseUuid, caseUsing(caseUuid, "CUST-001", { uuid: outer, revisionId: outerSaved.revisionId }));
    return { inner, outer, caseUuid };
  }

  it("finds the case that reaches a block only through another block", () => {
    const { inner } = seedGraph();
    const usage = store.blockUsage(workspace, inner);

    expect(usage.map((row) => row.tcid)).toEqual(["CUST-001"]);
    expect(usage[0]?.occurrences).toEqual([
      {
        occurrenceId: "inner",
        path: "flow-1 → inner",
        direct: false,
        pinnedRevisionId: store.readActiveBlock(inner)!.revisionId,
        follows: false,
      },
    ]);
  });

  it("previews a candidate revision against followers only (ST-12.2)", () => {
    const { inner, outer, caseUuid } = seedGraph();
    const follower = store.createCase(workspace, "CUST-002", "Follower");
    store.saveSnapshot(follower, caseUsing(follower, "CUST-002", { uuid: outer, revisionId: store.readActiveBlock(outer)!.revisionId }));
    const followed = store.readActive(follower)!;
    store.saveSnapshot(follower, {
      ...followed,
      revisionId: newUuid(),
      sections: followed.sections.map((section) => ({
        ...section,
        steps: section.steps.map((step) => ({ ...step, blockRef: { ...step.blockRef!, follow: "latest" as const } })),
      })),
    });
    const candidate: BlockDefinition = {
      ...store.readActiveBlock(outer)!,
      revisionId: newUuid(),
      inputs: [{ name: "count", type: "number", required: true }],
    };

    const usage = store.blockUsage(workspace, outer, candidate);
    expect(usage.map((row) => [row.tcid, row.occurrences[0]?.follows, row.problem === null])).toEqual([
      ["CUST-001", false, true],
      ["CUST-002", true, false],
    ]);
    expect(store.blockUsage(workspace, inner, candidate).map((row) => row.tcid)).toEqual(["CUST-001", "CUST-002"]);
    expect(store.readActive(caseUuid)).not.toBeNull();
  });

  it("still calls a direct reference direct", () => {
    const { outer } = seedGraph();
    expect(store.blockUsage(workspace, outer)[0]?.occurrences[0]).toMatchObject({
      occurrenceId: "flow-1",
      path: "flow-1",
      direct: true,
    });
  });

  it("falls back to direct references when the graph cannot be resolved", () => {
    const { inner, outer, caseUuid } = seedGraph();
    const broken = store.readActive(caseUuid)!;
    // Point the case at a revision of the outer block that does not exist.
    store.saveSnapshot(caseUuid, {
      ...broken,
      sections: broken.sections.map((section) => ({
        ...section,
        steps: section.steps.map((step) => ({
          ...step,
          blockRef: { ...step.blockRef!, revisionId: newUuid() },
        })),
      })),
    });

    expect(store.blockUsage(workspace, outer)[0]?.occurrences[0]?.direct).toBe(true);
    // Nothing can be said about the nested block, and nothing is invented.
    expect(store.blockUsage(workspace, inner)).toEqual([]);
  });
});

describe("portable revision history from the first save (ST-1.2)", () => {
  it("reopens v1 with zero parents and records each later base", () => {
    const uuid = store.createCase(workspace, "LOGIN-001", "Successful login");
    const first = store.saveSnapshot(uuid, definitionFor(uuid, "LOGIN-001"), {
      expectedActiveRevisionId: null,
    });
    const second = store.saveSnapshot(uuid, definitionFor(uuid, "LOGIN-001", "Renamed"), {
      expectedActiveRevisionId: first.revisionId,
    });

    const file = join(root, "workspace.sqlite");
    store.close();
    store = new WorkspaceStore(file);

    const history = store.history(uuid);
    expect(history.map((row) => row.number)).toEqual([1, 2]);
    expect(history[0]?.parents).toEqual([]);
    expect(history[0]?.baseRevisionId).toBeNull();
    expect(history[1]?.parents).toEqual([first.revisionId]);
    expect(history[1]?.baseRevisionId).toBe(first.revisionId);
    expect(history[1]?.revisionId).toBe(second.revisionId);
  });

  it("starts a duplicate as its own root rather than a child of its source", () => {
    const uuid = store.createCase(workspace, "LOGIN-001", "Successful login");
    const origin = store.saveSnapshot(uuid, definitionFor(uuid, "LOGIN-001"), {
      expectedActiveRevisionId: null,
    });
    const copy = store.duplicateCase(uuid, "LOGIN-002", "Copy");

    const history = store.history(copy);
    expect(history).toHaveLength(1);
    expect(history[0]?.parents).toEqual([]);
    expect(history[0]?.revisionId).not.toBe(origin.revisionId);
  });

  it("records the snapshot a restore copied from, under the active revision as parent", () => {
    const uuid = store.createCase(workspace, "LOGIN-001", "Successful login");
    const first = store.saveSnapshot(uuid, definitionFor(uuid, "LOGIN-001"), {
      expectedActiveRevisionId: null,
    });
    const second = store.saveSnapshot(uuid, definitionFor(uuid, "LOGIN-001", "Renamed"), {
      expectedActiveRevisionId: first.revisionId,
    });
    const restored = store.restoreRevision(uuid, first.revisionId);

    expect(restored.parents).toEqual([second.revisionId]);
    expect(restored.restoredFrom).toBe(first.revisionId);
    expect(store.history(uuid)).toHaveLength(3);
  });

  it("keeps both sides of a combination as ordered parents", () => {
    const uuid = store.createCase(workspace, "LOGIN-001", "Successful login");
    const mine = store.saveSnapshot(uuid, definitionFor(uuid, "LOGIN-001"), {
      expectedActiveRevisionId: null,
    });
    const incoming = newUuid();

    const combined = store.saveSnapshot(uuid, definitionFor(uuid, "LOGIN-001", "Combined"), {
      expectedActiveRevisionId: mine.revisionId,
      parents: [mine.revisionId, incoming],
    });

    expect(combined.parents).toEqual([mine.revisionId, incoming]);
    expect(combined.baseRevisionId).toBe(mine.revisionId);
  });

  it("publishes once when an acknowledged save is retried under the same identity", () => {
    const uuid = store.createCase(workspace, "LOGIN-001", "Successful login");
    const definition = definitionFor(uuid, "LOGIN-001");

    const saved = store.saveSnapshot(uuid, definition, {
      expectedActiveRevisionId: null,
      requestId: "save-1",
    });
    const retried = store.saveSnapshot(uuid, definition, {
      expectedActiveRevisionId: null,
      requestId: "save-1",
    });

    expect(retried.revisionId).toBe(saved.revisionId);
    expect(retried.number).toBe(1);
    expect(retried.parents).toEqual([]);
    expect(store.history(uuid)).toHaveLength(1);
    expect(store.getCase(uuid)?.activeRevisionId).toBe(saved.revisionId);
  });

  it("treats a different save identity on the same base as a separate publication", () => {
    const uuid = store.createCase(workspace, "LOGIN-001", "Successful login");
    const first = store.saveSnapshot(uuid, definitionFor(uuid, "LOGIN-001"), {
      expectedActiveRevisionId: null,
      requestId: "save-1",
    });
    const second = store.saveSnapshot(uuid, definitionFor(uuid, "LOGIN-001", "Renamed"), {
      expectedActiveRevisionId: first.revisionId,
      requestId: "save-2",
    });

    expect(second.revisionId).not.toBe(first.revisionId);
    expect(store.history(uuid)).toHaveLength(2);
  });

  it("lets one of two edits on the same base win and keeps the loser's draft", () => {
    const uuid = store.createCase(workspace, "LOGIN-001", "Successful login");
    const base = store.saveSnapshot(uuid, definitionFor(uuid, "LOGIN-001"), {
      expectedActiveRevisionId: null,
    });

    const winner = store.saveSnapshot(uuid, definitionFor(uuid, "LOGIN-001", "Winner"), {
      expectedActiveRevisionId: base.revisionId,
    });

    const losing = JSON.stringify(definitionFor(uuid, "LOGIN-001", "Loser"));
    store.saveDraft(uuid, losing, base.revisionId);
    expect(() =>
      store.saveSnapshot(uuid, definitionFor(uuid, "LOGIN-001", "Loser"), {
        expectedActiveRevisionId: base.revisionId,
      }),
    ).toThrow(StaleWriteError);

    const history = store.history(uuid);
    expect(history).toHaveLength(2);
    expect(history.filter((row) => row.active)).toHaveLength(1);
    expect(history[1]?.revisionId).toBe(winner.revisionId);
    expect(history[1]?.parents).toEqual([base.revisionId]);

    const draft = store.readDraft(uuid);
    expect(draft?.payload).toBe(losing);
    expect(draft?.baseRevisionId).toBe(base.revisionId);
    expect(store.readActive(uuid)?.name).toBe("Winner");
  });

  it("keeps an imported revision's unknown ancestry distinct from an empty root", () => {
    const other = store.createWorkspace("Second").id;
    const incoming = definitionFor(newUuid(), "LOGIN-009", "From a teammate");
    expect(store.importCase(other, incoming, null)).toBe("added");

    const imported = store.history(incoming.uuid);
    expect(imported).toHaveLength(1);
    expect(imported[0]?.parents).toBeNull();

    const mine = store.createCase(workspace, "LOGIN-001", "Mine");
    store.saveSnapshot(mine, definitionFor(mine, "LOGIN-001"), { expectedActiveRevisionId: null });
    expect(store.history(mine)[0]?.parents).toEqual([]);
  });

  it("records an actual base for the first edit of a snapshot with unknown ancestry", () => {
    const incoming = definitionFor(newUuid(), "LOGIN-009", "From a teammate");
    store.importCase(workspace, incoming, null);

    const edited = store.saveSnapshot(
      incoming.uuid,
      { ...incoming, name: "Edited here" },
      { expectedActiveRevisionId: incoming.revisionId },
    );

    expect(edited.parents).toEqual([incoming.revisionId]);
    expect(edited.baseRevisionId).toBe(incoming.revisionId);
    expect(store.history(incoming.uuid)[0]?.parents).toBeNull();
  });
});

describe("one project's view of the library (ST-4.1)", () => {
  function twoProjects(): {
    alice: ReturnType<WorkspaceStore["project"]>;
    bob: ReturnType<WorkspaceStore["project"]>;
    aliceCase: string;
    bobCase: string;
  } {
    const second = store.createWorkspace("Bob").id;
    const alice = store.project(workspace);
    const bob = store.project(second);

    // PROJ-04: separate projects can each own 0007.
    const aliceCase = alice.createCase("0007", "Alice's seven");
    const bobCase = bob.createCase("0007", "Bob's seven");
    alice.saveSnapshot(aliceCase, definitionFor(aliceCase, "0007", "Alice's seven"), {
      expectedActiveRevisionId: null,
    });
    bob.saveSnapshot(bobCase, definitionFor(bobCase, "0007", "Bob's seven"), {
      expectedActiveRevisionId: null,
    });
    return { alice, bob, aliceCase, bobCase };
  }

  it("lets two projects own the same business ID independently", () => {
    const { alice, bob, aliceCase, bobCase } = twoProjects();

    expect(aliceCase).not.toBe(bobCase);
    expect(alice.findByTcid("0007")?.uuid).toBe(aliceCase);
    expect(bob.findByTcid("0007")?.uuid).toBe(bobCase);
    expect(alice.readActive(aliceCase)?.name).toBe("Alice's seven");
    expect(bob.readActive(bobCase)?.name).toBe("Bob's seven");
    expect(alice.listCases().map((row) => row.uuid)).toEqual([aliceCase]);
    expect(bob.listCases().map((row) => row.uuid)).toEqual([bobCase]);
  });

  it("reads nothing of another project through a foreign identity", () => {
    const { alice, bobCase } = twoProjects();

    expect(alice.owns(bobCase)).toBe(false);
    expect(alice.getCase(bobCase)).toBeNull();
    expect(alice.readActive(bobCase)).toBeNull();
    expect(alice.history(bobCase)).toEqual([]);
    expect(alice.listRuns(bobCase)).toEqual([]);
    expect(alice.readDraft(bobCase)).toBeNull();
  });

  it("refuses to mutate another project through a foreign identity", () => {
    const { alice, bob, bobCase } = twoProjects();
    const before = bob.readActive(bobCase)!;

    const attempts = [
      () => alice.saveSnapshot(bobCase, { ...before, name: "Taken over" }),
      () => alice.restoreRevision(bobCase, before.revisionId),
      () => alice.duplicateCase(bobCase, "0008"),
      () => alice.setArchived(bobCase, true),
      () => alice.setMetadata(bobCase, { name: "Renamed" }),
      () => alice.saveDraft(bobCase, "{}", null),
      () => alice.discardDraft(bobCase),
    ];
    for (const attempt of attempts) expect(attempt).toThrow(ForeignToProjectError);

    // Nothing moved in the other project.
    expect(bob.readActive(bobCase)).toEqual(before);
    expect(bob.history(bobCase)).toHaveLength(1);
    expect(bob.getCase(bobCase)?.archived).toBe(false);
  });

  it("keeps restore ancestry and duplicates inside the project, across a restart", () => {
    const { alice, aliceCase } = twoProjects();
    const first = alice.history(aliceCase)[0]!;
    const second = alice.saveSnapshot(
      aliceCase,
      { ...alice.readActive(aliceCase)!, name: "Renamed" },
      { expectedActiveRevisionId: first.revisionId },
    );
    const restored = alice.restoreRevision(aliceCase, first.revisionId);
    const copy = alice.duplicateCase(aliceCase, "0009", "A copy");

    const file = join(root, "workspace.sqlite");
    store.close();
    store = new WorkspaceStore(file);
    const reopened = store.project(workspace);

    expect(restored.parents).toEqual([second.revisionId]);
    expect(restored.restoredFrom).toBe(first.revisionId);
    expect(reopened.history(aliceCase)).toHaveLength(3);

    // A duplicate starts its own history and is owned by the same project.
    expect(reopened.owns(copy)).toBe(true);
    expect(reopened.history(copy)).toHaveLength(1);
    expect(reopened.history(copy)[0]?.parents).toEqual([]);
  });

  it("keeps an archived business ID reserved in its own project only", () => {
    const { alice, bob, aliceCase } = twoProjects();
    alice.setArchived(aliceCase, true);

    expect(alice.listCases().map((row) => row.uuid)).toEqual([]);
    expect(alice.listCases({ includeArchived: true }).map((row) => row.uuid)).toEqual([aliceCase]);
    expect(() => alice.createCase("0007", "Another seven")).toThrow(DuplicateTcidError);

    // The reservation is this project's; the other keeps its own 0007 untouched.
    expect(bob.findByTcid("0007")?.name).toBe("Bob's seven");
    expect(bob.getCase(bob.findByTcid("0007")!.uuid)?.archived).toBe(false);
  });
});

describe("project summaries and case names (ST-25.1, ST-25.2)", () => {
  it("counts live content and lists the most recently opened project first", () => {
    const other = store.createWorkspace("Customer Portal").id;
    store.createCase(workspace, "ACC-001", "One");
    const archived = store.createCase(workspace, "ACC-002", "Two");
    store.setArchived(archived, true);
    store.describeWorkspace(workspace, "Everyday account checks.");
    store.markWorkspaceOpened(workspace, "2026-12-01T10:00:00.000Z");

    expect(store.summarizeWorkspaces().map((project) => project.name)).toEqual(["Practice", "Customer Portal"]);
    expect(store.summarizeWorkspaces()[0]).toMatchObject({
      description: "Everyday account checks.",
      openedAt: "2026-12-01T10:00:00.000Z",
      cases: 1,
      blocks: 0,
      suites: 0,
    });

    store.markWorkspaceOpened(other, "2026-12-02T10:00:00.000Z");
    expect(store.summarizeWorkspaces()[0]).toMatchObject({ id: other, cases: 0, description: "" });
  });

  it("renames a saved case as a new revision and keeps the earlier one", () => {
    const uuid = store.createCase(workspace, "ACC-001", "Old name");
    store.saveSnapshot(uuid, definitionFor(uuid, "ACC-001", "Old name"), { expectedActiveRevisionId: null });

    store.renameCase(uuid, "New name");

    expect(store.readActive(uuid)?.name).toBe("New name");
    expect(store.listCases(workspace)[0]?.name).toBe("New name");
    expect(store.history(uuid)).toHaveLength(2);
    expect(store.history(uuid).find((revision) => revision.active)?.note).toBe("Renamed from Old name");
  });

  it("refuses to rename over unsaved edits, and renames a case never saved", () => {
    const uuid = store.createCase(workspace, "ACC-001", "Old name");
    const saved = store.saveSnapshot(uuid, definitionFor(uuid, "ACC-001", "Old name"), { expectedActiveRevisionId: null });
    store.saveDraft(uuid, "{}", saved.revisionId);
    expect(() => store.renameCase(uuid, "New name")).toThrow("unsaved edits");
    expect(store.readActive(uuid)?.name).toBe("Old name");
    expect(store.readDraft(uuid)?.payload).toBe("{}");

    const unsaved = store.createCase(workspace, "ACC-002", "First name");
    store.renameCase(unsaved, "Better name");
    expect(store.listCases(workspace).find((row) => row.uuid === unsaved)?.name).toBe("Better name");
    expect(store.history(unsaved)).toEqual([]);
  });
});

describe("flat ordered groups inside a project (ST-4.2)", () => {
  it("saves and edits ordered suite identities without changing a legacy pin", () => {
    const first = store.createCase(workspace, "A", "First");
    const second = store.createCase(workspace, "B", "Second");
    const firstRev = store.saveSnapshot(first, definitionFor(first, "A"));
    store.saveSnapshot(second, definitionFor(second, "B"));
    const suiteUuid = store.createSuite(workspace, "LEGACY", "Legacy");
    store.saveSuite(suiteUuid, {
      schemaVersion: 1, kind: "suite", uuid: suiteUuid, id: "LEGACY", name: "Legacy", revisionId: newUuid(),
      entries: [{ caseUuid: first, revisionId: firstRev.revisionId }],
    });
    const old = store.readActiveSuite(suiteUuid)!;
    const edited = store.saveSelectionSuite(workspace, {
      suiteUuid, name: "Updated", caseUuids: [second, first, second], expectedRevisionId: old.revisionId,
    });
    expect(edited.entries.map((entry) => entry.caseUuid)).toEqual([second, first]);
    expect(edited.entries[0]?.follow).toBe(true);
    expect(edited.entries[1]).toEqual(old.entries[0]);
    expect(() => store.saveSelectionSuite(workspace, {
      suiteUuid, name: "Stale", caseUuids: [first], expectedRevisionId: old.revisionId,
    })).toThrow(StaleWriteError);
    expect(store.readActiveSuite(suiteUuid)).toEqual(edited);
    const foreign = store.createWorkspace("Other").id;
    expect(() => store.saveSelectionSuite(foreign, { name: "No", caseUuids: [first] })).toThrow();
  });
  it("deletes a case with everything that hangs off it, including a suite left empty", () => {
    const kept = store.createCase(workspace, "A", "Kept");
    const gone = store.createCase(workspace, "B", "Gone");
    store.saveSnapshot(kept, definitionFor(kept, "A"));
    store.saveSnapshot(gone, definitionFor(gone, "B"));
    store.saveDraft(gone, "{}", null);
    store.checkpointRecording(workspace, environment, "session", "{}", gone);
    const both = store.saveSelectionSuite(workspace, { name: "Both", caseUuids: [kept, gone] });
    const only = store.saveSelectionSuite(workspace, { name: "Only", caseUuids: [gone] });

    store.deleteCase(gone);

    expect(store.listCases(workspace).map((row) => row.uuid)).toEqual([kept]);
    expect(store.history(gone)).toHaveLength(0);
    expect(store.readDraft(gone)).toBeNull();
    expect(store.listRecordings(workspace)).toHaveLength(0);
    expect(store.readActiveSuite(both.uuid)?.entries.map((entry) => entry.caseUuid)).toEqual([kept]);
    expect(store.getCase(only.uuid)).toBeNull();
    expect(store.createCase(workspace, "B", "Reuses the ID")).not.toBe(gone);
    expect(() => store.deleteCase(gone)).toThrow();
  });
  it("resolves following suites at launch while preserving legacy pins and project boundaries", () => {
    const uuid = store.createCase(workspace, "A", "First");
    const first = store.saveSnapshot(uuid, definitionFor(uuid, "A"), { expectedActiveRevisionId: null });
    const suiteUuid = store.createSuite(workspace, "SUITE", "Suite");
    const suite = {
      schemaVersion: 2, kind: "suite" as const, uuid: suiteUuid, id: "SUITE", name: "Suite", revisionId: newUuid(),
      entries: [{ caseUuid: uuid, revisionId: first.revisionId, follow: true }],
    };
    store.saveSuite(suiteUuid, suite);
    const savedSuite = store.readActiveSuite(suiteUuid)!;
    expect(savedSuite.entries[0]?.follow).toBe(true);
    const before = planSuite(savedSuite, store.suiteSources(workspace), { baseUrl: "http://localhost:5174" });
    const second = store.saveSnapshot(uuid, { ...store.readActive(uuid)!, name: "Revised" }, { expectedActiveRevisionId: first.revisionId });
    const after = planSuite(savedSuite, store.suiteSources(workspace), { baseUrl: "http://localhost:5174" });
    expect(before.members[0]?.plan.revisionId).toBe(first.revisionId);
    expect(after.members[0]?.plan.revisionId).toBe(second.revisionId);
    const pinned = { ...suite, entries: [{ caseUuid: uuid, revisionId: first.revisionId }] };
    expect(planSuite(pinned, store.suiteSources(workspace), { baseUrl: "http://localhost:5174" }).members[0]?.plan.revisionId).toBe(first.revisionId);
    const other = store.createWorkspace("Other").id;
    expect(planSuite(suite, store.suiteSources(other), { baseUrl: "http://localhost:5174" }).problems).toHaveLength(1);
    store.setArchived(uuid, true);
    expect(planSuite(suite, store.suiteSources(workspace), { baseUrl: "http://localhost:5174" }).problems).toHaveLength(1);
  });
  it("returns the full ordered collection with draft and archive state, isolated by project", () => {
    const project = store.project(workspace);
    const group = project.createGroup("First");
    const ungrouped = project.createCase("A", "Ungrouped");
    const grouped = project.createCase("Z", "Grouped");
    project.moveCase(grouped, group);
    store.saveDraft(grouped, "{}", null);
    store.setArchived(ungrouped, true);
    const other = store.createWorkspace("Other").id;
    store.createCase(other, "B", "Other project");

    expect(store.collectionCases(workspace)).toEqual([
      expect.objectContaining({ uuid: grouped, groupId: group, groupName: "First", hasDraft: true, archived: false }),
      expect.objectContaining({ uuid: ungrouped, groupId: null, groupName: "Ungrouped", hasDraft: false, archived: true }),
    ]);
  });
  it("creates, renames and reorders groups, with Ungrouped always present", () => {
    const project = store.project(workspace);
    const accounts = project.createGroup("Accounts");
    const customers = project.createGroup("Customers");

    expect(project.listGroups().map((group) => group.name)).toEqual(["Accounts", "Customers"]);
    expect(() => project.createGroup("Accounts")).toThrow(DuplicateGroupError);
    expect(() => project.createGroup("   ")).toThrow();

    project.renameGroup(accounts, "Account types");
    expect(project.listGroups().map((group) => group.name)).toEqual([
      "Account types",
      "Customers",
    ]);
    expect(() => project.renameGroup(customers, "Account types")).toThrow(DuplicateGroupError);

    project.reorderGroups([customers, accounts]);
    expect(project.listGroups().map((group) => group.name)).toEqual([
      "Customers",
      "Account types",
    ]);
  });

  it("moves a case between groups without disturbing its revisions or history", () => {
    const project = store.project(workspace);
    const accounts = project.createGroup("Accounts");
    const customers = project.createGroup("Customers");

    const uuid = project.createCase("ACC-001", "Check account types");
    const first = project.saveSnapshot(uuid, definitionFor(uuid, "ACC-001"), {
      expectedActiveRevisionId: null,
    });
    const second = project.saveSnapshot(
      uuid,
      { ...project.readActive(uuid)!, name: "Renamed" },
      { expectedActiveRevisionId: first.revisionId },
    );

    expect(project.groupOf(uuid)).toBeNull();
    expect(project.ungroupedCount()).toBe(1);

    project.moveCase(uuid, accounts);
    expect(project.groupOf(uuid)).toBe(accounts);
    expect(project.listGroups().find((group) => group.id === accounts)?.cases).toBe(1);
    expect(project.ungroupedCount()).toBe(0);

    project.moveCase(uuid, customers);
    expect(project.groupOf(uuid)).toBe(customers);

    // The move changed membership and nothing else.
    expect(project.history(uuid).map((row) => row.revisionId)).toEqual([
      first.revisionId,
      second.revisionId,
    ]);
    expect(project.getCase(uuid)?.activeRevisionId).toBe(second.revisionId);
    expect(project.readActive(uuid)?.name).toBe("Renamed");
  });

  it("puts a duplicate in the same group as its source without adding a group", () => {
    const project = store.project(workspace);
    const accounts = project.createGroup("Accounts");
    const grouped = project.createCase("ACC-001", "Check account types");
    const ungrouped = project.createCase("ACC-002", "Check the sign-in page");
    for (const [uuid, tcid] of [[grouped, "ACC-001"], [ungrouped, "ACC-002"]] as const) {
      project.saveSnapshot(uuid, definitionFor(uuid, tcid), { expectedActiveRevisionId: null });
    }
    project.moveCase(grouped, accounts);

    expect(project.groupOf(project.duplicateCase(grouped, "ACC-001-COPY"))).toBe(accounts);
    expect(project.groupOf(project.duplicateCase(ungrouped, "ACC-002-COPY"))).toBeNull();
    expect(project.groupOf(grouped)).toBe(accounts);
    expect(project.listGroups()).toMatchObject([{ name: "Accounts", cases: 2 }]);
  });

  it("keeps the chosen case order within a group and puts newcomers last", () => {
    const project = store.project(workspace);
    const [first, second, third] = ["ACC-001", "ACC-002", "ACC-003"].map((tcid) => project.createCase(tcid, tcid));
    const listed = (): readonly string[] => project.listCases().map((row) => row.tcid);
    expect(listed()).toEqual(["ACC-001", "ACC-002", "ACC-003"]);

    project.reorderCases([third!, first!, second!]);
    expect(listed()).toEqual(["ACC-003", "ACC-001", "ACC-002"]);
    expect(store.collectionCases(workspace).map((row) => row.uuid)).toEqual([third, first, second]);

    project.createCase("AAA-001", "Newcomer");
    expect(listed()).toEqual(["ACC-003", "ACC-001", "ACC-002", "AAA-001"]);

    project.moveCase(first!, null);
    expect(listed()).toEqual(["ACC-003", "ACC-001", "ACC-002", "AAA-001"]);

    const accounts = project.createGroup("Accounts");
    project.moveCase(second!, accounts);
    project.reorderCases([second!]);
    project.moveCase(third!, accounts);
    const grouped = store.collectionCases(workspace).filter((row) => row.groupId === accounts);
    expect(grouped.map((row) => row.uuid)).toEqual([second, third]);
  });

  it("moves a case into a group it creates, or changes nothing when the name is taken", () => {
    const project = store.project(workspace);
    const uuid = project.createCase("ACC-001", "Check account types");

    project.moveCaseToNewGroup(uuid, "Accounts");
    const [accounts] = project.listGroups();
    expect(accounts).toMatchObject({ name: "Accounts", cases: 1 });
    expect(project.groupOf(uuid)).toBe(accounts!.id);

    expect(() => project.moveCaseToNewGroup(uuid, "Accounts")).toThrow(DuplicateGroupError);
    expect(() => project.moveCaseToNewGroup("missing", "Customers")).toThrow();
    expect(project.listGroups()).toHaveLength(1);
    expect(project.groupOf(uuid)).toBe(accounts!.id);
  });

  it("shows what a removal would move and sends the cases to the chosen destination", () => {
    const project = store.project(workspace);
    const accounts = project.createGroup("Accounts");
    const customers = project.createGroup("Customers");

    const first = project.createCase("ACC-001", "One");
    const second = project.createCase("ACC-002", "Two");
    project.moveCase(first, accounts);
    project.moveCase(second, accounts);

    expect(project.groupRemovalPreview(accounts)).toEqual({ moving: 2 });

    project.removeGroup(accounts, customers);
    expect(project.listGroups().map((group) => group.name)).toEqual(["Customers"]);
    expect(project.groupOf(first)).toBe(customers);
    expect(project.groupOf(second)).toBe(customers);
  });

  it("defaults a removal to Ungrouped and refuses a destination that is not a group here", () => {
    const project = store.project(workspace);
    const other = store.project(store.createWorkspace("Second").id);
    const accounts = project.createGroup("Accounts");
    const elsewhere = other.createGroup("Elsewhere");

    const uuid = project.createCase("ACC-001", "One");
    project.moveCase(uuid, accounts);

    expect(() => project.removeGroup(accounts, elsewhere)).toThrow();
    expect(() => project.removeGroup(accounts, accounts)).toThrow();
    expect(project.groupOf(uuid)).toBe(accounts);

    project.removeGroup(accounts);
    expect(project.groupOf(uuid)).toBeNull();
    expect(project.ungroupedCount()).toBe(1);
    expect(project.listGroups()).toEqual([]);
  });

  it("keeps groups and membership inside their own project", () => {
    const project = store.project(workspace);
    const other = store.project(store.createWorkspace("Second").id);

    const mine = project.createGroup("Accounts");
    other.createGroup("Accounts");
    const theirs = other.createCase("ACC-001", "Theirs");

    expect(project.listGroups()).toHaveLength(1);
    expect(other.listGroups()).toHaveLength(1);
    expect(project.listGroups()[0]?.id).not.toBe(other.listGroups()[0]?.id);

    expect(() => project.moveCase(theirs, mine)).toThrow(ForeignToProjectError);
    expect(other.groupOf(theirs)).toBeNull();
  });

  it("keeps groups through a restart and leaves a new case Ungrouped", () => {
    const project = store.project(workspace);
    const accounts = project.createGroup("Accounts");
    const uuid = project.createCase("ACC-001", "One");
    project.moveCase(uuid, accounts);

    const file = join(root, "workspace.sqlite");
    store.close();
    store = new WorkspaceStore(file);
    const reopened = store.project(workspace);

    expect(reopened.listGroups().map((group) => group.name)).toEqual(["Accounts"]);
    expect(reopened.groupOf(uuid)).toBe(accounts);

    const fresh = reopened.createCase("ACC-002", "Two");
    expect(reopened.groupOf(fresh)).toBeNull();
  });
});

describe("deleting a project (PROJ-01)", () => {
  function contents(): Record<string, unknown[]> {
    const database = new DatabaseSync(join(root, "workspace.sqlite"), { readOnly: true });
    try {
      const tables = database.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[];
      return Object.fromEntries(tables.map(({ name }) => [name, database.prepare(`SELECT * FROM "${name}"`).all()]));
    } finally {
      database.close();
    }
  }

  function fill(projectId: string, environmentId: string, prefix: string): void {
    const project = store.project(projectId, environmentId);
    const uuid = store.createCase(projectId, "LOGIN-001", "Login");
    const { revisionId } = store.saveSnapshot(uuid, definitionFor(uuid, "LOGIN-001"));
    project.moveCase(uuid, project.createGroup("Accounts"));
    store.saveSelectionSuite(projectId, { name: "Smoke", caseUuids: [uuid] });
    store.saveDraft(uuid, "{}", revisionId);
    store.recordRun(runIn(environmentId, uuid, revisionId, `${prefix}-run`, `/evidence/${prefix}.png`));
    store.createBatch({
      batchId: `${prefix}-batch`, workspaceId: projectId, environmentId, startedAt: "2026-12-29T00:00:00Z",
      ownerPid: process.pid, frozen: "{}", rows: [],
    });
    store.finishBatch(`${prefix}-batch`, "finished", "2026-12-29T00:01:00Z");
    store.checkpointRecording(projectId, environmentId, `${prefix}-recording`, "{}", null);
    project.saveValue({ handle: `${prefix}-value`, localName: "Email", role: "username", field: "Email" });
    project.bindCredential({ id: "cred_1", role: "username", site: "/", field: "Email" }, `${prefix}-value`);
    store.rememberPortableIds(projectId, [{ portableId: "shared", localId: uuid, kind: "case" }]);
    store.recordAncestry([{ entityId: uuid, revisionId, parentRevisionIds: [] }]);
  }

  it("removes everything it owns, names what to erase and leaves the other project exactly as it was", () => {
    fill(workspace, environment, "kept");
    const before = contents();
    const doomed = store.createWorkspace("Doomed").id;
    fill(doomed, useEnvironment(store, doomed), "doomed");

    expect(store.deleteWorkspace(doomed)).toEqual({ evidence: ["/evidence/doomed.png"], handles: ["doomed-value"] });

    expect(contents()).toEqual(before);
    expect(() => store.deleteWorkspace(doomed)).toThrow("no longer here");
  });

  it("refuses while a run is still going and changes nothing", () => {
    fill(workspace, environment, "kept");
    store.createBatch({
      batchId: "going", workspaceId: workspace, environmentId: environment, startedAt: "2026-12-29T00:00:00Z",
      ownerPid: process.pid, frozen: "{}", rows: [],
    });
    const before = contents();
    expect(() => store.deleteWorkspace(workspace)).toThrow("still going");
    expect(contents()).toEqual(before);
  });
});

describe("environments in a project (ENV-01, ST-28.2)", () => {
  const SIT = { name: "SIT", baseUrl: "https://sit.example.test", sites: ["https://login.example.test"] };

  it("starts a project without one and selects nothing by itself", () => {
    const fresh = store.createWorkspace("Fresh");
    expect(fresh.selectedEnvironmentId).toBeNull();
    expect(store.listEnvironments(fresh.id)).toEqual([]);
    store.createEnvironment(fresh.id, SIT);
    expect(store.selectedEnvironment(fresh.id)).toBeNull();
  });

  it("trims names, refuses the same name in another case and frees it after deletion", () => {
    const first = store.createEnvironment(workspace, { ...SIT, name: "  SIT " });
    expect(store.readEnvironment(first)?.name).toBe("SIT");
    expect(() => store.createEnvironment(workspace, { ...SIT, name: "sit" })).toThrow("SIT is already an environment");
    expect(() => store.updateEnvironment(environment, { ...SIT, name: "Sit" })).toThrow("SIT is already an environment");
    store.archiveEnvironment(first, true);
    expect(() => store.createEnvironment(workspace, SIT)).toThrow("archived environment");
    store.deleteEnvironment(first);
    expect(store.createEnvironment(workspace, SIT)).not.toBe(first);
  });

  it.each([
    ["an empty name", { name: "  " }],
    ["a path", { baseUrl: "https://sit.example.test/app" }],
    ["another scheme", { baseUrl: "ftp://sit.example.test" }],
    ["a password", { baseUrl: "https://qa:secret@sit.example.test" }],
    ["no scheme", { baseUrl: "sit.example.test" }],
    ["an unsafe extra site", { sites: ["javascript:alert(1)"] }],
  ])("refuses %s and writes nothing", (_label, wrong) => {
    expect(() => store.createEnvironment(workspace, { ...SIT, ...wrong })).toThrow(InvalidEnvironment);
    expect(store.listEnvironments(workspace)).toHaveLength(1);
  });

  it("changes the name and address together, keeping the identity, results, draft and revision", () => {
    const uuid = store.createCase(workspace, "LOGIN-001", "Login");
    const { revisionId } = store.saveSnapshot(uuid, definitionFor(uuid, "LOGIN-001"));
    store.saveDraft(uuid, "{\"unsaved\":true}", revisionId);
    store.recordRun(runIn(environment, uuid, revisionId, "before"));

    store.updateEnvironment(environment, { name: "APIC", baseUrl: "https://apic.example.test/", sites: [] });

    expect(store.selectedEnvironment(workspace)).toMatchObject({ id: environment, name: "APIC", baseUrl: "https://apic.example.test", runs: 1 });
    expect(store.latestRun(uuid, environment)).toMatchObject({ runId: "before", environmentLabel: "LOCAL", baseUrl: "http://127.0.0.1:5174" });
    expect(store.getCase(uuid)?.activeRevisionId).toBe(revisionId);
    expect(store.readDraft(uuid)?.payload).toBe("{\"unsaved\":true}");
  });

  describe("sites shared between environments", () => {
    const LOGIN = "https://login.example.test";
    const PAY = "https://pay.example.test";
    let sit: string;
    const sitesOf = (id: string) => store.readEnvironment(id)!.sites;

    beforeEach(() => {
      sit = store.createEnvironment(workspace, { ...SIT, sites: [] }, { reviewed: false });
    });

    it("adds one site to every chosen environment without approving an imported one", () => {
      store.saveSite(workspace, { site: `${LOGIN}/`, replaces: null, environmentIds: [environment, sit] });
      expect([sitesOf(environment), sitesOf(sit)]).toEqual([[LOGIN], [LOGIN]]);
      expect(store.readEnvironment(sit)?.reviewed).toBe(false);
    });

    it("changes the address and where it is used in one save, leaving other sites alone", () => {
      store.saveSite(workspace, { site: LOGIN, replaces: null, environmentIds: [environment, sit] });
      store.saveSite(workspace, { site: "https://help.example.test", replaces: null, environmentIds: [environment] });
      store.saveSite(workspace, { site: PAY, replaces: LOGIN, environmentIds: [sit] });
      expect([sitesOf(environment), sitesOf(sit)]).toEqual([["https://help.example.test"], [PAY]]);
      store.removeSite(workspace, PAY);
      expect([sitesOf(environment), sitesOf(sit)]).toEqual([["https://help.example.test"], []]);
    });

    it("skips an environment whose base URL is that site", () => {
      store.saveSite(workspace, { site: SIT.baseUrl, replaces: null, environmentIds: [environment, sit] });
      expect([sitesOf(environment), sitesOf(sit)]).toEqual([[SIT.baseUrl], []]);
    });

    it("refuses a page path, a repeat, no environment, another project's environment and a base URL, writing nothing", () => {
      store.saveSite(workspace, { site: LOGIN, replaces: null, environmentIds: [sit] });
      const other = store.createEnvironment(store.createWorkspace("Second").id, { ...SIT, sites: [] });
      for (const [change, reason] of [
        [{ site: `${PAY}/checkout`, environmentIds: [sit] }, "Enter only the site"],
        [{ site: LOGIN, environmentIds: [environment] }, "already in the list"],
        [{ site: PAY, environmentIds: [] }, "Choose at least one environment"],
        [{ site: PAY, environmentIds: [sit, other] }, "no longer in this project"],
        [{ site: SIT.baseUrl, environmentIds: [sit] }, "already the base URL"],
      ] as const) {
        expect(() => store.saveSite(workspace, { replaces: null, ...change })).toThrow(reason);
      }
      expect([sitesOf(environment), sitesOf(sit), sitesOf(other)]).toEqual([[], [LOGIN], []]);
    });
  });

  it("remembers one selection per project through two restarts, with the same case ID in both", () => {
    const other = store.createWorkspace("Second").id;
    const sit = useEnvironment(store, other, SIT.baseUrl, { name: "SIT" });
    for (const project of [workspace, other]) {
      const uuid = store.createCase(project, "LOGIN-001", "Login");
      store.saveSnapshot(uuid, definitionFor(uuid, "LOGIN-001"));
    }
    const uat = store.createEnvironment(workspace, { name: "UAT", baseUrl: "https://uat.example.test", sites: [] });
    store.selectEnvironment(workspace, uat);

    for (let restart = 0; restart < 2; restart += 1) {
      store.close();
      store = new WorkspaceStore(join(root, "workspace.sqlite"));
      expect(store.selectedEnvironment(workspace)?.id).toBe(uat);
      expect(store.selectedEnvironment(other)?.id).toBe(sit);
      expect(store.listCases(workspace)).toHaveLength(1);
    }
    expect(() => store.selectEnvironment(workspace, sit)).toThrow("no longer in this project");
  });

  it("changes no case when the selection changes", () => {
    const uuid = store.createCase(workspace, "LOGIN-001", "Login");
    store.saveSnapshot(uuid, definitionFor(uuid, "LOGIN-001"));
    const before = store.history(uuid);
    store.selectEnvironment(workspace, store.createEnvironment(workspace, SIT));
    expect(store.history(uuid)).toEqual(before);
  });

  it("archives with its history, leaves nothing selected and restores the same environment", () => {
    const uuid = store.createCase(workspace, "LOGIN-001", "Login");
    const { revisionId } = store.saveSnapshot(uuid, definitionFor(uuid, "LOGIN-001"));
    store.recordRun(runIn(environment, uuid, revisionId, "kept"));

    store.archiveEnvironment(environment, true);
    expect(store.selectedEnvironment(workspace)).toBeNull();
    expect(() => store.selectEnvironment(workspace, environment)).toThrow("is archived");
    expect(store.findRuns(workspace, { environmentId: environment }).map((run) => run.runId)).toEqual(["kept"]);

    store.archiveEnvironment(environment, false);
    expect(store.selectedEnvironment(workspace)).toBeNull();
    store.selectEnvironment(workspace, environment);
    expect(store.latestRun(uuid, environment)?.runId).toBe("kept");
  });

  it("deletes only its own results and connections, and a new one with that name starts empty", () => {
    const sit = store.createEnvironment(workspace, SIT);
    const uuid = store.createCase(workspace, "LOGIN-001", "Login");
    const { revisionId } = store.saveSnapshot(uuid, definitionFor(uuid, "LOGIN-001"));
    store.recordRun(runIn(environment, uuid, revisionId, "local", "/evidence/local.png"));
    store.recordRun(runIn(sit, uuid, revisionId, "sit", "/evidence/sit.png"));
    const [local, other] = [store.project(workspace), store.project(workspace, sit)];
    local.saveValue({ handle: "vault_shared", localName: "Email", role: "username", field: "Email" });
    for (const project of [local, other]) project.bindCredential({ id: "cred_1", role: "username", site: "/", field: "Email" }, "vault_shared");

    expect(store.deleteEnvironment(sit)).toEqual(["/evidence/sit.png"]);

    expect(store.readRun("sit")).toBeNull();
    expect(store.latestRun(uuid, environment)?.runId).toBe("local");
    expect(local.listValues()).toHaveLength(1);
    expect(local.credentialFor("cred_1", "/")?.handle).toBe("vault_shared");
    expect(store.getCase(uuid)?.activeRevisionId).toBe(revisionId);

    const again = store.createEnvironment(workspace, SIT);
    expect(store.latestRun(uuid, again)).toBeNull();
    expect(store.project(workspace, again).listCredentials()).toEqual([]);
  });

  it("refuses to delete one with a run in progress or a recording waiting", () => {
    store.createBatch({
      batchId: "going", workspaceId: workspace, environmentId: environment, startedAt: "2026-12-29T00:00:00Z",
      ownerPid: process.pid, frozen: "{}", rows: [],
    });
    expect(() => store.deleteEnvironment(environment)).toThrow("still going");
    store.finishBatch("going", "finished", "2026-12-29T00:01:00Z");
    store.checkpointRecording(workspace, environment, "waiting", "{}", null);
    expect(() => store.deleteEnvironment(environment)).toThrow("unfinished recording");
    store.discardRecording("waiting");
    store.deleteEnvironment(environment);
    expect(store.listEnvironments(workspace)).toEqual([]);
  });
});

describe("saved values bound to a project (CRED-01, ST-6.1)", () => {
  const root = mkdtempSync(join(tmpdir(), "atomy-credentials-"));
  let store: WorkspaceStore;
  let workspace: string;
  let environment: string;

  const PORTAL = "https://portal.example.test";

  beforeEach(() => {
    store = new WorkspaceStore(join(root, "workspace.sqlite"));
    workspace = store.createWorkspace("Practice").id;
    environment = useEnvironment(store, workspace, PORTAL);
  });

  afterEach(() => {
    store.close();
    rmSync(join(root, "workspace.sqlite"), { force: true });
  });

  const reference = (id: string, overrides: Partial<CredentialReference> = {}): CredentialReference => ({
    id,
    role: "username",
    site: PORTAL,
    field: "Email",
    ...overrides,
  });

  function connect(project: ProjectView, needed: CredentialReference, localName: string, handle = newSecretHandle()): string {
    project.saveValue({ handle, localName, role: needed.role, field: needed.field });
    project.bindCredential(needed, handle);
    return handle;
  }

  const identity = (seed: string): string => newCredentialId(() => seed.repeat(32).slice(0, 32));

  it("binds a portable identity to one local entry inside one project", async () => {
    const secrets = new FakeProtectedStore();
    const project = store.project(workspace);
    const id = identity("a");
    const handle = newSecretHandle();

    await secrets.write(handle, "admin@example.test");
    connect(project, reference(id), "Admin email", handle);

    expect(project.listCredentials()).toEqual([
      {
        referenceId: id,
        localName: "Admin email",
        role: "username",
        site: "https://portal.example.test",
        field: "Email",
        handle,
      },
    ]);
    expect(await secrets.use(handle)).toBe("admin@example.test");
  });

  it("never binds two references by their shared name", async () => {
    const project = store.project(workspace);
    const first = identity("a");
    const second = identity("b");

    connect(project, reference(first), "Admin email");
    connect(project, reference(second), "Admin email");

    const entries = project.listCredentials();
    expect(entries).toHaveLength(2);
    expect(entries[0]?.handle).not.toBe(entries[1]?.handle);
    expect(project.credentialFor(first, PORTAL)?.handle).not.toBe(project.credentialFor(second, PORTAL)?.handle);
  });

  it("keeps each project's mappings to itself", () => {
    const other = store.createWorkspace("Second project").id;
    const id = identity("a");

    useEnvironment(store, other, PORTAL);
    connect(store.project(workspace), reference(id), "Admin email");

    expect(store.project(other).credentialFor(id, PORTAL)).toBeNull();
    expect(store.project(other).listCredentials()).toEqual([]);
  });

  it("keeps every mapping through a rename", () => {
    const project = store.project(workspace);
    const id = identity("a");
    const handle = newSecretHandle();
    connect(project, reference(id), "Admin email", handle);

    project.renameValue(handle, "Portal administrator");

    expect(project.credentialFor(id, PORTAL)).toMatchObject({ localName: "Portal administrator", handle, referenceId: id });
    expect(() => project.renameValue(handle, "  ")).toThrow("needs a local name");
  });

  it("applies an update on the next use without changing the mapping", async () => {
    const secrets = new FakeProtectedStore();
    const project = store.project(workspace);
    const id = identity("a");
    const handle = newSecretHandle();

    await secrets.write(handle, "first-value");
    connect(project, reference(id), "Admin email", handle);
    await secrets.write(handle, "second-value");

    expect(project.credentialFor(id, PORTAL)?.handle).toBe(handle);
    expect(await secrets.use(handle)).toBe("second-value");
  });

  it("deletes a value from every environment that used it", () => {
    const project = store.project(workspace);
    const sit = store.project(workspace, store.createEnvironment(workspace, { name: "SIT", baseUrl: "https://sit.example.test", sites: [] }));
    const id = identity("a");
    const handle = connect(project, reference(id), "Admin email");
    sit.bindCredential(reference(id, { site: "/" }), handle);

    project.deleteValue(handle);

    expect(project.listValues()).toEqual([]);
    expect(project.listCredentials()).toEqual([]);
    expect(sit.listCredentials()).toEqual([]);
  });

  it("keeps each environment's connections apart and disconnects only one", () => {
    const local = store.project(workspace);
    const sit = store.project(workspace, store.createEnvironment(workspace, { name: "SIT", baseUrl: "https://sit.example.test", sites: [] }));
    const id = identity("a");
    const handle = connect(local, reference(id), "Admin email");

    expect(sit.credentialFor(id, "/")).toBeNull();
    expect(sit.sharedReference(handle, "/")).toBe(id);
    sit.bindCredential(reference(id, { site: "/" }), handle);
    expect(sit.credentialFor(id, "https://sit.example.test/login")?.handle).toBe(handle);
    expect(local.environmentsUsing(handle).map(({ name }) => name)).toEqual(["LOCAL", "SIT"]);

    sit.unlinkValue(handle);
    expect(sit.credentialFor(id, "/")).toBeNull();
    expect(local.credentialFor(id, PORTAL)?.handle).toBe(handle);
    expect(sit.listValues()).toHaveLength(1);
  });

  it("follows the environment's own address when its base URL changes", () => {
    const project = store.project(workspace);
    const id = identity("a");
    const partner = "https://sign-in.example.test";
    connect(project, reference(id), "Admin email");
    connect(project, reference(id, { site: partner }), "Partner email");

    store.updateEnvironment(environment, { name: "APIC", baseUrl: "https://apic.example.test", sites: [partner] });

    expect(project.listCredentials().map(({ site, localName }) => [site, localName])).toEqual([
      ["https://apic.example.test", "Admin email"],
      [partner, "Partner email"],
    ]);
  });

  it("survives a restart with the mapping intact", async () => {
    const secrets = new FakeProtectedStore();
    const project = store.project(workspace);
    const id = identity("a");
    const handle = newSecretHandle();

    await secrets.write(handle, "admin@example.test");
    connect(project, reference(id), "Admin email", handle);

    const file = join(root, "workspace.sqlite");
    store.close();
    store = new WorkspaceStore(file);

    const reopened = store.project(store.listWorkspaces()[0]!.id);
    expect(reopened.credentialFor(id, PORTAL)).toMatchObject({ localName: "Admin email", handle });
    // CRED-01: an approved binding is used across restarts without a prompt.
    expect(await secrets.use(handle)).toBe("admin@example.test");
    expect(secrets.prompts).toBe(0);
  });

  it("keeps one reference bound separately at each site it runs against", () => {
    const project = store.project(workspace);
    const id = identity("a");
    const staging = "https://staging.example.test";
    connect(project, reference(id), "Admin email", "vault_live");
    connect(project, reference(id, { site: staging }), "Staging email", "vault_staging");

    expect(project.credentialFor(id, `${staging}/login`)?.handle).toBe("vault_staging");
    expect(project.credentialFor(id, "https://portal.example.test")?.handle).toBe("vault_live");
    expect(project.credentialFor(id, "https://elsewhere.example.test")).toBeNull();
    project.unlinkValue("vault_staging");
    expect(project.listCredentials().map((entry) => entry.localName)).toEqual(["Admin email"]);
  });

  it("asks for authentication only when the store is told to, and reports a refusal", async () => {
    const handle = newSecretHandle();
    const refused = new FakeProtectedStore({ authenticate: () => false });
    await refused.write(handle, "admin@example.test");

    await expect(refused.authenticate("manage it")).rejects.toThrow(AuthenticationRefused);
    expect(refused.prompts).toBe(1);
    expect(await refused.use(handle)).toBe("admin@example.test");
  });

  it("stores nothing while locked or on a computer it cannot protect", async () => {
    const locked = new FakeProtectedStore({ locked: true });
    expect((await locked.status()).state).toBe("locked");
    await expect(locked.write(newSecretHandle(), "x")).rejects.toThrow(SecretStoreUnavailable);
    await expect(locked.use(newSecretHandle())).rejects.toThrow("locked");

    const none = new NoProtectedStore();
    expect((await none.status()).state).toBe("unsupported");
    await expect(none.write()).rejects.toThrow(SecretStoreUnavailable);
  });
});

describe("checkpointing a recording (REC-05, ST-8.2)", () => {
  const root = mkdtempSync(join(tmpdir(), "atomy-recordings-"));
  let store: WorkspaceStore;
  let workspace: string;
  let environment: string;

  beforeEach(() => {
    store = new WorkspaceStore(join(root, "workspace.sqlite"));
    workspace = store.createWorkspace("Practice").id;
    environment = useEnvironment(store, workspace);
  });

  afterEach(() => {
    store.close();
    rmSync(join(root, "workspace.sqlite"), { force: true });
  });

  const payload = (instructions: number): string =>
    JSON.stringify({
      sessionId: "session-1",
      kind: "case",
      startPath: "http://127.0.0.1:5174/login",
      boundaries: Array.from({ length: instructions }, (_, index) => ({
        from: index + 1,
        to: index + 1,
        text: `Step ${index + 1}`,
      })),
      steps: [],
    });

  it("keeps the latest checkpoint for a session, not a pile of them", () => {
    store.checkpointRecording(workspace, environment, "session-1", payload(1), null);
    store.checkpointRecording(workspace, environment, "session-1", payload(2), null);

    const stored = store.listRecordings(workspace);
    expect(stored).toHaveLength(1);
    expect(JSON.parse(stored[0]!.payload).boundaries).toHaveLength(2);
  });

  it("keeps one project's recordings out of another's", () => {
    const other = store.createWorkspace("Second project").id;
    store.checkpointRecording(workspace, environment, "session-1", payload(1), null);

    expect(store.listRecordings(other)).toEqual([]);
    expect(store.listRecordings(workspace)).toHaveLength(1);
  });

  it("survives a restart and reads back exactly what was written", () => {
    store.checkpointRecording(workspace, environment, "session-1", payload(2), null);
    const file = join(root, "workspace.sqlite");
    store.close();
    store = new WorkspaceStore(file);

    const recovered = store.readRecording("session-1");
    expect(recovered?.payload).toBe(payload(2));
    expect(recovered?.caseUuid).toBeNull();
    expect(store.readRecording("session-missing")).toBeNull();
  });

  it("keeps both sides of an interrupted edit, and whose case it belongs to", () => {
    // REC-04 / MVP-14: the position and the operations the edit would replace are
    // checkpointed with the recording, so the original is recoverable.
    const edit = JSON.stringify({
      sessionId: "session-2",
      kind: "case",
      startPath: null,
      boundaries: [{ from: 1, to: 1, text: "Replace the customer click" }],
      steps: [],
      edit: {
        caseUuid: "case-7",
        boundary: "replace",
        stepId: "open-customer",
        replacing: ["open-customer"],
      },
    });
    store.checkpointRecording(workspace, environment, "session-2", edit, "case-7");

    const recovered = store.readRecording("session-2")!;
    expect(recovered.caseUuid).toBe("case-7");
    const payload = JSON.parse(recovered.payload) as { edit: Record<string, unknown> };
    expect(payload.edit).toEqual({
      caseUuid: "case-7",
      boundary: "replace",
      stepId: "open-customer",
      replacing: ["open-customer"],
    });
    expect(store.listRecordings(workspace)[0]?.caseUuid).toBe("case-7");
  });

  it("saves and reads back a breakpoint without turning it into content", () => {
    // MVP-32: Pause before is a saved property of an operation, not a step.
    const uuid = store.createCase(workspace, "PAUSE-001", "Has a breakpoint");
    store.saveSnapshot(
      uuid,
      {
        schemaVersion: 1,
        kind: "case",
        uuid,
        id: "PAUSE-001",
        name: "Has a breakpoint",
        revisionId: "33333333-3333-4333-8333-333333333333",
        sections: [
          {
            id: "main",
            name: "Main",
            steps: [
              { id: "open", kind: "action", enabled: true, action: "goto", value: "http://127.0.0.1:5174/login" },
              {
                id: "sign-in",
                kind: "action",
                enabled: true,
                action: "click",
                target: { role: "button", name: "Sign in" },
                pauseBefore: true,
              },
            ],
          },
        ],
      },
      { expectedActiveRevisionId: null },
    );

    const saved = store.readActive(uuid)!;
    expect(saved.sections[0]!.steps).toHaveLength(2);
    expect(saved.sections[0]!.steps[1]!.pauseBefore).toBe(true);
    expect(saved.sections[0]!.steps[0]!.pauseBefore).toBeUndefined();
  });

  it("clears the temporary state on discard", () => {
    store.checkpointRecording(workspace, environment, "session-1", payload(1), null);
    store.discardRecording("session-1");

    expect(store.readRecording("session-1")).toBeNull();
    expect(store.listRecordings(workspace)).toEqual([]);
    // Discarding something already gone is not an error.
    store.discardRecording("session-1");
  });
});

describe("publishing a reviewed shared block (ST-12.3, MVP-28)", () => {
  function signIn(uuid: string, label: string): BlockDefinition {
    return {
      schemaVersion: 1,
      kind: "block",
      uuid,
      id: "BLK-LOGIN",
      name: "Login",
      revisionId: newUuid(),
      inputs: [],
      steps: [{ id: "press", kind: "action", enabled: true, action: "click", target: { role: "button", name: label } }],
    };
  }

  function seed() {
    const blockUuid = store.createBlock(workspace, "BLK-LOGIN", "Login");
    const revisionId = store.saveBlock(blockUuid, signIn(blockUuid, "Sign in")).revisionId;
    const add = (tcid: string, follow: "latest" | "pinned") => {
      const uuid = store.createCase(workspace, tcid, tcid);
      const saved = store.saveSnapshot(uuid, {
        ...definitionFor(uuid, tcid),
        sections: [{
          id: "main",
          name: "Main",
          steps: [{ id: "use", kind: "block", enabled: true, occurrenceId: "use", blockRef: { uuid: blockUuid, revisionId, follow } }],
        }],
      });
      return { uuid, revisionId: saved.revisionId };
    };
    const follower = add("F-1", "latest");
    const pinned = add("P-1", "pinned");
    for (const [run, item] of [["follower", follower], ["pinned", pinned]] as const) {
      store.recordRun({
        runId: run, caseUuid: item.uuid, revisionId: item.revisionId, tcid: run, caseName: run,
        environmentId: environment, environmentLabel: "LOCAL", baseUrl: "http://127.0.0.1", startedAt: "2026-12-22T00:00:00Z",
        durationMs: 1, outcome: "failed", reason: null, datasetRowId: null, profile: null, browser: null,
        blockPins: ["use"],
        steps: [{ occurrence: `${item.uuid}/main/use/press`, stepId: "use/press", instruction: "Click Sign in.", status: "failed", durationMs: 1, blockRevisionIds: [revisionId] }],
      });
    }
    const candidate = { ...store.readActiveBlock(blockUuid)!, steps: signIn(blockUuid, "Continue").steps };
    return { blockUuid, revisionId, follower, pinned, candidate, add };
  }

  it("marks only followers for another run and keeps the old expansion", () => {
    const { follower, pinned, candidate } = seed();
    const review = store.reviewBlock(workspace, candidate);
    expect([review.following.map((row) => row.tcid), review.pinned.map((row) => row.tcid)]).toEqual([["F-1"], ["P-1"]]);
    expect(store.latestRun(follower.uuid, environment)?.stale).toBe(false);

    store.publishBlock(workspace, candidate, review.token);

    expect(store.latestRun(follower.uuid, environment)?.stale).toBe(true);
    expect(store.latestRun(pinned.uuid, environment)?.stale).toBe(false);
    expect(store.findRuns(workspace).map((run) => [run.runId, run.stale]).sort()).toEqual([["follower", true], ["pinned", false]]);
    expect(store.readRun("follower")?.steps[0]?.instruction).toBe("Click Sign in.");
    expect(store.getCase(follower.uuid)?.activeRevisionId).toBe(follower.revisionId);
  });

  it("refuses a preview that the affected cases have moved past", () => {
    const { blockUuid, revisionId, candidate, add } = seed();
    const review = store.reviewBlock(workspace, candidate);
    add("F-2", "latest");

    expect(() => store.publishBlock(workspace, candidate, review.token)).toThrow("Review the block again");
    expect(store.readActiveBlock(blockUuid)?.revisionId).toBe(revisionId);
  });
});

describe("blocks created while editing a case (ST-25.3, MVP-27)", () => {
  const block = (id: string, steps: BlockDefinition["steps"]): BlockDefinition => ({
    schemaVersion: 1,
    kind: "block",
    uuid: newUuid(),
    id,
    name: id,
    revisionId: newUuid(),
    inputs: [],
    steps,
  });
  const click = (name: string) => ({ id: name, kind: "action" as const, enabled: true, action: "click" as const, target: { name } });
  const use = (target: BlockDefinition) => ({
    id: `${target.id}-1`,
    kind: "block" as const,
    enabled: true,
    occurrenceId: `${target.id}-1`,
    blockRef: { uuid: target.uuid, revisionId: target.revisionId, id: target.id, name: target.name, follow: "latest" as const },
    bindings: {},
  });
  const caseUsing = (steps: BlockDefinition["steps"]): CaseDefinition => ({
    ...definitionFor(newUuid(), "ACC-001"),
    sections: [{ id: "main", name: "Main", steps }],
  });

  it("publishes only the blocks the case still uses, including one inside another", () => {
    const inner = block("inner", [click("Open")]);
    const outer = block("outer", [use(inner), click("Next")]);
    const undone = block("undone", [click("Gone")]);

    store.publishNewBlocks(workspace, caseUsing([use(outer)]), [inner, outer, undone]);

    expect(store.listCases(workspace, { kind: "block" }).map((row) => row.name).sort()).toEqual(["inner", "outer"]);
    expect(store.readActiveBlock(outer.uuid)?.revisionId).toBe(outer.revisionId);
    expect(store.blockResolver()(use(inner).blockRef)?.steps).toHaveLength(1);
  });

  it("publishes once when the case is saved again, and avoids an ID already taken", () => {
    store.createCase(workspace, "login", "A case called login");
    const login = block("login", [click("Sign in")]);
    const definition = caseUsing([use(login)]);

    store.publishNewBlocks(workspace, definition, [login]);
    store.publishNewBlocks(workspace, definition, [login]);

    const rows = store.listCases(workspace, { kind: "block" });
    expect(rows).toHaveLength(1);
    expect(rows[0]?.tcid).not.toBe("login");
    expect(store.history(login.uuid)).toHaveLength(1);
  });
});

describe("portable revision graphs (ST-15.1, MVP-23)", () => {
  function snapshot(uuid: string, revisionId = newUuid(), name = "Successful login"): CaseDefinition {
    return { ...definitionFor(uuid, "LOGIN-001", name), revisionId };
  }
  const record = (entityId: string, revisionId: string, parentRevisionIds: readonly string[] | null) => ({
    entityId,
    revisionId,
    parentRevisionIds,
  });

  it("keeps a verified chain across revisions whose contents were not sent", () => {
    const uuid = newUuid();
    const [first, omitted, latest] = [newUuid(), newUuid(), newUuid()];
    store.recordHistory({
      snapshots: [snapshot(uuid, latest)],
      history: [record(uuid, latest, [omitted]), record(uuid, omitted, [first]), record(uuid, first, [])],
    });

    expect(store.readRevision(omitted)).toBeNull();
    expect([...ancestorsOf(latest, (id) => store.lineage(id))].sort()).toEqual([first, omitted].sort());
    expect(store.exportHistory([latest])).toHaveLength(3);
  });

  it("leaves legacy ancestry unknown", () => {
    const uuid = newUuid();
    const legacy = snapshot(uuid);
    store.recordHistory({ snapshots: [legacy] });
    expect(store.lineage(legacy.revisionId)?.parentRevisionIds).toBeNull();
  });

  it.each([
    ["a self link", (uuid: string, a: string, b: string) => [record(uuid, a, [a]), record(uuid, b, [])], "itself"],
    ["a cycle", (uuid: string, a: string, b: string) => [record(uuid, a, [b]), record(uuid, b, [a])], "own ancestor"],
    [
      "a parent from another item",
      (uuid: string, a: string, b: string) => [record(uuid, a, [b]), record(newUuid(), b, [])],
      "another item",
    ],
    ["an undeclared parent", (uuid: string, a: string, b: string) => [record(uuid, a, [b])], "undeclared parent"],
    [
      "contradictory records",
      (uuid: string, a: string) => [record(uuid, a, []), record(uuid, a, null)],
      "contradictory",
    ],
    ["a missing record", () => [], "no history record"],
    ["a malformed record", (uuid: string, a: string) => [{ entityId: uuid, revisionId: a }], "malformed"],
  ])("rejects %s without writing anything", (_name, historyFor, reason) => {
    const uuid = newUuid();
    const [a, b] = [newUuid(), newUuid()];
    expect(() => store.recordHistory({ snapshots: [snapshot(uuid, a)], history: historyFor(uuid, a, b) })).toThrow(
      reason,
    );
    expect(store.lineage(a)).toBeNull();
    expect(store.lineage(b)).toBeNull();
  });

  it("rejects a revision identity reused for other content, another owner or other parents", () => {
    const uuid = store.createCase(workspace, "LOGIN-001", "Successful login");
    const first = store.saveSnapshot(uuid, definitionFor(uuid, "LOGIN-001"));
    const second = store.saveSnapshot(uuid, definitionFor(uuid, "LOGIN-001", "Renamed"));
    const stored = store.readRevision(second.revisionId)!;
    const root = record(uuid, first.revisionId, []);

    expect(() => store.recordHistory({ snapshots: [{ ...stored, name: "Altered" }] })).toThrow("different content");
    expect(() => store.recordHistory({ snapshots: [{ ...stored, uuid: newUuid() }] })).toThrow("another item");
    expect(() =>
      store.recordHistory({ snapshots: [stored], history: [record(uuid, second.revisionId, [])] }),
    ).toThrow("different parents");
    expect(() =>
      store.recordHistory({
        snapshots: [stored],
        history: [record(uuid, second.revisionId, [first.revisionId]), root],
      }),
    ).not.toThrow();
  });

  it("requires the contents of every exact dependency, not only its history", () => {
    const uuid = newUuid();
    const blockRevision = newUuid();
    const block = { uuid: newUuid(), revisionId: blockRevision, id: "BLK-LOGIN" };
    const dependent: CaseDefinition = {
      ...snapshot(uuid),
      sections: [{ id: "main", name: "Main", steps: [{ id: "use", kind: "block", enabled: true, blockRef: block }] }],
    };

    expect(() =>
      store.recordHistory({
        snapshots: [dependent],
        history: [record(uuid, dependent.revisionId, []), record(block.uuid, blockRevision, [])],
      }),
    ).toThrow("is missing");
    expect(store.lineage(dependent.revisionId)).toBeNull();
  });
});

describe("importing one case (IMP-01)", () => {
  it("retains history and rejects a stale review or mismatched identity atomically", () => {
    const definition: CaseDefinition = { schemaVersion: 1, kind: "case", uuid: newUuid(), revisionId: newUuid(), id: "LOGIN-001", name: "Login",
      sections: [{ id: "login", name: "Login", steps: [] }] };
    expect(store.importCase(workspace, definition, null)).toBe("added");
    const reviewed = { uuid: definition.uuid, revisionId: definition.revisionId };
    const incoming = { ...definition, revisionId: newUuid(), name: "Bob's edit" };
    expect(store.importCase(workspace, incoming, reviewed)).toBe("replaced");
    expect(store.readRevision(definition.revisionId)).toEqual(definition);
    expect(() => store.importCase(workspace, { ...incoming, revisionId: newUuid() }, reviewed)).toThrow(/changed/);
    const latest = { uuid: definition.uuid, revisionId: incoming.revisionId };
    const unrelated = { ...definition, uuid: newUuid(), revisionId: newUuid() };
    expect(() => store.importCase(workspace, unrelated, latest)).toThrow(/another case/);
    expect(store.importCase(workspace, unrelated, latest, "LOGIN-002")).toBe("copied");
    expect(store.findByTcid(workspace, "LOGIN-002")?.activeNumber).toBe(1);
    expect(store.readActive(definition.uuid)).toEqual(incoming);
    expect(store.history(definition.uuid)).toHaveLength(2);
  });
});
