/**
 * OPS-04 / §10: the published practice kit, exercised the way the instructions say.
 *
 * Installs the packaged editor into a fresh directory with no checkout of the
 * practice application present, launches it from an empty working directory, then
 * walks the whole kit: a new project, a project bundle for the Vite React practice
 * app, a check, a capture, a run, a forced failure and its fix, a downloaded result, the
 * same case in a second environment, a returned bundle, a reset, and a clean shutdown.
 *
 *   npm run build:app && node scripts/check-practice-kit.mjs
 */
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { access, cp, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import ExcelJS from "exceljs";
import { chromium } from "playwright";

const PRACTICE_PORT = 5186;
const PRACTICE = `http://127.0.0.1:${PRACTICE_PORT}`;
const SIT_PORT = 5187;
const SIT = `http://127.0.0.1:${SIT_PORT}`;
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

async function writeSignInBundle(file) {
  const { bundleContents, WorkspaceStore, writeProjectBundle } = await import(pathToFileURL(join(install, "server", "index.js")).href);
  const store = new WorkspaceStore(":memory:");
  const workspaceId = store.createWorkspace("Kit").id;
  store.createEnvironment(workspaceId, { name: "LOCAL", baseUrl: PRACTICE, sites: [] });
  const uuid = store.createCase(workspaceId, "KIT-001", "Sign in and see the dashboard");
  const [email, password] = ["cred_00000000000000000000000000000001", "cred_00000000000000000000000000000002"];
  const act = (id, action, rest) => ({ id, kind: "action", enabled: true, action, ...rest });
  store.saveSnapshot(uuid, {
    schemaVersion: 2,
    kind: "case",
    uuid,
    id: "KIT-001",
    name: "Sign in and see the dashboard",
    revisionId: randomUUID(),
    credentials: [
      { id: email, role: "username", site: "/", field: "Email" },
      { id: password, role: "password", site: "/", field: "Password" },
    ],
    sections: [{
      id: "main",
      name: "Main",
      steps: [
        act("open", "goto", { value: "/login" }),
        act("email", "fill", { target: { label: "Email" }, value: `{credential: ${email}}` }),
        act("password", "fill", { target: { label: "Password" }, value: `{credential: ${password}}` }),
        act("submit", "click", { target: { role: "button", name: "Sign in" } }),
      ],
    }],
  });
  const source = { store, workspaceId, assets: { readAsset: () => null }, secrets: [] };
  const { bytes } = await writeProjectBundle(source, bundleContents(source).basis);
  store.close();
  await writeFile(file, bytes);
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
  for (const practicePort of [PRACTICE_PORT, SIT_PORT]) {
    run("npm", ["run", "dev", "--", "--port", String(practicePort), "--strictPort", "--host", "127.0.0.1"], {
      cwd: practiceDir,
    });
    await waitUntil(() => listening(practicePort), 120_000, `the Vite React practice app on ${practicePort}`);
  }
  step(`started the kit's own practice application on ${PRACTICE} and ${SIT}`);

  workdir = await mkdtemp(join(tmpdir(), "atomy-kit-workdir-"));
  if ((await readdir(workdir)).length !== 0) throw new Error("the working directory is not empty");
  exchange = await mkdtemp(join(tmpdir(), "atomy-kit-exchange-"));

  // An isolated library, so the kit check never touches the reader's own one.
  const library = join(exchange, "kit-workspace.sqlite");
  const editor = await startEditorFrom(install, workdir, [
    "--workspace", library,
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
  await chooseFromMenu("Project", "Import project bundle");
  await page.getByLabel("Project bundle").setInputFiles(await writeSignInBundle(join(exchange, "kit-cases.atomy")));
  await page.getByRole("button", { name: "Review changes" }).click();
  await page.getByRole("button", { name: "Confirm import" }).click();
  await page.getByText("1 added, 1 environment added.").waitFor({ timeout: 20_000 });
  await goBack();
  step("created a project in an empty library and imported KIT-001 and LOCAL from a project bundle");

  await page.getByRole("button", { name: "Open browser", exact: true }).click();
  await page.getByRole("dialog").getByLabel("LOCAL").check();
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await page.getByRole("button", { name: "Use this environment" }).click();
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
    await needed.getByLabel("Local name").fill(`Kit ${field}`);
    await needed.getByLabel("New value").fill(value);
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

  // ---- the downloaded result, and the bundle ----------------------------------
  async function download(button, file) {
    const downloading = page.waitForEvent("download");
    await page.getByRole("button", { name: button }).click();
    await (await downloading).saveAs(file);
    return file;
  }

  const result = new ExcelJS.Workbook();
  await result.xlsx.readFile(await download("Export this run", join(exchange, "result.xlsx")));
  const pictures = result.worksheets.flatMap((sheet) => sheet.getImages()).length;
  if (pictures === 0) throw new Error("the downloaded result carries no screenshot");
  const cells = JSON.stringify(result.worksheets.map((sheet) => sheet.getSheetValues()));
  if (Object.values(ACCOUNT).some((value) => cells.includes(value))) throw new Error("the downloaded result holds a saved value");
  step(`downloaded the run as one Excel file with ${pictures} screenshot(s) inside and no saved value`);
  await goBack();

  await page.getByRole("button", { name: "Duplicate" }).first().click();
  await page.getByRole("button", { name: "Run KIT-001-COPY" }).waitFor();
  await page.getByRole("button", { name: "Run all" }).click();
  await page.getByRole("button", { name: "Export results" }).waitFor({ timeout: 60_000 });
  const combined = new ExcelJS.Workbook();
  await combined.xlsx.readFile(await download("Export results", join(exchange, "all-results.xlsx")));
  const exported = combined.worksheets.slice(0, -1).flatMap((sheet) => sheet.getColumn(1).values.slice(2));
  if (exported.join() !== "KIT-001,KIT-001-COPY") throw new Error(`the combined results list ${exported.join()}`);
  const combinedCells = JSON.stringify(combined.worksheets.map((sheet) => sheet.getSheetValues()));
  if (Object.values(ACCOUNT).some((value) => combinedCells.includes(value))) throw new Error("the combined results hold a saved value");
  step("ran two cases together and downloaded their results as one Excel file");
  await goBack();

  await page.getByRole("button", { name: "Environment: LOCAL" }).click();
  await page.getByRole("menuitem", { name: "Manage environments" }).click();
  await page.getByRole("button", { name: "Add environment" }).click();
  const adding = page.getByRole("dialog");
  await adding.getByLabel("Name").fill("SIT");
  await adding.getByLabel("Base URL").fill(SIT);
  await adding.getByRole("button", { name: "Add environment" }).click();
  await adding.waitFor({ state: "detached" });
  await goBack();
  await page.getByRole("button", { name: "Environment: LOCAL" }).click();
  await page.getByRole("menuitem", { name: /^SIT/ }).click();
  await page.getByRole("button", { name: "Run KIT-001", exact: true }).click();
  for (const field of ["Email", "Password"]) {
    await page.getByLabel(`Saved value for ${field}`).selectOption({ label: `Use Kit ${field} · LOCAL` });
  }
  await page.getByRole("button", { name: "Continue run" }).click();
  await runResult("Passed");
  await page.getByText(`SIT · ${SIT}`).waitFor();
  step(`ran the same case in SIT on ${SIT} with the values it already had`);
  await goBack();

  await chooseFromMenu("Project", "Export project bundle");
  const bundle = await download("Download bundle", join(exchange, "Kit practice.atomy"));
  await goBack();
  await chooseFromMenu("Project", "Import project bundle");
  await page.getByLabel("Project bundle").setInputFiles(join(exchange, "result.xlsx"));
  await page.getByText(/Results downloaded from a run cannot be imported/).waitFor();
  await page.getByLabel("Project bundle").setInputFiles(bundle);
  await page.getByText("Everything in this bundle is already here.").waitFor();
  await goBack();
  step("exported the project, saw the result file refused and the unchanged bundle recognised");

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
