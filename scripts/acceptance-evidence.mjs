#!/usr/bin/env node
/**
 * §9.3: collect acceptance evidence from real runs.
 *
 * Runs the framework (FW) and acceptance (AT) suites against the Vite React
 * practice app and records, for each case, the identifiers §9.3 asks for: the
 * project, the builder revision, the instrumentation digest, the fixture revision,
 * the browser profile, the case ID, the expected and actual outcomes and a link to
 * the evidence. §9.4 decisions are written as Pending and are never filled in here.
 *
 *   node scripts/acceptance-evidence.mjs [--out artifacts/acceptance] [--grep FW-]
 *
 * §9.4 is a person's decision and is never inferred. A reviewer who has looked at a
 * collected report records their own decision against it, without re-running anything:
 *
 *   node scripts/acceptance-evidence.mjs --approve "Jane Doe" --decision accepted \
 *     --feedback "Checked the dashboard evidence by hand."
 */
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";

const argv = process.argv.slice(2);
const option = (name, fallback) => {
  const index = argv.indexOf(`--${name}`);
  if (index >= 0 && argv[index + 1] !== undefined) return argv[index + 1];
  const inline = argv.find((arg) => arg.startsWith(`--${name}=`));
  return inline === undefined ? fallback : inline.slice(`--${name}=`.length);
};

const out = resolve(option("out", join("artifacts", "acceptance")));
const grep = option("grep", "");
mkdirSync(out, { recursive: true });

const reviewer = option("approve", "");
if (reviewer !== "") {
  // §9.4: record a decision a person has taken against a report that already exists.
  // Nothing is re-run and no outcome is inferred; this only writes down who decided
  // what, and when, so the record says who stands behind the build.
  const decision = option("decision", "accepted");
  if (!["accepted", "rejected"].includes(decision)) {
    console.error(`--decision must be accepted or rejected, not ${decision}.`);
    process.exit(2);
  }
  const jsonPath = join(out, "acceptance-evidence.json");
  const markdownPath = join(out, "acceptance-evidence.md");
  if (!existsSync(jsonPath) || !existsSync(markdownPath)) {
    console.error(`No collected report in ${out}. Run the collection first, then approve it.`);
    process.exit(2);
  }

  const collected = JSON.parse(readFileSync(jsonPath, "utf8"));
  if (collected.totals.failed > 0) {
    console.error(
      `That report records ${collected.totals.failed} spec(s) that did not pass. ` +
        "Approving a build whose own checks failed is not something this records.",
    );
    process.exit(2);
  }
  const feedback = option("feedback", "");
  const decidedAt = new Date().toISOString();
  collected.userReview = { status: decision, reviewer, date: decidedAt, feedback };
  writeFileSync(jsonPath, `${JSON.stringify(collected, null, 2)}\n`);

  const wording = decision === "accepted" ? "Accepted" : "Rejected";
  const markdown = readFileSync(markdownPath, "utf8").replace(
    /^\| Vite React \| This report \| ([^|]+) \| Pending \| Pending \| — \|$/m,
    `| Vite React | This report | $1 | Reviewed | ${wording} | ${reviewer}, ${decidedAt.slice(0, 10)}` +
      `${feedback === "" ? "" : ` — ${feedback}`} |`,
  );
  const note =
    "This harness never decides §9.4. The decision above was recorded by a person " +
    `against the report collected on ${collected.collectedAt}.`;
  writeFileSync(
    markdownPath,
    markdown.replace(
      "This harness never records a user decision. §9.4 stays Pending until a person reviews the build.",
      note,
    ),
  );

  console.log(`Recorded §9.4: ${wording} by ${reviewer} on ${decidedAt.slice(0, 10)}.`);
  process.exit(0);
}

function git(...args) {
  const result = spawnSync("git", args, { encoding: "utf8" });
  return result.status === 0 ? result.stdout.trim() : "unknown";
}

function digestOf(file) {
  if (!existsSync(file)) return "unknown";
  return createHash("sha256").update(readFileSync(file)).digest("hex").slice(0, 16);
}

/** The identifiers §9.3 requires for every recorded case. */
const identity = {
  project: "Vite React practice app",
  builderRevision: git("rev-parse", "--short", "HEAD"),
  builderDirty: git("status", "--porcelain").length > 0,
  // The only code Atomy runs inside the application under test (GUI-04).
  instrumentationDigest: digestOf("packages/backend/dist/instrumentation.js"),
  fixtureRevision: digestOf("fixtures/vite-react-app/src/store.ts"),
  browserProfile: "chromium (Playwright Desktop Chrome, 1280×720, scale 1)",
  collectedAt: new Date().toISOString(),
};

console.log(`Collecting §9.3 evidence for ${identity.project}`);
console.log(`  builder ${identity.builderRevision}${identity.builderDirty ? " (uncommitted)" : ""}`);
console.log(`  instrumentation ${identity.instrumentationDigest} · fixture ${identity.fixtureRevision}`);

const resultsFile = join("artifacts", "playwright", "results.json");
const args = ["playwright", "test", "--reporter=json"];
if (grep !== "") args.push("--grep", grep);

