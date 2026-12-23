/**
 * Starts the packaged editor from an unrelated empty directory, with no checkout of
 * the practice application present, and drives it against the running fixture.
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
async function startEditorFrom(installDir, cwd, extraArgs, env = process.env) {
  const child = run("node", [join(installDir, "server", "cli.js"), "--headless", ...extraArgs], { cwd, env });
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

    for (const target of [`${VITE}/login`]) {
      await page.getByLabel("Target URL").fill(target);
      await page.getByRole("button", { name: "Open browser" }).click();
      await page.getByText("Target open", { exact: true }).waitFor({ timeout: 20_000 });
      console.log(`  opened ${target}`);
      await page.getByRole("button", { name: "Close target" }).click();
      await page.getByText("No target open", { exact: true }).waitFor({ timeout: 10_000 });
    }
  } finally {
    await browser.close();
  }
}

async function expectBrowserRemedy(url) {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.goto(url);
    await page.getByText("Connected").waitFor({ timeout: 15_000 });
    await page.getByLabel("Target URL").fill(`${VITE}/login`);
    await page.getByRole("button", { name: "Open browser" }).click();
    const remedy = page.getByText(/is not available on this machine\./).first();
    await remedy.waitFor({ timeout: 15_000 });
    console.log(`  without a browser it says: ${(await remedy.innerText()).trim()}`);
  } finally {
    await browser.close();
  }
}

async function filesUnder(folder) {
  const entries = await readdir(folder, { recursive: true, withFileTypes: true });
  return entries.filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name));
}

let install;
let workdir;
let state;
try {
  await access("dist/atomy");

  const private_ = (await filesUnder("dist/atomy")).filter((file) => /\.(sqlite|sqlite-wal|sqlite-shm|env|pem|key)$|\.test\./.test(file));
  if (private_.length > 0) throw new Error(`the package carries files it must not: ${private_.join(", ")}`);

  // ---- stage the install somewhere unrelated to this repository ---------------
  install = await mkdtemp(join(tmpdir(), "atomy-install-"));
  await cp("dist/atomy", install, { recursive: true });
  console.log(`Staged the packaged editor in ${install}`);

  await new Promise((done, failed) => {
    const child = run("npm", ["install", "--omit=dev", "--no-audit", "--no-fund"], { cwd: install });
    child.once("exit", (code) => (code === 0 ? done() : failed(new Error(`npm install exited ${code}`))));
  });

  // ---- start the practice application ----------
  run("npx", ["vite", "--port", "5184", "--strictPort", "--host", "127.0.0.1"], {
    cwd: resolve("fixtures/vite-react-app"),
  });
  await waitUntil(() => listening(5184), 60_000, "the Vite practice app");
  console.log("The practice application is running");

  // ---- launch the editor from an empty, unrelated working directory ----------
  workdir = await mkdtemp(join(tmpdir(), "atomy-workdir-"));
  if ((await readdir(workdir)).length !== 0) throw new Error("the working directory is not empty");
  console.log(`Launching from the empty directory ${workdir}`);

  state = await mkdtemp(join(tmpdir(), "atomy-state-"));
  const library = ["--workspace", join(state, "library.sqlite"), "--reports", join(state, "reports")];
  const first = await startEditorFrom(install, workdir, library);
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
  const second = await startEditorFrom(install, workdir, library);
  console.log(`  restarted at ${second.url}`);
  if (second.url === first.url) throw new Error("the restart reused the previous session token");
  await driveEditor(second.url);
  const secondPort = Number(new URL(second.url).port);
  stop(second.child);
  await waitUntil(async () => !(await listening(secondPort)), 20_000, "the restarted editor to stop");

  const without = await startEditorFrom(install, workdir, library, { ...process.env, PLAYWRIGHT_BROWSERS_PATH: join(state, "no-browsers") });
  await expectBrowserRemedy(without.url);
  stop(without.child);

  for (const script of ["seed-practice-library.mjs", "make-poc-store.mjs"]) {
    await new Promise((done, failed) => {
      const child = run("node", [join(install, "practice", "m7", script), join(state, `${script}.sqlite`), VITE], { cwd: workdir });
      child.once("exit", (code) => (code === 0 ? done() : failed(new Error(`${script} exited ${code}`))));
    });
  }
  console.log("  the kit wrote its practice library and POC store");

  console.log("\nThe packaged editor started, opened the Vite practice target, stopped and restarted cleanly.");
} finally {
  for (const child of owned) stop(child);
  await delay(800);
  if (install !== undefined) await rm(install, { recursive: true, force: true });
  if (workdir !== undefined) await rm(workdir, { recursive: true, force: true });
  if (state !== undefined) await rm(state, { recursive: true, force: true });
}
