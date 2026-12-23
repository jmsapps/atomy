import { parseTargetUrl, previewCollection, startingOrigin, type CollectionSelection, type RunPlan,
  countVerdicts,
  describeVerdictCounts,
  verdictWording,
} from "@atomy/core";
import { runBatch } from "./batch.js";
import { runCase, runSuite } from "./runner.js";
import { exportRunFolder } from "./report-export.js";
import { selectRun } from "./report-selection.js";
import { WorkspaceStore, type WorkspaceRow } from "./workspace-store.js";

/** RUN-04: zero only for a complete pass, 1 for failed checks, 2 for everything else. */
export const EXIT_PASS = 0;
export const EXIT_FAILED = 1;
export const EXIT_BLOCKED = 2;

export interface CliIo {
  readonly out: (text: string) => void;
  readonly err: (text: string) => void;
  /** RUN-04: without an interactive terminal a credential-dependent run is blocked. */
  readonly interactive: boolean;
  readonly askSecret?: (label: string) => Promise<string>;
}

export interface CliDeps {
  readonly openStore: (file: string) => WorkspaceStore;
  readonly runCase: typeof runCase;
  readonly runSuite: typeof runSuite;
  readonly exportRunFolder: typeof exportRunFolder;
}

export const USAGE = `Usage: atomy <command> [options]

Commands:
  serve                        Open the editor (default)
  validate                     Check definitions and their pinned graphs
  plan                         Freeze a run plan and print it
  run                          Execute a case or a suite
  render                       Write a report folder for a recorded run

Options:
  --workspace <file>           SQLite workspace to read
  --project <name or id>       Which project in that workspace to use
  --case <TCID>                One case by its business ID
  --suite <ID>                 One suite by its business ID
  --profile <url>              Destination origin for the run
  --out <dir>                  Where to write reports
  --run <id>                   The recorded run to render
  --headed                     Show the browser while running
  --json                       Machine-readable output only

Credentials are never accepted as arguments. A credential-dependent run prompts
interactively; without a terminal it returns 2.`;

export interface CliOptions {
  readonly command: string;
  readonly workspace?: string;
  readonly project?: string;
  readonly case?: string;
  readonly suite?: string;
  readonly profile?: string;
  readonly out?: string;
  readonly run?: string;
  readonly headed: boolean;
  readonly json: boolean;
  readonly help: boolean;
  /** Anything that looks like a secret on the command line is refused outright. */
  readonly refused: readonly string[];
}

const VALUE_FLAGS = ["workspace", "project", "case", "suite", "profile", "out", "run"] as const;
const SECRET_FLAGS = ["password", "secret", "token", "credential", "pass"];

export function parseCli(argv: readonly string[]): CliOptions {
  const values: Record<string, string> = {};
  const refused: string[] = [];
  let headed = false;
  let json = false;
  let help = false;
  let command = "serve";

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] ?? "";
    if (!arg.startsWith("-")) {
      if (index === 0) command = arg;
      continue;
    }
    const bare = arg.replace(/^--?/, "").split("=")[0] ?? "";
    if (SECRET_FLAGS.some((flag) => bare.toLowerCase().includes(flag))) {
      refused.push(bare);
      if (!arg.includes("=")) index += 1;
      continue;
    }
    if (bare === "headed") {
      headed = true;
    } else if (bare === "json") {
      json = true;
    } else if (bare === "help" || bare === "h") {
      help = true;
    } else if ((VALUE_FLAGS as readonly string[]).includes(bare)) {
      values[bare] = arg.includes("=") ? arg.slice(arg.indexOf("=") + 1) : (argv[++index] ?? "");
    }
  }

  return {
    command,
    ...(values["workspace"] === undefined ? {} : { workspace: values["workspace"] }),
    ...(values["project"] === undefined ? {} : { project: values["project"] }),
    ...(values["case"] === undefined ? {} : { case: values["case"] }),
    ...(values["suite"] === undefined ? {} : { suite: values["suite"] }),
    ...(values["profile"] === undefined ? {} : { profile: values["profile"] }),
    ...(values["out"] === undefined ? {} : { out: values["out"] }),
    ...(values["run"] === undefined ? {} : { run: values["run"] }),
    headed,
    json,
    help,
    refused,
  };
}

function report(io: CliIo, options: CliOptions, payload: object, human: readonly string[]): void {
  io.out(JSON.stringify(payload));
  // RUN-04: machine-readable JSON alongside a human report, unless asked for one.
  if (!options.json) for (const line of human) io.err(line);
}

/** RUN-05 outcomes mapped to the exit codes RUN-04 specifies. */
function exitFor(outcomes: readonly string[]): number {
  if (outcomes.length === 0) return EXIT_BLOCKED;
  if (outcomes.some((outcome) => outcome === "failed")) return EXIT_FAILED;
  if (outcomes.every((outcome) => outcome === "passed")) return EXIT_PASS;
  return EXIT_BLOCKED;
}

