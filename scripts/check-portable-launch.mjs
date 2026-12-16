/**
 * Starts the packaged editor from an unrelated empty directory, with no checkout of
 * either practice application present, and drives it against both running apps.
 *
 *   npm run build:app && node scripts/check-portable-launch.mjs
 */
import { spawn } from "node:child_process";
import { mkdtemp, readdir, rm, cp, access } from "node:fs/promises";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright";

const PYSX = "http://127.0.0.1:8781";
const VITE = "http://127.0.0.1:5184";
const owned = [];

function run(command, args, options = {}) {
  const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"], detached: true, ...options });
  owned.push(child);
  return child;
}

function listening(port) {
  return new Promise((done) => {
    const socket = createConnection({ port, host: "127.0.0.1" });
    socket.once("connect", () => {
      socket.destroy();
      done(true);
    });
    socket.once("error", () => done(false));
  });
}

async function waitUntil(check, timeoutMs, what) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await delay(200);
  }
  throw new Error(`timed out waiting for ${what}`);
}

function stop(child) {
  try {
    process.kill(-child.pid, "SIGTERM");
  } catch {
    /* already gone */
  }
}

/** Starts the packaged CLI from `cwd` and returns the editor URL it printed. */
async function startEditorFrom(installDir, cwd, extraArgs) {
  const child = run("node", [join(installDir, "server", "cli.js"), "--headless", ...extraArgs], { cwd });
  let output = "";
  const url = await new Promise((done, failed) => {
    const timer = setTimeout(() => failed(new Error(`editor never printed a URL:\n${output}`)), 30_000);
    child.stdout.on("data", (chunk) => {
      output += String(chunk);
      const match = output.match(/http:\/\/127\.0\.0\.1:\d+\/\?token=[A-Za-z0-9_-]+/);
      if (match !== null) {
        clearTimeout(timer);
        done(match[0]);
      }
    });
    child.stderr.on("data", (chunk) => {
      output += String(chunk);
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      failed(new Error(`editor exited with ${code}:\n${output}`));
    });
  });
  return { child, url, output };
}

async function driveEditor(url) {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.goto(url);
    await page.getByText("Connected").waitFor({ timeout: 15_000 });

    for (const target of [`${PYSX}/login`, `${VITE}/login`]) {
      await page.getByLabel("Target URL").fill(target);
      await page.getByRole("button", { name: "Open target" }).click();
      await page.getByText("Target open", { exact: true }).waitFor({ timeout: 20_000 });
      console.log(`  opened ${target}`);
      await page.getByRole("button", { name: "Close target" }).click();
      await page.getByText("No target open", { exact: true }).waitFor({ timeout: 10_000 });
    }
  } finally {
    await browser.close();
  }
}

let install;
let workdir;
try {
  await access("dist/atomy");

  // ---- stage the install somewhere unrelated to this repository ---------------
  install = await mkdtemp(join(tmpdir(), "atomy-install-"));
  await cp("dist/atomy", install, { recursive: true });
  console.log(`Staged the packaged editor in ${install}`);

  await new Promise((done, failed) => {
    const child = run("npm", ["install", "--omit=dev", "--no-audit", "--no-fund"], { cwd: install });
    child.once("exit", (code) => (code === 0 ? done() : failed(new Error(`npm install exited ${code}`))));
  });

  // ---- start both practice applications, from their own directories ----------
  run("uv", ["run", "--project", ".", "pysx", "--app", "app:app", "--port", "8781"], {
    cwd: resolve("fixtures/pysx-app"),
  });
  run("npx", ["vite", "--port", "5184", "--strictPort", "--host", "127.0.0.1"], {
    cwd: resolve("fixtures/vite-react-app"),
  });
  await waitUntil(() => listening(8781), 60_000, "the PYSX practice app");
  await waitUntil(() => listening(5184), 60_000, "the Vite practice app");
  console.log("Both practice applications are running");

  // ---- launch the editor from an empty, unrelated working directory ----------
  workdir = await mkdtemp(join(tmpdir(), "atomy-workdir-"));
  if ((await readdir(workdir)).length !== 0) throw new Error("the working directory is not empty");
  console.log(`Launching from the empty directory ${workdir}`);

  const first = await startEditorFrom(install, workdir, ["--url", `${PYSX}/login`]);
  console.log(`  editor URL: ${first.url}`);
  const port = Number(new URL(first.url).port);
  await driveEditor(first.url);

  // ---- stop cleanly ----------------------------------------------------------
  stop(first.child);
  await waitUntil(async () => !(await listening(port)), 20_000, "the editor port to be released");
  console.log(`  stopped cleanly; port ${port} released`);
  if ((await readdir(workdir)).length !== 0) {
    throw new Error(`the editor wrote into its working directory: ${await readdir(workdir)}`);
  }

  // ---- and restart ------------------------------------------------------------
  const second = await startEditorFrom(install, workdir, []);
  console.log(`  restarted at ${second.url}`);
  if (second.url === first.url) throw new Error("the restart reused the previous session token");
  await driveEditor(second.url);
  const secondPort = Number(new URL(second.url).port);
  stop(second.child);
  await waitUntil(async () => !(await listening(secondPort)), 20_000, "the restarted editor to stop");

  console.log("\nThe packaged editor started, served both targets, stopped and restarted cleanly.");
} finally {
  for (const child of owned) stop(child);
  await delay(800);
  if (install !== undefined) await rm(install, { recursive: true, force: true });
  if (workdir !== undefined) await rm(workdir, { recursive: true, force: true });
}
