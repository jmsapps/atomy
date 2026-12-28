#!/usr/bin/env node
import { spawn } from "node:child_process";
import { AssetVault } from "./asset-vault.js";
import { parseTargetUrl } from "@atomy/core";
import { EditorServer } from "./editor-server.js";
import { resolveGuiRoot } from "./gui-root.js";
import { homedir } from "node:os";
import { join } from "node:path";
import { RecorderSession } from "./recorder-session.js";
import { WorkspaceStore } from "./workspace-store.js";
import { TargetController } from "./target-controller.js";
import { BrowserService } from "./browser-service.js";
import { runCli } from "./cli-verbs.js";
import { runCase, runSuite } from "./runner.js";
import { exportRunFolder } from "./report-export.js";
import { createInterface } from "node:readline";
import { openLocalVault } from "./local-vault.js";

/** RUN-04: prompt with echo disabled, so a secret never reaches the terminal. */
async function promptSecret(label: string): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  try {
    const muted = process.stdout.write.bind(process.stdout);
    (process.stdout as { write: typeof muted }).write = ((chunk: string) =>
      muted(chunk.includes(label) ? chunk : "")) as typeof muted;
    try {
      return await new Promise<string>((resolve) => rl.question(`${label}: `, resolve));
    } finally {
      (process.stdout as { write: typeof muted }).write = muted;
    }
  } finally {
    rl.close();
  }
}

interface Options {
  readonly url: string | undefined;
  readonly port: number;
  readonly headless: boolean;
  /** OPS-01: which library to open. The default one lives in the home directory. */
  readonly workspace: string;
  /** REPORT-02: where exported report folders are written. */
  readonly reports: string | undefined;
  readonly vault: string | undefined;
  readonly keychain: string | undefined;
  readonly keyFile: string | undefined;
}

function parseArgs(argv: readonly string[]): Options {
  let url: string | undefined;
  let port = 0;
  let headless = false;
  let workspace = join(homedir(), ".atomy", "workspace.sqlite");
  let reports: string | undefined;
  let vault: string | undefined;
  let keychain: string | undefined;
  let keyFile: string | undefined;

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--url") {
      url = argv[index + 1];
      index += 1;
    } else if (arg?.startsWith("--url=")) {
      url = arg.slice("--url=".length);
    } else if (arg === "--port") {
      port = Number(argv[index + 1] ?? 0);
      index += 1;
    } else if (arg?.startsWith("--port=")) {
      port = Number(arg.slice("--port=".length));
    } else if (arg === "--workspace") {
      workspace = argv[index + 1] ?? workspace;
      index += 1;
    } else if (arg?.startsWith("--workspace=")) {
      workspace = arg.slice("--workspace=".length);
    } else if (arg === "--reports") {
      reports = argv[index + 1] ?? reports;
      index += 1;
    } else if (arg?.startsWith("--reports=")) {
      reports = arg.slice("--reports=".length);
    } else if (arg === "--vault") {
      vault = argv[index + 1];
      index += 1;
    } else if (arg?.startsWith("--vault=")) {
      vault = arg.slice("--vault=".length);
    } else if (arg === "--keychain") {
      keychain = argv[index + 1];
      index += 1;
    } else if (arg?.startsWith("--keychain=")) {
      keychain = arg.slice("--keychain=".length);
    } else if (arg === "--key-file") {
      keyFile = argv[index + 1];
      index += 1;
    } else if (arg?.startsWith("--key-file=")) {
      keyFile = arg.slice("--key-file=".length);
    } else if (arg === "--headless") {
      headless = true;
    } else if (arg === "--help" || arg === "-h") {
      console.log(
        [
          "Usage: atomy [serve|validate|plan|run|render] [options]  (atomy help)",
          "",
          "  --url <address>      where Open browser starts when a project has no URL",
          "  --workspace <file>   open this library instead of ~/.atomy/workspace.sqlite",
          "  --reports <folder>   write report folders here instead of ~/.atomy/reports",
          "  --vault <folder>     keep encrypted saved values here instead of ~/.atomy/vault",
          "  --keychain <file>    keep the vault key in this macOS keychain instead of login",
          "  --key-file <file>    keep the vault key in this file, as Windows and Linux do",
          "  --port <number>      serve on this port instead of a free one",
          "  --headless           open the target without a visible window",
        ].join("\n"),
      );
      process.exit(0);
    }
  }

  return { url, port: Number.isFinite(port) ? port : 0, headless, workspace, reports, vault, keychain, keyFile };
}

function openWithSystem(target: string): Promise<void> {
  const [command, args] =
    process.platform === "darwin"
      ? ["open", [target]]
      : process.platform === "win32"
        ? ["rundll32", ["url.dll,FileProtocolHandler", target]]
        : ["xdg-open", [target]];
  return new Promise((opened, failed) => {
    spawn(command as string, args as string[], { detached: true, stdio: "ignore" })
      .once("spawn", opened)
      .once("error", failed)
      .unref();
  });
}

function openManager(url: string): void {
  openWithSystem(url).catch(() => console.log(`Open the saved case at ${url}`));
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);

  // RUN-04: every verb but `serve` runs headless and exits with its own code.
  const verb = argv[0] ?? "";
  if (["validate", "plan", "run", "render", "help"].includes(verb)) {
    const code = await runCli(
      argv,
      {
        out: (text) => process.stdout.write(`${text}\n`),
        err: (text) => process.stderr.write(`${text}\n`),
        interactive: process.stdin.isTTY === true,
        askSecret: promptSecret,
      },
      { openStore: (file) => new WorkspaceStore(file), runCase, runSuite, exportRunFolder },
    );
    process.exit(code);
  }

  const options = parseArgs(argv);

  if (options.url !== undefined) {
    const parsed = parseTargetUrl(options.url);
    if (!parsed.ok) {
      console.error(`atomy: --url was not accepted. ${parsed.message}`);
      process.exit(2);
    }
  }

  let store: WorkspaceStore;
  try {
    store = new WorkspaceStore(options.workspace);
  } catch (cause) {
    console.error(`atomy: ${cause instanceof Error ? cause.message : String(cause)}`);
    process.exit(2);
  }
  const recorder = new RecorderSession();
  const browsers = new BrowserService({
    settings: options.headless === true ? { authoring: "headless", replay: "headless" } : {},
  });
  const controller = new TargetController({ recorder, browsers });
  const server = new EditorServer({
    guiRoot: resolveGuiRoot(),
    controller,
    recorder,
    store,
    browsers,
    assets: new AssetVault(`${options.workspace}.files`),
    port: options.port,
    openManager,
    openFolder: openWithSystem,
    secrets: openLocalVault({
      ...(options.vault === undefined ? {} : { folder: options.vault }),
      ...(options.keychain === undefined ? {} : { keychain: options.keychain }),
      ...(options.keyFile === undefined ? {} : { keyFile: options.keyFile }),
    }),
    ...(options.reports === undefined ? {} : { reportsRoot: options.reports }),
    ...(options.url === undefined ? {} : { prefillUrl: options.url }),
  });

  const address = await server.start();
  console.log(`Atomy is running. Open the editor at:\n\n  ${address.url}\n`);
  if (options.url !== undefined) {
    console.log(`Open browser starts at ${options.url} in a project without its own URL.\n`);
  }

  let stopping = false;
  const shutdown = (signal: string): void => {
    if (stopping) return;
    stopping = true;
    console.log(`\nStopping Atomy (${signal}).`);
    void server
      .stop()
      .catch(() => undefined)
      .then(() => process.exit(0));
  };

  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

await main();
