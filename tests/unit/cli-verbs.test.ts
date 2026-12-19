import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  EXIT_BLOCKED,
  EXIT_FAILED,
  EXIT_PASS,
  parseCli,
  runCli,
  WorkspaceStore,
  type CliDeps,
  type CliIo,
} from "@atomy/backend";
import type { CaseDefinition, SuiteDefinition } from "@atomy/core";

let root: string;
let file: string;
let store: WorkspaceStore;
let workspace: string;
let out: string[];
let err: string[];

function io(over: Partial<CliIo> = {}): CliIo {
  return {
    out: (text) => out.push(text),
    err: (text) => err.push(text),
    interactive: false,
    ...over,
  };
}

/** The real store, with the browser work stubbed so the CLI shape is what is tested. */
function deps(over: Partial<CliDeps> = {}): CliDeps {
  return {
    openStore: (path) => new WorkspaceStore(path),
    runCase: vi.fn(async (plan) => ({
      runId: randomUUID(),
      caseUuid: plan.caseUuid,
      tcid: plan.tcid,
      caseName: plan.caseName,
      revisionId: plan.revisionId,
      environmentLabel: plan.environmentLabel,
      baseUrl: plan.baseUrl,
      startedAt: new Date(0).toISOString(),
      durationMs: 1,
      outcome: "passed" as const,
      reason: null,
      datasetRowId: plan.datasetRowId,
      profile: plan.environmentLabel,
      blockPins: [],
      steps: [],
    })) as unknown as CliDeps["runCase"],
    runSuite: vi.fn() as unknown as CliDeps["runSuite"],
    exportRunFolder: vi.fn(async () => ({
      folder: join(root, "QA-Report-1"),
      workbook: join(root, "QA-Report-1", "Test-Results.xlsx"),
      cases: [],
      redactionChecked: true,
    })) as unknown as CliDeps["exportRunFolder"],
    ...over,
  };
}

