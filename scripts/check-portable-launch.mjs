/**
 * Starts the packaged editor from an unrelated empty directory, with no checkout of
 * the practice application present, and drives it against the running fixture.
 *
 *   npm run build:app && node scripts/check-portable-launch.mjs
 */
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtemp, readdir, readFile, rm, cp, access } from "node:fs/promises";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright";

const VITE = "http://127.0.0.1:5184";
const LAUNCH_PROJECT = "Launch check";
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
async function startEditorFrom(installDir, cwd, extraArgs, env = process.env, launcher = ["node"]) {
  const [command, ...prefix] = launcher;
  const child = run(command, [...prefix, join(installDir, "server", "cli.js"), "--headless", ...extraArgs], { cwd, env });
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
  return { child, url, log: () => output };
}

async function openProject(page, url, name) {
  await page.goto(url);
  await page.getByRole("button", { name: `Open ${name}`, exact: true }).click();
  await page.getByRole("heading", { name, level: 1 }).waitFor({ timeout: 15_000 });
}

async function chooseTool(page, name) {
  await page.getByRole("button", { name: "Project", exact: true }).click();
  await page.getByRole("menuitem", { name, exact: true }).click();
}

async function openLaunchProject(page, url) {
  await page.goto(url);
  await page.locator("#new-project:enabled").waitFor({ timeout: 15_000 });
  if ((await page.getByRole("button", { name: `Open ${LAUNCH_PROJECT}`, exact: true }).count()) > 0) {
    await openProject(page, url, LAUNCH_PROJECT);
    return;
  }
  await page.locator("#new-project").click();
  await page.getByLabel("Project name").fill(LAUNCH_PROJECT);
  await page.getByRole("button", { name: "Create project" }).click();
  await chooseTool(page, "Project details");
  await page.getByLabel("Project URL").fill(`${VITE}/login`);
  await page.getByRole("button", { name: "Save details" }).click();
  await page.getByText("Saved.", { exact: true }).waitFor({ timeout: 10_000 });
  await page.getByRole("button", { name: /^Back to/ }).click();
}

async function driveEditor(url) {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const opened = new Promise((done) => {
      page.on("websocket", (socket) => socket.on("framereceived", ({ payload }) => {
        const event = JSON.parse(String(payload));
        if (event.type === "status" && event.target === "open") done(event.targetUrl);
      }));
    });
    await openLaunchProject(page, url);
    await page.getByRole("button", { name: "Open browser", exact: true }).click();
    const destination = await Promise.race([opened, delay(20_000, "no page")]);
    if (destination !== `${VITE}/login`) throw new Error(`Open browser reached ${destination}`);
    console.log(`  opened ${VITE}/login`);
  } finally {
    await browser.close();
  }
}

async function expectBrowserRemedy(url) {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await openLaunchProject(page, url);
    await page.getByRole("button", { name: "Open browser", exact: true }).click();
    const remedy = page.getByText(/is not available on this machine\./).first();
    await remedy.waitFor({ timeout: 15_000 });
    console.log(`  without a browser it says: ${(await remedy.innerText()).trim()}`);
  } finally {
    await browser.close();
  }
}

const OFFLINE = [
  "/usr/bin/sandbox-exec",
  "-p",
  '(version 1)(allow default)(deny network-outbound)(allow network-outbound (remote ip "localhost:*"))(allow network-outbound (remote unix-socket))',
  "node",
];
const SAVED = { Email: "qa@example.test", Password: "practice-password" };

function security(...args) {
  execFileSync("/usr/bin/security", args, { stdio: "ignore" });
}

async function runPracticeCase(page, url) {
  await openProject(page, url, "Customer Portal");
  await page.getByRole("button", { name: "Run ACC-001", exact: true }).click();
}

async function saveAndRun(page, url) {
  await runPracticeCase(page, url);
  for (const [field, value] of Object.entries(SAVED)) {
    const needed = page.getByRole("group", { name: field, exact: true });
    await needed.getByLabel("New local name").fill(`Practice ${field}`);
    await needed.getByLabel("New value").fill(value);
    await needed.getByRole("button", { name: `Save for ${field}` }).click();
    await needed.getByText("Confirmed.").waitFor({ timeout: 10_000 });
  }
  await page.getByRole("button", { name: "Continue run" }).click();
  await page.locator("#run-outcome", { hasText: "Passed" }).waitFor({ timeout: 30_000 });
}

