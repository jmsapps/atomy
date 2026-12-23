import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { indexScenarios, renderIndex } from "../../scripts/mvp-evidence.mjs";

const scenario = (id: string, file: string, title: string) => ({ id, title: id, checks: [{ file, title }] });
const manifest = {
  scenarios: [
    scenario("MVP-02", "record.spec.ts", "records"),
    scenario("MVP-15", "batch.spec.ts", "batch"),
    scenario("MVP-20", "exchange.spec.ts", "exchange"),
    scenario("MVP-99", "absent.spec.ts", "absent"),
  ],
  usability: [{ id: "U-1", milestone: "M1", task: "Add a check." }],
};
const results = [
  { file: "tests/e2e/record.spec.ts", title: "records a case", status: "passed" },
  { file: "tests/e2e/batch.spec.ts", title: "batch of rows", status: "failed" },
  { file: "tests/e2e/exchange.spec.ts", title: "exchange a case", status: "skipped" },
];

describe("the MVP evidence index (ST-21.1)", () => {
  it("reports passed, failed, skipped and absent scenarios as they are", () => {
    const index = indexScenarios(manifest, results);

    expect(index.scenarios.map((entry) => entry.status)).toEqual(["passed", "failed", "skipped", "missing"]);
    expect(index.complete).toBe(false);
    expect(renderIndex(index, {})).toContain("**Incomplete.**");
  });

  it("never infers a reviewer's decision or a usability observation", () => {
    const passing = indexScenarios({ ...manifest, scenarios: [manifest.scenarios[0]!] }, results);

    expect(passing.userReview).toEqual({ status: "Awaiting user approval", reviewer: null, date: null, feedback: null });
    expect(passing.usability[0]!.observation).toBeNull();
    expect(indexScenarios(manifest, results).userReview.status).toBe("Pending");
  });

  it("links every MVP scenario to checks that exist", () => {
    const committed = JSON.parse(readFileSync("scripts/mvp-scenarios.json", "utf8")) as typeof manifest;

    expect(committed.scenarios.map((entry) => entry.id))
      .toEqual(Array.from({ length: 32 }, (_, at) => `MVP-${String(at + 1).padStart(2, "0")}`));
    expect(committed.usability).toHaveLength(8);
    for (const check of committed.scenarios.flatMap<{ file: string; title: string; source?: string }>((entry) => entry.checks)) {
      const file = check.file.startsWith("tests/") || check.file.startsWith("packages/") ? check.file : `tests/e2e/${check.file}`;
      const source = readFileSync(file, "utf8");
      expect(source.includes(check.source ?? check.title), `${file}: ${check.title}`).toBe(true);
    }
  });
});
