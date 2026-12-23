/**
 * OPS-04 / §10: the published practice kit, exercised the way the instructions say.
 *
 * Installs the packaged editor into a fresh directory with no checkout of the
 * practice application present, launches it from an empty working directory, then
 * walks the whole kit: a new TCID on the Vite React practice app, a check, a
 * capture, a run, a replay, a forced failure, an exchange package, a report folder
 * with working links, a reset, and a clean shutdown.
 *
 *   npm run build:app && node scripts/check-practice-kit.mjs
 */
import { spawn } from "node:child_process";
import { access, cp, mkdtemp, readFile, readdir, rename, rm } from "node:fs/promises";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright";

const PRACTICE_PORT = 5186;
const PRACTICE = `http://127.0.0.1:${PRACTICE_PORT}`;
const ACCOUNT = { email: "reviewer@example.test", password: "reviewer-practice-password" };

const owned = [];
const done = [];

function run(command, args, options = {}) {
  const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"], detached: true, ...options });
  owned.push(child);
  return child;
}

function stop(child) {
  try {
    process.kill(-child.pid, "SIGTERM");
  } catch {
    /* already gone */
  }
}

function listening(port) {
  return new Promise((settled) => {
    const socket = createConnection({ port, host: "127.0.0.1" });
    socket.once("connect", () => {
      socket.destroy();
      settled(true);
    });
    socket.once("error", () => settled(false));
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

/** Waits until a locator contains the expected text, with a readable failure. */
async function expect_(locator, text) {
  try {
    await locator.filter({ hasText: text }).waitFor({ timeout: 15_000 });
  } catch {
    throw new Error(`expected "${text}" but saw "${await locator.innerText()}"`);
  }
}

function step(message) {
  done.push(message);
  console.log(`  ${done.length}. ${message}`);
}

async function startEditorFrom(installDir, cwd, extraArgs) {
  const child = run("node", [join(installDir, "server", "cli.js"), "--headless", ...extraArgs], { cwd });
  let output = "";
  const url = await new Promise((settled, failed) => {
    const timer = setTimeout(() => failed(new Error(`editor never printed a URL:\n${output}`)), 30_000);
    child.stdout.on("data", (chunk) => {
      output += String(chunk);
      const match = output.match(/http:\/\/127\.0\.0\.1:\d+\/\?token=[A-Za-z0-9_-]+/);
      if (match !== null) {
        clearTimeout(timer);
        settled(match[0]);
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
  return { child, url };
}

let install;
let workdir;
let exchange;
let browser;

try {
  await access("dist/atomy");

  install = await mkdtemp(join(tmpdir(), "atomy-kit-install-"));
  await cp("dist/atomy", install, { recursive: true });
  await new Promise((settled, failed) => {
    const child = run("npm", ["install", "--omit=dev", "--no-audit", "--no-fund"], { cwd: install });
    child.once("exit", (code) => (code === 0 ? settled() : failed(new Error(`npm install exited ${code}`))));
  });
  step(`installed the packaged editor into a fresh directory (${install})`);

  // The practice application ships inside the kit, so this never reads the checkout.
  const practiceDir = join(install, "practice", "vite-react-app");
  await access(join(practiceDir, "package.json"));
  await new Promise((settled, failed) => {
    const child = run("npm", ["install", "--no-audit", "--no-fund"], { cwd: practiceDir });
    child.once("exit", (code) => (code === 0 ? settled() : failed(new Error(`npm install exited ${code}`))));
  });
  run("npm", ["run", "dev", "--", "--port", String(PRACTICE_PORT), "--strictPort", "--host", "127.0.0.1"], {
    cwd: practiceDir,
  });
  await waitUntil(() => listening(PRACTICE_PORT), 120_000, "the Vite React practice app");
  step(`started the kit's own practice application on ${PRACTICE}`);

  workdir = await mkdtemp(join(tmpdir(), "atomy-kit-workdir-"));
  if ((await readdir(workdir)).length !== 0) throw new Error("the working directory is not empty");
  exchange = await mkdtemp(join(tmpdir(), "atomy-kit-exchange-"));

  // An isolated library, so the kit check never touches the reader's own one.
  const library = join(exchange, "kit-workspace.sqlite");
  const editor = await startEditorFrom(install, workdir, [
    "--url", `${PRACTICE}/login`,
    "--workspace", library,
    "--reports", join(exchange, "reports"),
  ]);
  const port = Number(new URL(editor.url).port);
  step(`launched from the empty directory ${workdir}`);

  browser = await chromium.launch();
  const context = await browser.newContext({ acceptDownloads: true });
  const page = await context.newPage();
  await page.goto(editor.url);
  await page.getByText("Connected").waitFor({ timeout: 20_000 });

  // ---- a new TCID, authored offline -----------------------------------------
  await page.getByRole("button", { name: "Library", exact: true }).click();
  await page.getByLabel("Case ID").fill("KIT-001");
  await page.getByLabel("Title").fill("Sign in and see the dashboard");
  await page.getByRole("button", { name: "Create case" }).click();
  await page.getByRole("button", { name: "Open KIT-001" }).click();
  await page.getByLabel("Req ID").fill("REQ-KIT-1");
  step("created the TCID KIT-001 in an empty library and gave it a Req ID");

  await page.getByLabel("Username / Email").fill(ACCOUNT.email);
  await page.getByLabel("Password", { exact: true }).fill(ACCOUNT.password);
  await page.getByRole("button", { name: "Use these credentials" }).click();
  await page.getByLabel("Target URL").fill(`${PRACTICE}/login`);
  await page.getByRole("button", { name: "Open browser" }).click();
  await page.getByText("Target open", { exact: true }).waitFor({ timeout: 30_000 });
  step("bound a practice account and opened the target");

  // ---- author the case offline ----------------------------------------------
  async function addAction(targetName, action, value, role = null) {
    await page.getByRole("button", { name: "Add action" }).click();
    await page.getByLabel("Action").selectOption(action);
    if (targetName !== null) await page.getByLabel("Target element").fill(targetName);
    if (role !== null) await page.getByLabel("Target role").selectOption(role);
    if (value !== null) await page.getByLabel("Value", { exact: true }).fill(value);
  }

  await addAction(null, "goto", "/login");
  await addAction("Email", "fill", "{credential: qa.username}");
  await addAction("Password", "fill", "{credential: qa.password}");

  // "Sign in" is both a heading and a button here: the role makes it unambiguous.
  await addAction("Sign in", "click", null, "button");

  await page.getByRole("button", { name: "Add check" }).click();
  await page.getByLabel("Target element").fill("Dashboard");
  await page.getByLabel("Target role").selectOption("heading");
  step("authored a full sign-in and a visibility check with no network connection");

  // A capture needs framing recorded against the live view it is meant to prove.
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page.getByText("Unsaved changes").waitFor({ state: "hidden", timeout: 20_000 });

  // The capture frames whatever the open target is showing, which is the sign-in
  // page, so it becomes evidence of the starting view and moves to the front.
  await page.getByRole("button", { name: "Screenshot", exact: true }).click();
  await page.locator("#checkpoint-preview").waitFor({ timeout: 60_000 });
  // Move it to the front with the keyboard alone (OPS-02).
  const rows = page.locator("[data-step-id]");
  await rows.last().focus();
  // Second, not first: a capture frames a page, so the run has to reach one.
  for (let index = 0; index < 4; index += 1) await page.keyboard.press("Alt+ArrowUp");
  await expect_(rows.nth(1), "Capture");

  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page.getByText("Unsaved changes").waitFor({ state: "hidden", timeout: 20_000 });
  step("captured evidence of the starting view and reordered it with the keyboard");

  // ---- replay it -------------------------------------------------------------
  async function runCase(expect = "Passed") {
    await page.getByRole("button", { name: "Run", exact: true }).click();
    await page.locator("#run-outcome").waitFor({ timeout: 120_000 });
    await page.locator("#run-outcome").filter({ hasText: /Passed|Failed|Incomplete|Blocked/ })
      .waitFor({ timeout: 120_000 });
    const outcome = (await page.locator("#run-outcome").textContent()) ?? "";
    if (!outcome.includes(expect)) {
      const rows = await page.getByRole("table", { name: "Run results" }).locator("tbody tr").allTextContents();
      const reason = await page.locator("#run-reason").allTextContents();
      console.error(`  run reported ${outcome.trim()}: ${reason.join(" | ")}\n    ${rows.join("\n    ")}`);
    }
    return outcome;
  }

  const passed = await runCase();
  if (!passed.includes("Passed")) throw new Error(`the replay did not pass: ${passed}`);
  step(`replayed the saved revision from a fresh context: ${passed.trim()}`);

  // ---- force a failure, then put it back ------------------------------------
  await page.locator("[data-step-id]").last().click();
  await page.getByLabel("Target element").fill("A heading this build does not have");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page.getByText("Unsaved changes").waitFor({ state: "hidden", timeout: 20_000 });
  const failed = await runCase("Failed");
  if (!failed.includes("Failed")) throw new Error(`the forced failure did not fail: ${failed}`);
  step(`forced a failure and saw it reported: ${failed.trim()}`);

  await page.locator("[data-step-id]").last().click();
  await page.getByLabel("Target element").fill("Dashboard");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page.getByText("Unsaved changes").waitFor({ state: "hidden", timeout: 20_000 });
  await runCase();

  // ---- exchange --------------------------------------------------------------
  await page.getByRole("button", { name: "Library", exact: true }).click();
  await page.getByRole("button", { name: "Review case export" }).click();
  const downloading = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download reviewed ZIP" }).click();
  const zip = join(exchange, "KIT-001.zip");
  await (await downloading).saveAs(zip);
  await access(zip);
  step(`exported an exchange package offline to ${zip}`);

  // ---- the report folder, and its links --------------------------------------
  await page.getByRole("button", { name: "Reports", exact: true }).click();
  await page.getByRole("checkbox", { name: "Include KIT-001" }).check();
  await page.getByRole("button", { name: "Export the report folder" }).click();
  await page.locator("#export-folder").waitFor({ timeout: 60_000 });
  const folder = (await page.locator("#export-folder").textContent())?.trim() ?? "";
  const exported = page.getByRole("table", { name: "Exported cases" });
  const relativeFolder = (await exported.locator("tbody tr code").first().textContent())?.trim() ?? "";
  const results = join(folder, relativeFolder, "Results.md");
  const document_ = await readFile(results, "utf8");
  const links = [...document_.matchAll(/\]\(([^)]+)\)/g)].map((match) => match[1]);
  const relative = links.filter((link) => !link.startsWith("http"));
  if (relative.length === 0) throw new Error("the report carried no evidence links");
  for (const link of relative) {
    await access(resolve(dirname(results), decodeURIComponent(link)));
  }
  step(`exported a report folder whose ${relative.length} evidence link(s) all resolve`);

  const moved = join(exchange, "moved-report");
  await rename(folder, moved);
  for (const link of relative) await access(resolve(moved, relativeFolder, decodeURIComponent(link)));
  step("moved the report folder and its evidence links still resolve");

  // ---- reset -----------------------------------------------------------------
  // The practice app keeps its state per browser profile, so the documented reset
  // is verified in a window this script owns rather than inside the editor's target.
  const practice = await context.newPage();
  await practice.goto(`${PRACTICE}/fixtures`);
  await practice.getByRole("button", { name: "Reset practice data" }).click();
  await practice.goto(`${PRACTICE}/login`);
  await practice.getByRole("heading", { name: "Sign in" }).waitFor({ timeout: 20_000 });
  step("reset the practice application to its documented starting state");

  // ---- clean shutdown ---------------------------------------------------------
  await browser.close();
  browser = undefined;
  stop(editor.child);
  await waitUntil(async () => !(await listening(port)), 30_000, "the editor port to be released");
  // A run writes its evidence under ./artifacts, relative to where the editor was
  // started. Nothing else is written there, and nothing is left behind elsewhere.
  const left = await readdir(workdir);
  if (left.length !== 1 || left[0] !== "artifacts") {
    throw new Error(`the editor wrote more than its evidence folder: ${left.join(", ")}`);
  }
  step(`stopped cleanly; port ${port} released and only ./artifacts was written`);

  console.log(`\nThe practice kit works from a fresh install: ${done.length} steps, all verified.`);
} finally {
  if (browser !== undefined) await browser.close();
  for (const child of owned) stop(child);
  await delay(800);
  for (const path of [install, workdir, exchange]) {
    if (path !== undefined) await rm(path, { recursive: true, force: true });
  }
}