async function runAgain(page, url) {
  await runPracticeCase(page, url);
  await page.locator("#run-outcome", { hasText: "Passed" }).waitFor({ timeout: 30_000 });
  if (await page.getByRole("button", { name: "Continue run" }).count()) throw new Error("the restarted editor asked for saved values again");
}

async function expectNothingReadable(vault, folders, logs) {
  if ((await filesUnder(vault)).length !== 2) throw new Error("the vault does not hold exactly the two saved values");
  for (const file of (await Promise.all(folders.map(filesUnder))).flat()) {
    const bytes = await readFile(file);
    if (Object.values(SAVED).some((value) => bytes.includes(value))) throw new Error(`a saved value is readable in ${file}`);
  }
  if (Object.values(SAVED).some((value) => logs.join("").includes(value))) throw new Error("a saved value reached the log");
}

async function checkSavedValues(install, workdir, state) {
  const vault = join(state, "vault");
  const keychain = join(state, "disposable.keychain-db");
  const password = randomBytes(12).toString("hex");
  const library = join(state, "seed-practice-library.mjs.sqlite");
  const freshLibrary = join(state, "fresh-library.sqlite");
  const mac = (chosenKeychain) => ["--vault", vault, "--keychain", chosenKeychain];
  const logs = [];
  await cp(library, freshLibrary);
  const browser = await chromium.launch();

  async function withEditor(protection, use) {
    const editor = await startEditorFrom(
      install,
      workdir,
      ["--workspace", library, ...protection],
      process.env,
      OFFLINE,
    );
    const page = await browser.newPage();
    try {
      await use(page, editor.url);
    } finally {
      await page.close();
      stop(editor.child);
      const port = Number(new URL(editor.url).port);
      await waitUntil(async () => !(await listening(port)), 20_000, "the offline editor to stop");
      logs.push(editor.log());
    }
  }

  security("create-keychain", "-p", password, keychain);
  security("set-keychain-settings", keychain);
  try {
    await withEditor(mac(keychain), saveAndRun);
    console.log("  offline, it saved two values in the vault and ran a case with them");

    await withEditor(mac(keychain), runAgain);
    console.log("  after a restart it ran again without asking for them");

    security("lock-keychain", keychain);
    await withEditor(mac(keychain), async (page, url) => {
      await runPracticeCase(page, url);
      await page.getByRole("alert").getByText("Saved values are locked.").waitFor({ timeout: 15_000 });
      await openProject(page, url, "Customer Portal");
      await chooseTool(page, "Saved values");
      await page.getByRole("button", { name: "Unlock" }).waitFor({ timeout: 10_000 });
    });
    console.log("  with the keychain locked it refused to run and offered Unlock");

    await withEditor(mac(join(state, "missing.keychain-db")), async (page, url) => {
      await openProject(page, url, "Customer Portal");
      await chooseTool(page, "Saved values");
      await page.getByRole("button", { name: "Check again" }).waitFor({ timeout: 15_000 });
    });
    console.log("  without a keychain it explained how to restore access");

    await expectNothingReadable(vault, [state, workdir], logs);

    const windowsVault = join(state, "windows-vault");
    const windows = ["--vault", windowsVault, "--key-file", join(state, "windows-vault.key")];
    await cp(freshLibrary, library);
    await withEditor(windows, saveAndRun);
    await withEditor(windows, runAgain);
    await expectNothingReadable(windowsVault, [state, workdir], logs);
    console.log("  with the Windows key file it saved, ran, restarted and ran again");
    console.log("  no saved value is readable in the library, vault, run evidence or log");
  } finally {
    await browser.close();
    security("delete-keychain", keychain);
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
  await Promise.all(["seed-practice-library", "make-poc-store"].map((name) => access(join(state, `${name}.mjs.sqlite`))));
  console.log("  the kit wrote its practice library and POC store");

  if (process.platform === "darwin") await checkSavedValues(install, workdir, state);

  console.log("\nThe packaged editor started, opened the Vite practice target, stopped and restarted cleanly.");
} finally {
  for (const child of owned) stop(child);
  await delay(800);
  if (install !== undefined) await rm(install, { recursive: true, force: true });
  if (workdir !== undefined) await rm(workdir, { recursive: true, force: true });
  if (state !== undefined) await rm(state, { recursive: true, force: true });
}
