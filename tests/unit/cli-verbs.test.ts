import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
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
import { useEnvironment } from "../support/environments.js";
import { readRunWorkbook } from "../support/run-workbook.js";

let root: string;
let file: string;
let store: WorkspaceStore;
let workspace: string;
let environment: string;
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
      environmentId: plan.environmentId,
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
  environment = useEnvironment(store, workspace);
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

describe("full case row planning", () => {
  it("plans every selected row in table order using the case destination", async () => {
    const uuid = store.createCase(workspace, "ROWS", "Rows");
    const table = store.createDataset(workspace, "DATA", "Rows");
    const data = store.saveDataset(table, { schemaVersion: 1, kind: "dataset", uuid: table, id: "DATA", name: "Rows", revisionId: randomUUID(), columns: [{ name: "value", type: "text", required: true }], rows: [{ id: "first", values: { value: "One" } }, { id: "second", values: { value: "Two" } }] });
    store.saveSnapshot(uuid, { ...plainCase(uuid, "ROWS"), sections: [{ id: "main", name: "Main", steps: [{ id: "open", kind: "action", action: "goto", value: "http://127.0.0.1:5174/login" }] }], dataset: { uuid: table, revisionId: data.revisionId, rows: ["first", "second"] } });
    expect(await runCli(["plan", "--workspace", file, "--case", "ROWS"], io(), deps())).toBe(EXIT_PASS);
    expect(JSON.parse(out[0]!).plans.map((plan: { datasetRowId: string }) => plan.datasetRowId)).toEqual(["first", "second"]);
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

  it("uses the selected environment, or another one by name, and never remembers it", async () => {
    store.createEnvironment(workspace, { name: "SIT", baseUrl: "http://127.0.0.1:5175", sites: [] });
    seed();
    const planned = async (...more: string[]) => {
      out = [];
      expect(await runCli(["plan", "--workspace", file, "--case", "LOGIN-001", ...more], io(), deps())).toBe(EXIT_PASS);
      return JSON.parse(out[0]!).environment;
    };

    expect(await planned()).toEqual({ name: "LOCAL", baseUrl: "http://127.0.0.1:5174" });
    expect(await planned("--environment", "sit")).toEqual({ name: "SIT", baseUrl: "http://127.0.0.1:5175" });
    expect(await planned()).toEqual({ name: "LOCAL", baseUrl: "http://127.0.0.1:5174" });
  });

  it.each([
    ["an unknown name", "UAT", /No environment UAT in this project\. This project has: LOCAL, NEW\./],
    ["an archived environment", "OLD", /OLD is archived\. Restore it/],
    ["an unreviewed import", "NEW", /NEW came from a project bundle\. Review its addresses/],
  ])("refuses %s before anything starts", async (_label, name, reason) => {
    const old = store.createEnvironment(workspace, { name: "OLD", baseUrl: "http://127.0.0.1:5175", sites: [] });
    store.archiveEnvironment(old, true);
    store.createEnvironment(workspace, { name: "NEW", baseUrl: "http://127.0.0.1:5175", sites: [] }, { reviewed: false });
    seed();
    const command = deps();

    expect(await runCli(["run", "--workspace", file, "--case", "LOGIN-001", "--environment", name], io(), command)).toBe(EXIT_BLOCKED);
    expect(JSON.parse(out[0]!).problems[0]).toMatch(reason);
    expect(command.runCase).not.toHaveBeenCalled();
  });

  it("asks for an environment when none is selected", async () => {
    store.archiveEnvironment(environment, true);
    seed();

    expect(await runCli(["plan", "--workspace", file, "--case", "LOGIN-001"], io(), deps())).toBe(EXIT_BLOCKED);
    expect(JSON.parse(out[0]!).problems[0]).toContain("Name an environment with --environment.");
  });

  it("prints the frozen plan with the credentials it needs", async () => {
    seed();
    const code = await runCli(
      ["plan", "--workspace", file, "--case", "LOGIN-001", "--environment", "LOCAL"],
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
      ["run", "--workspace", file, "--case", "LOGIN-001", "--environment", "LOCAL"],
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
      ["run", "--workspace", file, "--case", "LOGIN-001", "--environment", "LOCAL"],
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
      ["run", "--workspace", file, "--case", "MANUAL-001", "--environment", "LOCAL"],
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
        environmentId: plan.environmentId,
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
      ["run", "--workspace", file, "--case", "MANUAL-001", "--environment", "LOCAL"],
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
        environmentId: plan.environmentId,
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
      ["run", "--workspace", file, "--case", "MANUAL-001", "--environment", "LOCAL"],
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
      ["run", "--workspace", file, "--suite", "SUITE-001", "--environment", "LOCAL"],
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

  it("opens the usual library when no workspace is named", async () => {
    const opened: string[] = [];
    const openStore = (path: string) => {
      opened.push(path);
      return new WorkspaceStore(file);
    };
    await runCli(["validate", "--case", "LOGIN-001"], io(), { ...deps(), openStore });
    expect(opened).toEqual([join(homedir(), ".atomy", "workspace.sqlite")]);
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
      environmentId: environment,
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
    const { workbook } = JSON.parse(out[0]!) as { workbook: string };
    expect(workbook).toMatch(/reports.MANUAL-001-run-\d{4}-\d{2}-\d{2}-\d{6}\.xlsx$/);
    expect((await readRunWorkbook(workbook)).summary[7]).toBe("Failed — a check failed");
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

describe("naming a project when the workspace holds several (ST-4.1)", () => {
  function seed(projectName: string, tcid: string, name: string): { id: string; uuid: string } {
    const id = store.createWorkspace(projectName).id;
    useEnvironment(store, id);
    const uuid = store.createCase(id, tcid, name);
    const definition = { ...plainCase(uuid, tcid), name };
    store.saveSnapshot(uuid, definition, { expectedActiveRevisionId: null });
    return { id, uuid };
  }

  it("keeps working without --project when the workspace holds one", async () => {
    const uuid = store.createCase(workspace, "0007", "The only seven");
    store.saveSnapshot(uuid, plainCase(uuid, "0007"), { expectedActiveRevisionId: null });

    const code = await runCli(
      ["plan", "--workspace", file, "--case", "0007", "--environment", "LOCAL"],
      io(),
      deps(),
    );
    expect(code).toBe(EXIT_PASS);
    expect(err.join(" ")).not.toContain("--project");
  });

  it("refuses to guess once a second project exists, and names the choices", async () => {
    const uuid = store.createCase(workspace, "0007", "The first seven");
    store.saveSnapshot(uuid, plainCase(uuid, "0007"), { expectedActiveRevisionId: null });
    seed("Bob", "0007", "Bob's seven");

    const code = await runCli(
      ["plan", "--workspace", file, "--case", "0007", "--environment", "LOCAL"],
      io(),
      deps(),
    );
    expect(code).toBe(EXIT_BLOCKED);
    expect(err.join(" ")).toContain("--project");
    expect(err.join(" ")).toContain("Bob");
  });

  it("plans the named project's own 0007, not the other one", async () => {
    const mine = store.createCase(workspace, "0007", "The first seven");
    store.saveSnapshot(mine, plainCase(mine, "0007"), { expectedActiveRevisionId: null });
    const bob = seed("Bob", "0007", "Bob's seven");

    const code = await runCli(
      [
        "plan",
        "--workspace",
        file,
        "--project",
        "Bob",
        "--case",
        "0007",
        "--environment",
        "LOCAL",
        "--json",
      ],
      io(),
      deps(),
    );
    expect(code).toBe(EXIT_PASS);

    const printed = out.join("\n");
    expect(printed).toContain(bob.uuid);
    expect(printed).not.toContain(mine);
  });

  it("reports a project that is not in this workspace", async () => {
    const uuid = store.createCase(workspace, "0007", "The only seven");
    store.saveSnapshot(uuid, plainCase(uuid, "0007"), { expectedActiveRevisionId: null });

    const code = await runCli(
      ["plan", "--workspace", file, "--project", "Nowhere", "--case", "0007"],
      io(),
      deps(),
    );
    expect(code).toBe(EXIT_BLOCKED);
    expect(err.join(" ")).toContain("No project Nowhere");
  });

  it("refuses a project name shared by two projects and asks for the id", async () => {
    seed("Shared", "0001", "One");
    seed("Shared", "0002", "Two");

    const code = await runCli(
      ["plan", "--workspace", file, "--project", "Shared", "--case", "0001"],
      io(),
      deps(),
    );
    expect(code).toBe(EXIT_BLOCKED);
    expect(err.join(" ")).toContain("project id");
  });
});

describe("a CLI batch (ST-14.1, MVP-15)", () => {
  it("continues after a row that cannot run and stores every outcome", async () => {
    const entries = ["A-001", "B-001"].map((id) => {
      const uuid = store.createCase(workspace, id, id);
      const revision = store.saveSnapshot(uuid, plainCase(uuid, id));
      return { caseUuid: uuid, revisionId: revision.revisionId, id };
    });
    const suiteUuid = store.createSuite(workspace, "SUITE-001", "Both");
    store.saveSuite(suiteUuid, {
      schemaVersion: 1,
      kind: "suite",
      uuid: suiteUuid,
      id: "SUITE-001",
      name: "Both",
      revisionId: randomUUID(),
      entries,
    });
    const passing = deps().runCase;
    const failingFirst = deps({
      runCase: (async (plan, options) => {
        if (plan.tcid === "A-001") throw new Error("launch failed");
        return passing(plan, options);
      }) as CliDeps["runCase"],
    });

    const code = await runCli(
      ["run", "--workspace", file, "--suite", "SUITE-001", "--environment", "LOCAL"],
      io(),
      failingFirst,
    );

    const output = JSON.parse(out[0]!);
    expect(code).toBe(EXIT_BLOCKED);
    expect(output.outcome).toBe("blocked");
    expect(output.counts).toMatchObject({ blocked: 1, passed: 1 });
    const [batch] = store.listBatches(workspace, environment);
    expect(batch!.status).toBe("finished");
    expect(batch!.rows.map((row) => [row.state, row.run?.outcome])).toEqual([
      ["completed", "blocked"],
      ["completed", "passed"],
    ]);
  });
});