export async function runCli(
  argv: readonly string[],
  io: CliIo,
  deps: CliDeps,
): Promise<number> {
  const options = parseCli(argv);

  if (options.help || options.command === "help") {
    io.out(USAGE);
    return EXIT_PASS;
  }
  if (options.refused.length > 0) {
    io.err(`Credentials are never accepted as arguments: --${options.refused.join(", --")}`);
    return EXIT_BLOCKED;
  }
  if (!["validate", "plan", "run", "render"].includes(options.command)) {
    io.err(USAGE);
    return EXIT_BLOCKED;
  }
  if (options.workspace === undefined) {
    io.err("--workspace is required.");
    return EXIT_BLOCKED;
  }

  let store: WorkspaceStore;
  try {
    store = deps.openStore(options.workspace);
  } catch (cause) {
    io.err(cause instanceof Error ? cause.message : String(cause));
    return EXIT_BLOCKED;
  }
  try {
    const chosen = selectProject(store.listWorkspaces(), options.project);
    if (!chosen.ok) {
      io.err(chosen.reason);
      return EXIT_BLOCKED;
    }
    const workspaceId = chosen.id;

    switch (options.command) {
      case "validate":
        return validate(store, workspaceId, options, io);
      case "plan":
        return plan(store, workspaceId, options, io);
      case "render":
        return await render(store, options, io, deps);
      default:
        return await execute(store, workspaceId, options, io, deps);
    }
  } finally {
    store.close();
  }
}

/**
 * §8.2: a store with one project keeps working without naming it. A store with
 * several has to be told which one, by name or id, and never guesses.
 */
export function selectProject(
  projects: readonly WorkspaceRow[],
  wanted: string | undefined,
): { ok: true; id: string } | { ok: false; reason: string } {
  if (projects.length === 0) return { ok: false, reason: "That workspace has nothing in it." };

  if (wanted === undefined) {
    if (projects.length === 1) return { ok: true, id: projects[0]!.id };
    const names = projects.map((project) => project.name).join(", ");
    return {
      ok: false,
      reason: `This workspace holds ${projects.length} projects. Name one with --project: ${names}`,
    };
  }

  const matches = projects.filter(
    (project) => project.id === wanted || project.name === wanted,
  );
  if (matches.length === 1) return { ok: true, id: matches[0]!.id };
  if (matches.length === 0) return { ok: false, reason: `No project ${wanted} in this workspace.` };
  return {
    ok: false,
    reason: `${wanted} names ${matches.length} projects here. Use the project id instead.`,
  };
}

function selected(
  store: WorkspaceStore,
  workspaceId: string,
  options: CliOptions,
): { plans: readonly RunPlan[]; problems: readonly string[] } {
  const baseUrl = options.profile ?? store.listWorkspaces().find((project) => project.id === workspaceId)?.startUrl ?? "";
  if (baseUrl !== "") {
    const parsed = parseTargetUrl(baseUrl);
    if (!parsed.ok) return { plans: [], problems: [`--profile ${parsed.message}`] };
  }

  let selection: CollectionSelection;
  if (options.suite !== undefined) {
    const row = store.listCases(workspaceId, { kind: "suite" }).find((entry) => entry.tcid === options.suite);
    if (row === undefined) return { plans: [], problems: [`No suite ${options.suite}.`] };
    const suite = store.readActiveSuite(row.uuid);
    if (suite === null) return { plans: [], problems: [`Suite ${options.suite} has no revision.`] };
    selection = { kind: "suite", entries: suite.entries.map(({ caseUuid, revisionId, follow, range }) => ({
      caseUuid, ...(follow === true ? {} : { revisionId }), ...(range === undefined ? {} : { range }),
    })) };
  } else {
    if (options.case === undefined) return { plans: [], problems: ["--case or --suite is required."] };
    const row = store.listCases(workspaceId).find((entry) => entry.tcid === options.case);
    if (row === undefined) return { plans: [], problems: [`No case ${options.case}.`] };
    selection = { kind: "case", caseUuid: row.uuid };
  }
  const preview = previewCollection(selection, {
    cases: store.collectionCases(workspaceId),
    readRevision: (id) => store.readRevision(id),
    readDataset: (definition) => store.datasetFor(definition),
    resolveBlock: store.blockResolver(),
    destination: (definition) => ({ baseUrl: startingOrigin(definition) ?? baseUrl, environmentLabel: "Local", approvedOrigins: [] }),
    launchSettings: {},
  });
  return {
    plans: preview.members.flatMap((member) => member.plans),
    problems: [...preview.problems, ...preview.members.flatMap((member) => member.planningProblem === undefined ? [] : [member.planningProblem])],
  };
}

function validate(
  store: WorkspaceStore,
  workspaceId: string,
  options: CliOptions,
  io: CliIo,
): number {
  const { plans, problems } = selected(store, workspaceId, options);
  report(
    io,
    options,
    { command: "validate", ok: problems.length === 0, problems, plans: plans.length },
    problems.length === 0
      ? [`${plans.length} plan(s) resolved cleanly.`]
      : problems.map((problem) => `· ${problem}`),
  );
  return problems.length === 0 ? EXIT_PASS : EXIT_BLOCKED;
}