const run = spawnSync("npx", args, {
  encoding: "utf8",
  maxBuffer: 256 * 1024 * 1024,
  env: { ...process.env, PLAYWRIGHT_JSON_OUTPUT_NAME: resultsFile },
});

if (!existsSync(resultsFile)) {
  console.error("No Playwright results were produced; nothing to record.");
  process.exit(2);
}

const report = JSON.parse(readFileSync(resultsFile, "utf8"));

/**
 * Flattens Playwright's nested suites into one list of specs, carrying the full
 * title path. A case ID named on a describe block covers every test inside it, so
 * coverage is read from the whole path rather than the leaf title alone.
 */
function collect(suite, into, ancestors = []) {
  const path = suite.title === undefined || suite.title === "" ? ancestors : [...ancestors, suite.title];
  for (const spec of suite.specs ?? []) {
    const test = spec.tests?.[0];
    const result = test?.results?.[0];
    into.push({
      file: suite.file ?? spec.file ?? "",
      title: [...path, spec.title].join(" › "),
      status: result?.status ?? "unknown",
      expected: test?.expectedStatus ?? "passed",
      durationMs: result?.duration ?? 0,
      attachments: (result?.attachments ?? []).map((item) => item.path).filter(Boolean),
    });
  }
  for (const child of suite.suites ?? []) collect(child, into, path);
}

const specs = [];
for (const suite of report.suites ?? []) collect(suite, specs);

/** Pulls every FW-xx and AT-xx the titles claim, so coverage is read from the tests. */
const cases = new Map();
for (const spec of specs) {
  for (const id of spec.title.match(/\b(FW|AT)-\d{2}\b/g) ?? []) {
    const existing = cases.get(id) ?? { id, specs: [], outcomes: new Set() };
    existing.specs.push(spec);
    existing.outcomes.add(spec.status);
    cases.set(id, existing);
  }
}

const covered = [...cases.values()].sort((a, b) => a.id.localeCompare(b.id));
const expectedIds = [
  ...Array.from({ length: 9 }, (_, index) => `FW-0${index + 1}`),
  ...Array.from({ length: 23 }, (_, index) => `AT-${String(index + 1).padStart(2, "0")}`),
];
const missing = expectedIds.filter((id) => !cases.has(id));

const evidence = {
  ...identity,
  totals: {
    specs: specs.length,
    passed: specs.filter((spec) => spec.status === "passed").length,
    failed: specs.filter((spec) => spec.status !== "passed").length,
  },
  cases: covered.map((entry) => ({
    id: entry.id,
    expected: "passed",
    actual: entry.outcomes.has("failed") ? "failed" : "passed",
    specs: entry.specs.map((spec) => ({ title: spec.title, file: spec.file, status: spec.status })),
    evidence: entry.specs.flatMap((spec) => spec.attachments),
  })),
  notCovered: missing,
  // §9.4 is the user's to fill in. This harness never decides it.
  userReview: { status: "Pending", reviewer: null, date: null, feedback: null },
};

writeFileSync(join(out, "acceptance-evidence.json"), `${JSON.stringify(evidence, null, 2)}\n`);

const lines = [
  `# Acceptance evidence — ${identity.project}`,
  "",
  `- Collected: ${identity.collectedAt}`,
  `- Builder revision: \`${identity.builderRevision}\`${identity.builderDirty ? " (uncommitted changes present)" : ""}`,
  `- Instrumentation digest: \`${identity.instrumentationDigest}\``,
  `- Fixture revision: \`${identity.fixtureRevision}\``,
  `- Browser profile: ${identity.browserProfile}`,
  `- Specs: ${evidence.totals.specs} · passed ${evidence.totals.passed} · not passed ${evidence.totals.failed}`,
  "",
  "## Cases",
  "",
  "| Case | Expected | Actual | Specs |",
  "|---|---|---|---|",
  ...evidence.cases.map(
    (entry) => `| ${entry.id} | ${entry.expected} | ${entry.actual} | ${entry.specs.length} |`,
  ),
  "",
  missing.length === 0
    ? "Every FW and AT case named in the specification is exercised by at least one spec."
    : `Not exercised by any spec: ${missing.join(", ")}.`,
  "",
  "## §9.4 User review and approval",
  "",
  "| Project | Candidate and report | Automated cases | User review | Explicit user decision | Reviewer, date and feedback |",
  "|---|---|---|---|---|---|",
  `| Vite React | This report | ${evidence.totals.failed === 0 ? "Passed" : "Not passed"} | Pending | Pending | — |`,
  "",
  "This harness never records a user decision. §9.4 stays Pending until a person reviews the build.",
];

writeFileSync(join(out, "acceptance-evidence.md"), `${lines.join("\n")}\n`);

console.log(`\nWrote ${join(out, "acceptance-evidence.md")}`);
console.log(`Wrote ${join(out, "acceptance-evidence.json")}`);
console.log(`${evidence.cases.length} case(s) recorded; ${missing.length} not exercised.`);

// The harness reports; the suite's own result decides the exit code.
process.exit(run.status === 0 ? 0 : 1);
