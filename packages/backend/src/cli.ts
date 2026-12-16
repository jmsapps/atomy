#!/usr/bin/env node
import { parseTargetUrl } from "@atomy/core";
import { EditorServer } from "./editor-server.js";
import { resolveGuiRoot } from "./gui-root.js";
import { homedir } from "node:os";
import { join } from "node:path";
import { RecorderSession } from "./recorder-session.js";
import { WorkspaceStore } from "./workspace-store.js";
import { TargetController } from "./target-controller.js";

interface Options {
  readonly url: string | undefined;
  readonly port: number;
  readonly headless: boolean;
}

function parseArgs(argv: readonly string[]): Options {
  let url: string | undefined;
  let port = 0;
  let headless = false;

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
    } else if (arg === "--headless") {
      headless = true;
    } else if (arg === "--help" || arg === "-h") {
      console.log("Usage: atomy [--url <absolute http(s) URL>] [--port <port>] [--headless]");
      process.exit(0);
    }
  }

  return { url, port: Number.isFinite(port) ? port : 0, headless };
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));

  if (options.url !== undefined) {
    const parsed = parseTargetUrl(options.url);
    if (!parsed.ok) {
      console.error(`atomy: --url was not accepted. ${parsed.message}`);
      process.exit(2);
    }
  }

  const store = new WorkspaceStore(join(homedir(), ".atomy", "workspace.sqlite"));
  const workspace = store.listWorkspaces()[0] ?? store.createWorkspace("Default workspace");
  const recorder = new RecorderSession();
  const controller = new TargetController({ headless: options.headless, recorder });
  const server = new EditorServer({
    guiRoot: resolveGuiRoot(),
    controller,
    recorder,
    store,
    workspaceId: workspace.id,
    port: options.port,
    ...(options.url === undefined ? {} : { prefillUrl: options.url }),
  });

  const address = await server.start();
  console.log(`Atomy is running. Open the editor at:\n\n  ${address.url}\n`);
  if (options.url !== undefined) {
    console.log(`The target field is prefilled with ${options.url}. Choose "Open target" to open it.\n`);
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
