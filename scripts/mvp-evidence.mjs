const STATUSES = ["passed", "failed", "skipped", "missing"];

function outcomeOf(check, results) {
  const matched = results.filter((result) => result.file.endsWith(check.file) && result.title.includes(check.title));
  if (matched.length === 0) return { ...check, status: "missing", attachments: [] };
  const statuses = matched.map((result) => result.status);
  const status = statuses.some((entry) => !["passed", "skipped"].includes(entry))
    ? "failed"
    : statuses.includes("skipped") ? "skipped" : "passed";
  return { ...check, status, attachments: matched.flatMap((result) => result.attachments ?? []) };
}

function worstOf(checks) {
  if (checks.length === 0) return "missing";
  return ["failed", "missing", "skipped"].find((status) => checks.some((check) => check.status === status)) ?? "passed";
}

export function indexScenarios(manifest, results, observations = {}) {
  const scenarios = manifest.scenarios.map((scenario) => {
    const checks = scenario.checks.map((check) => outcomeOf(check, results));
    return { id: scenario.id, title: scenario.title, status: worstOf(checks), checks };
  });
  const usability = manifest.usability.map((check) => ({ ...check, observation: observations[check.id] ?? null }));
  const totals = Object.fromEntries(STATUSES.map((status) => [status, scenarios.filter((entry) => entry.status === status).length]));
  const incomplete = scenarios.length - totals.passed;
  return {
    scenarios,
    usability,
    totals: { ...totals, scenarios: scenarios.length, unobserved: usability.filter((entry) => entry.observation === null).length },
    complete: incomplete === 0,
    userReview: { status: incomplete === 0 ? "Awaiting user approval" : "Pending", reviewer: null, date: null, feedback: null },
  };
}

const cell = (value) => String(value).replaceAll("|", "\\|").replaceAll("\n", " ");

export function renderIndex(index, identity) {
  return [
    "# MVP evidence index",
    "",
    ...Object.entries(identity).map(([name, value]) => `- ${name}: ${value}`),
    "",
    index.complete ? "Every linked check passed." : "**Incomplete.** Failed, skipped or missing checks keep acceptance open.",
    "A passed row means its linked checks passed. It does not record a reviewer's acceptance of the scenario.",
    "",
    "## Scenarios",
    "",
    "| ID | Scenario | Status | Checks |",
    "|---|---|---|---|",
    ...index.scenarios.map((entry) =>
      `| ${entry.id} | ${cell(entry.title)} | ${entry.status} | ${cell(entry.checks.map((check) => `${check.file} › ${check.title} (${check.status})`).join("; ") || "none")} |`),
    "",
    "## Usability observations",
    "",
    "| ID | From | Task | Observation |",
    "|---|---|---|---|",
    ...index.usability.map((entry) => `| ${entry.id} | ${entry.milestone} | ${cell(entry.task)} | ${cell(entry.observation ?? "Not observed")} |`),
    "",
    "## User review",
    "",
    index.userReview.status,
    "",
  ].join("\n");
}

export function playwrightResults(report) {
  const found = [];
  const walk = (suite, ancestors) => {
    const path = suite.title ? [...ancestors, suite.title] : ancestors;
    for (const spec of suite.specs ?? []) {
      for (const test of spec.tests ?? []) {
        const result = test.results?.at(-1);
        found.push({
          file: `tests/e2e/${suite.file ?? spec.file}`,
          title: [...path, spec.title].join(" › "),
          status: result?.status ?? "skipped",
          attachments: (result?.attachments ?? []).map((item) => item.path).filter(Boolean),
        });
      }
    }
    for (const child of suite.suites ?? []) walk(child, path);
  };
  for (const suite of report.suites ?? []) walk(suite, []);
  return found;
}

export function vitestResults(report) {
  return (report.testResults ?? []).flatMap((file) =>
    file.assertionResults.map((test) => ({
      file: file.name.replaceAll("\\", "/"),
      title: test.fullName ?? test.title,
      status: test.status === "pending" || test.status === "todo" ? "skipped" : test.status,
    })));
}