function plan(store: WorkspaceStore, workspaceId: string, options: CliOptions, io: CliIo): number {
  const { plans, problems } = selected(store, workspaceId, options);
  if (problems.length > 0 || plans.length === 0) {
    report(io, options, { command: "plan", ok: false, problems }, problems.map((p) => `· ${p}`));
    return EXIT_BLOCKED;
  }

  report(
    io,
    options,
    {
      command: "plan",
      ok: true,
      plans: plans.map((entry) => ({
        tcid: entry.tcid,
        revisionId: entry.revisionId,
        datasetRowId: entry.datasetRowId,
        diagnostic: entry.diagnostic,
        requiredCredentials: entry.requiredCredentials,
        steps: entry.steps.map((step) => ({
          occurrence: step.occurrence,
          instruction: step.instruction,
        })),
      })),
    },
    plans.map((entry) => `${entry.tcid}: ${entry.steps.length} step(s)`),
  );
  return EXIT_PASS;
}

async function execute(
  store: WorkspaceStore,
  workspaceId: string,
  options: CliOptions,
  io: CliIo,
  deps: CliDeps,
): Promise<number> {
  const { plans, problems } = selected(store, workspaceId, options);
  if (problems.length > 0 || plans.length === 0) {
    report(io, options, { command: "run", ok: false, problems }, problems.map((p) => `· ${p}`));
    return EXIT_BLOCKED;
  }

  const needed = [...new Set(plans.flatMap((entry) => entry.requiredCredentials))];
  let credentials: { username: string; password: string } | undefined;

  if (needed.length > 0) {
    if (!io.interactive || io.askSecret === undefined) {
      report(
        io,
        options,
        { command: "run", ok: false, outcome: "blocked", requiredCredentials: needed },
        ["This run needs session credentials and there is no terminal to ask on."],
      );
      return EXIT_BLOCKED;
    }
    credentials = {
      username: await io.askSecret("Username / Email"),
      password: await io.askSecret("Password"),
    };
  }

  const groupNames = new Map(
    store.collectionCases(workspaceId).map((entry) => [entry.uuid, entry.groupName]),
  );
  const { records, outcome } = await runBatch({
    store,
    workspaceId,
    frozen: JSON.stringify({ plans }),
    members: plans.map((plan) => ({ plan, groupName: groupNames.get(plan.caseUuid) ?? "" })),
    ...(options.out === undefined ? {} : { artifactsRoot: options.out }),
    run: (plan, artifactsRoot) =>
      deps.runCase(plan, {
        ...(credentials === undefined ? {} : { credentials }),
        headless: !options.headed,
        artifactsRoot,
      }),
  });

  const outcomes = records.map((record) => record.outcome);
  report(
    io,
    options,
    {
      command: "run",
      ok: outcomes.every((outcome) => outcome === "passed"),
      outcome,
      counts: countVerdicts(outcomes),
      runs: records.map((record) => ({
        runId: record.runId,
        tcid: record.tcid,
        datasetRowId: record.datasetRowId,
        outcome: record.outcome,
        reason: record.reason,
      })),
    },
    [
      ...records.map((record) => `${record.tcid}: ${record.outcome}${record.reason === null ? "" : ` — ${record.reason}`}`),
      `${verdictWording(outcome)}: ${describeVerdictCounts(outcomes)}`,
    ],
  );
  return exitFor(outcomes);
}

async function render(
  store: WorkspaceStore,
  options: CliOptions,
  io: CliIo,
  deps: CliDeps,
): Promise<number> {
  if (options.run === undefined || options.out === undefined) {
    io.err("render needs --run and --out.");
    return EXIT_BLOCKED;
  }
  const run = store.readRun(options.run);
  if (run === null) {
    io.err(`No run ${options.run}.`);
    return EXIT_BLOCKED;
  }
  const workspaceId = store.listWorkspaces().find((entry) =>
    store.collectionCases(entry.id).some((member) => member.uuid === run.caseUuid))?.id;
  if (workspaceId === undefined) {
    io.err("That run's case or revision is no longer here.");
    return EXIT_BLOCKED;
  }

  let result;
  try {
    result = await deps.exportRunFolder(
      selectRun(store, workspaceId, run.runId),
      { destination: options.out, runId: run.runId, environmentLabel: run.environmentLabel },
    );
  } catch (cause) {
    // XLSX-01 refuses an export it cannot write whole. That is an answer,
    // not a crash: report it and return the blocked code.
    const message = cause instanceof Error ? cause.message : String(cause);
    report(io, options, { command: "render", ok: false, problem: message }, [message]);
    return EXIT_BLOCKED;
  }

  report(
    io,
    options,
    { command: "render", ok: true, folder: result.folder, workbook: result.workbook },
    [`Wrote ${result.folder}`],
  );
  return run.outcome === "passed" ? EXIT_PASS : run.outcome === "failed" ? EXIT_FAILED : EXIT_BLOCKED;
}