function caseNeedingCredentials(uuid: string): CaseDefinition {
  return {
    schemaVersion: 1,
    kind: "case",
    uuid,
    id: "LOGIN-001",
    name: "Successful login",
    revisionId: randomUUID(),
    sections: [
      {
        id: "main",
        name: "Main",
        steps: [
          { id: "open", kind: "action", enabled: true, action: "goto", value: "/login" },
          {
            id: "user",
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

function plainCase(uuid: string, id: string): CaseDefinition {
  return {
    schemaVersion: 1,
    kind: "case",
    uuid,
    id,
    name: "By hand",
    revisionId: randomUUID(),
    sections: [
      { id: "main", name: "Main", steps: [{ id: "step", kind: "manual", enabled: true, description: "Look." }] },
    ],
  };
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "atomy-cli-"));
  file = join(root, "workspace.sqlite");
  store = new WorkspaceStore(file);
  workspace = store.createWorkspace("CLI").id;
  out = [];
  err = [];
});

afterEach(() => {
  // A test may have closed it already so the CLI could open the same file.
  try {
    store.close();
  } catch {
    // already closed
  }
  rmSync(root, { recursive: true, force: true });
});

describe("parsing the command line (RUN-04, ST-18.1)", () => {
  it("reads the verb and its options", () => {
    const parsed = parseCli(["run", "--workspace", "w.sqlite", "--case=LOGIN-001", "--headed", "--json"]);
    expect(parsed).toMatchObject({
      command: "run",
      workspace: "w.sqlite",
      case: "LOGIN-001",
      headed: true,
      json: true,
    });
  });

  it("never accepts a credential as an argument", () => {
    expect(parseCli(["run", "--password", "hunter2"]).refused).toEqual(["password"]);
    expect(parseCli(["run", "--qa-token=abc"]).refused).toEqual(["qa-token"]);
    // The value is not captured either.
    expect(parseCli(["run", "--password", "hunter2", "--case", "X"]).case).toBe("X");
  });
});

describe("validate and plan (ST-18.1)", () => {
  function seed(): string {
    const caseUuid = store.createCase(workspace, "LOGIN-001", "Successful login");
    store.saveSnapshot(caseUuid, caseNeedingCredentials(caseUuid));
    store.close();
    return caseUuid;
  }

  it("validates a case and its graph", async () => {
    seed();
    const code = await runCli(
      ["validate", "--workspace", file, "--case", "LOGIN-001"],
      io(),
      deps(),
    );
    expect(code).toBe(EXIT_PASS);
    expect(JSON.parse(out[0]!)).toMatchObject({ command: "validate", ok: true, plans: 1 });
  });

  it("reports a case that is not there", async () => {
    seed();
    const code = await runCli(["validate", "--workspace", file, "--case", "NOPE"], io(), deps());
    expect(code).toBe(EXIT_BLOCKED);
    expect(JSON.parse(out[0]!).problems[0]).toContain("No case NOPE");
  });

  it("rejects a profile that is not a loopback URL", async () => {
    seed();
    const code = await runCli(
      ["plan", "--workspace", file, "--case", "LOGIN-001", "--profile", "notaurl"],
      io(),
      deps(),
    );
    expect(code).toBe(EXIT_BLOCKED);
    expect(JSON.parse(out[0]!).problems[0]).toContain("--profile");
  });

  it("prints the frozen plan with the credentials it needs", async () => {
    seed();
    const code = await runCli(
      ["plan", "--workspace", file, "--case", "LOGIN-001", "--profile", "http://127.0.0.1:5174"],
      io(),
      deps(),
    );
    expect(code).toBe(EXIT_PASS);
    const payload = JSON.parse(out[0]!);
    expect(payload.plans[0].requiredCredentials).toEqual(["qa.username"]);
    expect(payload.plans[0].steps).toHaveLength(2);
  });

  it("writes a human report beside the JSON unless asked not to", async () => {
    seed();
    await runCli(["validate", "--workspace", file, "--case", "LOGIN-001"], io(), deps());
    expect(err.length).toBeGreaterThan(0);

    out = [];
    err = [];
    await runCli(["validate", "--workspace", file, "--case", "LOGIN-001", "--json"], io(), deps());
    expect(err).toEqual([]);
    expect(out).toHaveLength(1);
  });
});

describe("running from the command line (RUN-04)", () => {
  function seedPlain(id = "MANUAL-001"): void {
    const uuid = store.createCase(workspace, id, "By hand");
    store.saveSnapshot(uuid, plainCase(uuid, id));
    store.close();
  }

  it("returns 2 for a credential-dependent run with no terminal", async () => {
    const uuid = store.createCase(workspace, "LOGIN-001", "Successful login");
    store.saveSnapshot(uuid, caseNeedingCredentials(uuid));
    store.close();

    const code = await runCli(
      ["run", "--workspace", file, "--case", "LOGIN-001", "--profile", "http://127.0.0.1:5174"],
      io({ interactive: false }),
      deps(),
    );
    expect(code).toBe(EXIT_BLOCKED);
    const payload = JSON.parse(out[0]!);
    expect(payload.outcome).toBe("blocked");
    expect(payload.requiredCredentials).toEqual(["qa.username"]);
    // No secret is exposed, because none was ever collected.
    expect(JSON.stringify(payload)).not.toContain("password");
  });

  it("asks for the credentials when there is a terminal", async () => {
    const uuid = store.createCase(workspace, "LOGIN-001", "Successful login");
    store.saveSnapshot(uuid, caseNeedingCredentials(uuid));
    store.close();

    const asked: string[] = [];
    const code = await runCli(
      ["run", "--workspace", file, "--case", "LOGIN-001", "--profile", "http://127.0.0.1:5174"],
      io({
        interactive: true,
        askSecret: async (label) => {
          asked.push(label);
          return "typed";
        },
      }),
      deps(),
    );
    expect(code).toBe(EXIT_PASS);
    expect(asked).toEqual(["Username / Email", "Password"]);
    expect(JSON.stringify(out)).not.toContain("typed");
  });

  it("returns 0 for a complete pass", async () => {
    seedPlain();
    const code = await runCli(
      ["run", "--workspace", file, "--case", "MANUAL-001", "--profile", "http://127.0.0.1:5174"],
      io(),
      deps(),
    );
    expect(code).toBe(EXIT_PASS);
  });

  it("returns 1 for a failed check", async () => {
    seedPlain();
    const failing = deps({
      runCase: (async (plan) => ({
        runId: randomUUID(),
        caseUuid: plan.caseUuid,
        tcid: plan.tcid,
        caseName: plan.caseName,
        revisionId: plan.revisionId,
        environmentLabel: plan.environmentLabel,
        baseUrl: plan.baseUrl,
        startedAt: new Date(0).toISOString(),
        durationMs: 1,
        outcome: "failed" as const,
        reason: "expected Dashboards, observed Dashboard",
        datasetRowId: null,
        profile: null,
        blockPins: [],
        steps: [],
      })) as unknown as CliDeps["runCase"],
    });

    const code = await runCli(
      ["run", "--workspace", file, "--case", "MANUAL-001", "--profile", "http://127.0.0.1:5174"],
      io(),
      failing,
    );
    expect(code).toBe(EXIT_FAILED);
    expect(JSON.parse(out[0]!).runs[0].outcome).toBe("failed");
  });

  it("returns 2 for an incomplete run", async () => {
    seedPlain();
    const incomplete = deps({
      runCase: (async (plan) => ({
        runId: randomUUID(),
        caseUuid: plan.caseUuid,
        tcid: plan.tcid,
        caseName: plan.caseName,
        revisionId: plan.revisionId,
        environmentLabel: plan.environmentLabel,
        baseUrl: plan.baseUrl,
        startedAt: new Date(0).toISOString(),
        durationMs: 1,
        outcome: "incomplete" as const,
        reason: "no behavioural check was executed",
        datasetRowId: null,
        profile: null,
        blockPins: [],
        steps: [],
      })) as unknown as CliDeps["runCase"],
    });

    const code = await runCli(
      ["run", "--workspace", file, "--case", "MANUAL-001", "--profile", "http://127.0.0.1:5174"],
      io(),
      incomplete,
    );
    expect(code).toBe(EXIT_BLOCKED);
  });

  it("runs every member of a suite", async () => {
    const first = store.createCase(workspace, "ONE", "By hand");
    const firstSaved = store.saveSnapshot(first, plainCase(first, "ONE"));
    const second = store.createCase(workspace, "TWO", "By hand");
    const secondSaved = store.saveSnapshot(second, plainCase(second, "TWO"));

    const suiteUuid = store.createSuite(workspace, "SUITE-001", "Nightly");
    const suite: SuiteDefinition = {
      schemaVersion: 1,
      kind: "suite",
      uuid: suiteUuid,
      id: "SUITE-001",
      name: "Nightly",
      revisionId: randomUUID(),
      entries: [
        { caseUuid: first, revisionId: firstSaved.revisionId, id: "ONE" },
        { caseUuid: second, revisionId: secondSaved.revisionId, id: "TWO" },
      ],
    };
    store.saveSuite(suiteUuid, suite);
    store.close();

    const code = await runCli(
      ["run", "--workspace", file, "--suite", "SUITE-001", "--profile", "http://127.0.0.1:5174"],
      io(),
      deps(),
    );
    expect(code).toBe(EXIT_PASS);
    expect(JSON.parse(out[0]!).runs.map((run: { tcid: string }) => run.tcid)).toEqual(["ONE", "TWO"]);
  });
});

describe("rendering and refusals (ST-18.1)", () => {
  it("refuses a secret on the command line before doing anything", async () => {
    const code = await runCli(["run", "--workspace", file, "--password", "hunter2"], io(), deps());
    expect(code).toBe(EXIT_BLOCKED);
    expect(err[0]).toContain("never accepted as arguments");
  });

  it("needs a workspace", async () => {
    expect(await runCli(["validate"], io(), deps())).toBe(EXIT_BLOCKED);
    expect(err[0]).toContain("--workspace is required");
  });

  it("prints usage for an unknown verb and for help", async () => {
    expect(await runCli(["wat", "--workspace", file], io(), deps())).toBe(EXIT_BLOCKED);
    expect(err[0]).toContain("Usage: atomy");

    out = [];
    expect(await runCli(["help"], io(), deps())).toBe(EXIT_PASS);
    expect(out[0]).toContain("Usage: atomy");
  });

  it("renders a recorded run and exits by its outcome", async () => {
    const uuid = store.createCase(workspace, "MANUAL-001", "By hand");
    const saved = store.saveSnapshot(uuid, plainCase(uuid, "MANUAL-001"));
    const runId = randomUUID();
    store.recordRun({
      runId,
      caseUuid: uuid,
      revisionId: saved.revisionId,
      tcid: "MANUAL-001",
      caseName: "By hand",
      environmentLabel: "Practice",
      baseUrl: "http://127.0.0.1:5174",
      startedAt: new Date(0).toISOString(),
      durationMs: 1,
      outcome: "failed",
      reason: "a check failed",
      datasetRowId: null,
      profile: "desktop",
      blockPins: [],
      steps: [],
    });
    store.close();

    const code = await runCli(
      ["render", "--workspace", file, "--run", runId, "--out", join(root, "reports")],
      io(),
      deps(),
    );
    expect(code).toBe(EXIT_FAILED);
    expect(JSON.parse(out[0]!).folder).toContain("QA-Report-");
  });

  it("says so when the run is not there", async () => {
    store.close();
    const code = await runCli(
      ["render", "--workspace", file, "--run", randomUUID(), "--out", root],
      io(),
      deps(),
    );
    expect(code).toBe(EXIT_BLOCKED);
    expect(err[0]).toContain("No run");
  });
});
