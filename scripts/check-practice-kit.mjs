/**
 * OPS-04 / §10: the published practice kit, exercised the way the instructions say.
 *
 * Installs the packaged editor into a fresh directory with no checkout of the
 * practice application present, launches it from an empty working directory, then
 * walks the whole kit: a new project, a workbook case for the Vite React practice
 * app, a check, a capture, a run, a forced failure and its fix, an exchange package, a report folder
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
import ExcelJS from "exceljs";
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

async function writeSignInWorkbook(file) {
  const reference = (id) => `"{credential: cred_0000000000000000000000000000000${id}}"`;
  const yaml = `formatVersion: 2
group:
  name: Login
  order: 1
  sheet: Login
caseOrder: 1
case:
  schemaVersion: 2
  kind: case
  uuid: 9a7b3c21-3a65-4e51-8c82-16307b60b7a1
  id: KIT-001
  name: Sign in and see the dashboard
  revisionId: b8605fad-e6f3-4f82-a379-03c3a0dc88a1
  credentials:
    - {id: cred_00000000000000000000000000000001, role: username, site: "${PRACTICE}", field: Email}
    - {id: cred_00000000000000000000000000000002, role: password, site: "${PRACTICE}", field: Password}
  sections:
    - id: main
      name: Main
      steps:
        - {id: open, kind: action, enabled: true, action: goto, value: "${PRACTICE}/login"}
        - {id: email, kind: action, enabled: true, action: fill, target: {label: Email}, value: ${reference(1)}}
        - {id: password, kind: action, enabled: true, action: fill, target: {label: Password}, value: ${reference(2)}}
        - {id: submit, kind: action, enabled: true, action: click, target: {role: button, name: Sign in}}
dependencies: []
resolutions: []
assets: []
history:
  - entityId: 9a7b3c21-3a65-4e51-8c82-16307b60b7a1
    revisionId: b8605fad-e6f3-4f82-a379-03c3a0dc88a1
    parentRevisionIds: []
`;
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("Login");
  sheet.addRow(["YAML"]);
  sheet.addRow([yaml]);
  await workbook.xlsx.writeFile(file);
  return file;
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
    "--vault", join(exchange, "vault"),
    "--key-file", join(exchange, "vault.key"),
  ]);
  const port = Number(new URL(editor.url).port);
  step(`launched from the empty directory ${workdir}`);

  browser = await chromium.launch();
  const context = await browser.newContext({ acceptDownloads: true });
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  await page.goto(editor.url);

  async function chooseFromMenu(menu, item) {
    await page.getByRole("button", { name: menu, exact: true }).click();
    await page.getByRole("menuitem", { name: item, exact: true }).click();
  }
  const goBack = () => page.getByRole("button", { name: /^Back to/ }).click();

  await page.locator("#new-project:enabled").waitFor({ timeout: 20_000 });
  await page.locator("#new-project").click();
  await page.getByLabel("Project name").fill("Kit practice");
  await page.getByRole("button", { name: "Create project" }).click();
  await page.getByRole("heading", { name: "Kit practice", level: 1 }).waitFor({ timeout: 10_000 });
  await chooseFromMenu("Project", "Import and export");
  await page.getByLabel("Workbook (.xlsx)").setInputFiles(await writeSignInWorkbook(join(exchange, "kit-cases.xlsx")));
  await page.getByRole("button", { name: "Confirm import" }).click();
  await page.getByText(/KIT-001 added/).waitFor({ timeout: 20_000 });
  await goBack();
  step("created a project in an empty library and imported KIT-001 from a workbook");

  await page.getByRole("button", { name: "Open browser", exact: true }).click();
  await page.locator("#open-browser:enabled").waitFor({ timeout: 30_000 });
  await page.getByRole("button", { name: "Details for KIT-001" }).click();
  await page.getByRole("button", { name: "Edit KIT-001" }).click();
  await page.getByRole("button", { name: "Case details", exact: true }).click();
  await page.getByLabel("Req ID").fill("REQ-KIT-1");
  step("opened the browser and gave the case a Req ID");

  const steps = page.getByRole("listbox", { name: "Steps" }).getByRole("option");
  async function saveCase() {
    await page.locator("#save-case").click();
    await page.locator("#unsaved-state").waitFor({ state: "detached", timeout: 20_000 });
  }

  await chooseFromMenu("Insert", "Add step at the end");
  await page.getByRole("button", { name: "Add check" }).click();
  await page.getByLabel("Element", { exact: true }).fill("Dashboard");
  await page.getByText("More options").click();
  await page.getByLabel("Element type").selectOption("heading");
  await page.getByRole("button", { name: "Save Step" }).click();
  await expect_(steps.last(), "Dashboard");
  await saveCase();
  step("added a visibility check in the editor");

  await chooseFromMenu("Insert", "Add after");
  await page.getByRole("button", { name: "Add check" }).click();
  await page.getByLabel("Element", { exact: true }).fill("Sign in");
  await page.getByText("More options").click();
  await page.getByLabel("Element type").selectOption("heading");
  await page.getByRole("checkbox", { name: "Take a screenshot" }).check();
  await page.getByLabel("Screenshot caption").fill("The sign-in page");
  await page.getByRole("button", { name: "Save Step" }).click();
  await expect_(steps.last(), "Sign in");
  await steps.last().focus();
  for (let index = 0; index < 4; index += 1) await page.keyboard.press("Alt+ArrowUp");
  await expect_(steps.nth(1), "Sign in");
  await saveCase();
  await goBack();
  step("added a check that takes a screenshot of the sign-in page and reordered it with the keyboard");

  // ---- replay it -------------------------------------------------------------
  const outcome = page.locator("#run-outcome");
  async function runResult(expected) {
    try {
      await outcome.filter({ hasText: expected }).waitFor({ timeout: 60_000 });
    } catch {
      const rows = await page.getByRole("table", { name: "Run results" }).locator("tbody tr").allTextContents();
      const reason = await page.locator("#run-reason").allTextContents();
      throw new Error(`${await outcome.innerText()}: ${reason.join(" | ")}\n    ${rows.join("\n    ")}`);
    }
    return (await outcome.innerText()).trim();
  }

  await page.getByRole("button", { name: "Run KIT-001" }).click();
  for (const [field, value] of Object.entries({ Email: ACCOUNT.email, Password: ACCOUNT.password })) {
    const needed = page.getByRole("group", { name: field, exact: true });
    await needed.getByLabel("New local name").fill(`Kit ${field}`);
    await needed.getByLabel("New value").fill(value);
    await needed.getByRole("button", { name: `Save for ${field}` }).click();
    await needed.getByText("Confirmed.").waitFor({ timeout: 10_000 });
  }
  await page.getByRole("button", { name: "Continue run" }).click();
  step(`saved the values it asked for and replayed it from a fresh context: ${await runResult("Passed")}`);
  await goBack();

  // ---- force a failure, then put it back ------------------------------------
  async function expectHeading(name) {
    await page.getByLabel("Element", { exact: true }).fill(name);
    await saveCase();
    await goBack();
  }

  await page.getByRole("button", { name: "Edit KIT-001" }).click();
  await steps.last().click();
  await expectHeading("A heading this build does not have");
  await page.getByRole("button", { name: "Run KIT-001" }).click();
  step(`forced a failure and saw it reported: ${await runResult("Failed")}`);

  await page.getByRole("button", { name: "Edit failing step" }).click();
  await page.locator("#properties :focus").waitFor();
  await expectHeading("Dashboard");
  await page.getByRole("button", { name: "Run again" }).click();
  await runResult("Passed");
  step("went from the failure to its step, corrected it and passed again");
  await goBack();

  // ---- exchange --------------------------------------------------------------
  await chooseFromMenu("Project", "Import and export");
  await page.getByLabel("Case to export").selectOption({ label: "KIT-001 · Sign in and see the dashboard" });
  await page.getByRole("button", { name: "Review case export" }).click();
  const downloading = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download reviewed ZIP" }).click();
  const zip = join(exchange, "KIT-001.zip");
  await (await downloading).saveAs(zip);
  await access(zip);
  step(`exported an exchange package offline to ${zip}`);

  // ---- the report folder, and its links --------------------------------------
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
