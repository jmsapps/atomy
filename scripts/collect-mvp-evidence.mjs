#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { platform, release } from "node:os";
import { join, relative, resolve } from "node:path";
import { indexScenarios, playwrightResults, renderIndex, vitestResults } from "./mvp-evidence.mjs";

const argv = process.argv.slice(2);
const option = (name, fallback) => {
  const at = argv.indexOf(`--${name}`);
  return at >= 0 && argv[at + 1] !== undefined ? argv[at + 1] : fallback;
};
const out = resolve(option("out", join("artifacts", "mvp-evidence")));
const jsonPath = join(out, "mvp-evidence.json");
const markdownPath = join(out, "mvp-evidence.md");
const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));

if (existsSync(jsonPath) && readJson(jsonPath).userReview?.reviewer) {
  console.error(`${out} already holds a reviewer's decision. Collect a new candidate into another folder with --out.`);
  process.exit(2);
}
mkdirSync(out, { recursive: true });

function results(flag, reportFile, command) {
  const given = option(flag, "");
  if (given !== "") return readJson(given);
  spawnSync("npx", command, { stdio: "inherit", env: { ...process.env, PLAYWRIGHT_JSON_OUTPUT_NAME: reportFile } });
  if (!existsSync(reportFile)) {
    console.error(`No results were written to ${reportFile}.`);
    process.exit(2);
  }
  return readJson(reportFile);
}

const e2eFile = join("artifacts", "playwright", "results.json");
const unitFile = join(out, "unit-results.json");
const found = [
  ...playwrightResults(results("results", e2eFile, ["playwright", "test"])),
  ...vitestResults(results("unit-results", unitFile, ["vitest", "run", "--reporter=json", `--outputFile=${unitFile}`])),
].map((result) => ({
  ...result,
  attachments: (result.attachments ?? []).map((file) => relative(process.cwd(), file)).filter((file) => !file.startsWith("..")),
}));

const git = (...args) => spawnSync("git", args, { encoding: "utf8" }).stdout?.trim() || "unknown";
const digest = (file) => (existsSync(file) ? createHash("sha256").update(readFileSync(file)).digest("hex").slice(0, 16) : "unknown");
const identity = {
  "Candidate revision": `${git("rev-parse", "--short", "HEAD")}${git("status", "--porcelain") === "unknown" ? "" : " with uncommitted changes"}`,
  "Fixture revision": digest("fixtures/vite-react-app/src/store.ts"),
  "Browser profile": "Playwright Desktop Chrome, 1280×720",
  Environment: `Node ${process.version}, ${platform()} ${release()}`,
  Collected: new Date().toISOString(),
};
const observations = option("usability", "") === "" ? {} : readJson(option("usability", ""));
const index = indexScenarios(readJson(new URL("./mvp-scenarios.json", import.meta.url)), found, observations);

writeFileSync(jsonPath, `${JSON.stringify({ identity, ...index }, null, 2)}\n`);
writeFileSync(markdownPath, renderIndex(index, identity));
console.log(`Wrote ${markdownPath}`);
console.log(`${index.totals.passed}/${index.totals.scenarios} passed · ${index.totals.failed} failed · ${index.totals.skipped} skipped · ${index.totals.missing} missing · ${index.totals.unobserved} usability checks not observed`);
process.exit(index.complete ? 0 : 1);
