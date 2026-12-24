import { describe, expect, it } from "vitest";
import { renderInstructions, renderResults, type CaseContext, type StoredRun } from "@atomy/backend";
import type { CaseDefinition } from "@atomy/core";

const CONTEXT: CaseContext = {
  tcid: "LOGIN-001",
  revisionNumber: 4,
  revisionId: "b8605fad-e6f3-4f82-a379-03c3a0dc880d",
  profile: "desktop",
  environmentLabel: "Practice",
  datasetLabel: null,
};

function definition(over: Partial<CaseDefinition> = {}): CaseDefinition {
  return {
    schemaVersion: 1,
    kind: "case",
    uuid: "9a7b3c21-3a65-4e51-8c82-16307b60b721",
    id: "LOGIN-001",
    name: "Successful login",
    revisionId: CONTEXT.revisionId,
    reqId: "DRS-2001",
    description: "The documented practice account signs in.",
    preconditions: ["An active test account is available."],
    sections: [
      {
        id: "credentials",
        name: "Enter credentials",
        steps: [
          { id: "open", kind: "action", enabled: true, action: "goto", value: "/login" },
          {
            id: "password",
            kind: "action",
            enabled: true,
            action: "fill",
            target: { label: "Password" },
            value: "{credential: qa.password}",
          },
        ],
      },
      {
        id: "verify",
        name: "Sign in and verify",
        steps: [
          {
            id: "heading",
            kind: "assert",
            enabled: true,
            target: { role: "heading", name: "Dashboard" },
            property: "visibility",
            operator: "visible",
          },
          {
            id: "shot",
            kind: "screenshot",
            enabled: true,
            caption: "the dashboard",
            after: "heading",
            checkpoint: {
              id: "shot-1",
              caption: "the dashboard",
              purpose: "evidence",
              framing: "automatic",
              scope: "viewport",
              profile: "desktop",
              viewport: { width: 1280, height: 720 },
              landmarks: [],
              required: [
                { role: "heading", name: "Dashboard" },
                { role: "button", name: "Account menu" },
              ],
              masks: [],
              onFailure: "fail",
              mustAlreadyBeInFrame: false,
              timeoutMs: 10_000,
              recordedScroll: { x: 0, y: 0 },
            },
          },
        ],
      },
    ],
    ...over,
  };
}

function run(over: Partial<StoredRun> = {}): StoredRun {
  return {
    runId: "run-1",
    caseUuid: definition().uuid,
    revisionId: CONTEXT.revisionId,
    tcid: "LOGIN-001",
    caseName: "Successful login",
    environmentLabel: "Practice",
    baseUrl: "http://127.0.0.1:5174",
    startedAt: "2026-12-17T10:00:00.000Z",
    durationMs: 1234,
    outcome: "failed",
    reason: "expected Dashboards, observed Dashboard",
    stale: false,
    steps: [
      {
        occurrence: "case/credentials/open",
        stepId: "open",
        instruction: "Open /login.",
        status: "passed",
        durationMs: 120,
      },
      {
        occurrence: "case/verify/heading",
        stepId: "heading",
        instruction: 'Check that the heading “Dashboard” is visible.',
        status: "failed",
        expected: "Dashboards",
        observed: "Dashboard",
        reason: "expected Dashboards, observed Dashboard",
        errorCategory: "assertion",
        durationMs: 800,
      },
      {
        occurrence: "case/verify/shot",
        stepId: "shot",
        instruction: "Capture the dashboard.",
        status: "unexecuted",
        reason: "An earlier step failed, so this one did not run.",
        durationMs: 0,
      },
    ],
    ...over,
  };
}

describe("Instructions.md (DOC-02, ST-11.2)", () => {
  it("carries the metadata, revision and preconditions", () => {
    const document = renderInstructions(definition(), CONTEXT);
    expect(document).toContain("# LOGIN-001 — Successful login");
    expect(document).toContain("- Req ID: DRS-2001");
    expect(document).toContain(`- Revision: v4 (${CONTEXT.revisionId})`);
    expect(document).toContain("- Profile: desktop");
    expect(document).toContain("An active test account is available.");
  });

  it("numbers every step in runner order with its expectation and evidence", () => {
    const document = renderInstructions(definition(), CONTEXT);
    expect(document).toContain("| 1 | Enter credentials | Open /login. |");
    expect(document).toContain("| 4 | Sign in and verify | Capture the dashboard.");
    // The checkpoint's evidence is shown against the check it follows.
    expect(document).toMatch(/\| 3 \|.*The element is visible\..*the dashboard \|/);
  });

  it("shows a friendly alias for a credential, never a value", () => {
    const document = renderInstructions(definition(), CONTEXT);
    expect(document).toContain("Enter the session password in “Password”.");
    expect(document).not.toContain("{credential:");
  });

  it("describes the framing requirement in words", () => {
    const document = renderInstructions(definition(), CONTEXT);
    expect(document).toContain("## Screenshot checkpoints");
    expect(document).toContain(
      "**shot** — Capture the dashboard in one frame, with Dashboard and Account menu fully visible together.",
    );
  });

  it("marks a disabled step rather than dropping it", () => {
    const source = definition();
    const disabled: CaseDefinition = {
      ...source,
      sections: [
        {
          ...source.sections[0]!,
          steps: [{ ...source.sections[0]!.steps[0]!, enabled: false }, source.sections[0]!.steps[1]!],
        },
        source.sections[1]!,
      ],
    };
    const document = renderInstructions(disabled, CONTEXT);
    expect(document).toContain("Open /login. (disabled)");
  });

  it("omits an absent Req ID rather than inventing one", () => {
    const { reqId: _ignored, ...withoutReq } = definition();
    const document = renderInstructions(withoutReq as CaseDefinition, CONTEXT);
    expect(document).not.toContain("Req ID");
  });

  it("escapes a pipe and a line break so the table survives", () => {
    const source = definition();
    const awkward: CaseDefinition = {
      ...source,
      sections: [
        {
          ...source.sections[0]!,
          steps: [
            {
              id: "manual",
              kind: "manual",
              enabled: true,
              description: "Open A | B\nthen continue",
            },
          ],
        },
      ],
    };
    const document = renderInstructions(awkward, CONTEXT);
    expect(document).toContain("Open A \\| B<br>then continue");
    // Still one row.
    expect(document.split("\n").filter((line) => line.startsWith("| 1 |"))).toHaveLength(1);
  });
});

describe("Results.md (REPORT-01, ST-11.2)", () => {
  it("records the run identity and outcome", () => {
    const document = renderResults(definition(), run(), CONTEXT);
    expect(document).toContain("- Run ID: run-1");
    expect(document).toContain("- Case UUID: 9a7b3c21-3a65-4e51-8c82-16307b60b721");
    expect(document).toContain(`- Revision: v4 (${CONTEXT.revisionId})`);
    expect(document).toContain("- Environment: Practice");
    expect(document).toContain("- Outcome: Failed");
    expect(document).toContain("- Duration: 1234 ms");
  });

  it("gives every step its occurrence, observation and error category", () => {
    const document = renderResults(definition(), run(), CONTEXT);
    expect(document).toContain("case/verify/heading");
    expect(document).toContain("failed (assertion)");
    expect(document).toContain("| Dashboards | Dashboard |");
    expect(document).toContain("An earlier step failed, so this one did not run.");
  });

  it("links evidence relatively and explains a missing image", () => {
    const document = renderResults(definition(), run(), CONTEXT, [
      { occurrence: "case/verify/shot", stepId: "shot", path: null, reason: "the step did not run" },
    ]);
    expect(document).toContain("no image: the step did not run");
    expect(document).toContain("## Missing evidence");
    expect(document).toContain("**shot** — the step did not run");
  });

  it("uses a relative link for an image that exists", () => {
    const document = renderResults(definition(), run({ outcome: "passed", reason: null }), CONTEXT, [
      { occurrence: "case/verify/shot", stepId: "shot", path: "Screenshots/01-shot.png", reason: null },
    ]);
    expect(document).toContain("[image](Screenshots/01-shot.png)");
    // Every link is relative, so the folder still works after it is moved.
    const links = [...document.matchAll(/\]\(([^)]+)\)/g)].map((match) => match[1]!);
    expect(links).not.toEqual([]);
    expect(links.every((link) => !/^[a-z]+:\/\//.test(link) && !link.startsWith("/"))).toBe(true);
  });

  it("renders a case that was selected but never ran", () => {
    const document = renderResults(definition(), null, CONTEXT);
    expect(document).toContain("- Outcome: Not executed");
    expect(document).toContain("was not run");
    expect(document).toContain("Instructions.md");
  });

  it("notes when the case has moved on since the run", () => {
    const document = renderResults(definition(), run({ stale: true }), CONTEXT);
    expect(document).toContain("the case has changed since this run");
  });
});

describe("an observation keeps the reason behind it", () => {
  const warning =
    "Framing changed: 1 of 4 landmarks remain (missing View Bruno Castellan, View Cleo Nakamura)";

  it("carries both the framing ratio and the landmarks that went missing", () => {
    const document = renderResults(
      definition(),
      run({
        steps: [
          {
            occurrence: "case/verify/shot",
            stepId: "shot",
            instruction: "Capture the current view.",
            status: "passed",
            expected: "4 landmarks",
            observed: "1 of 4 in frame",
            reason: warning,
            durationMs: 836,
          },
        ],
      }),
      CONTEXT,
    );
    expect(document).toContain(`1 of 4 in frame — ${warning}`);
  });

  it("still shows a lone reason when there is no reading", () => {
    const document = renderResults(
      definition(),
      run({
        steps: [
          {
            occurrence: "case/verify/shot",
            stepId: "shot",
            instruction: "Capture the current view.",
            status: "failed",
            reason: "the target was not found",
            durationMs: 12,
          },
        ],
      }),
      CONTEXT,
    );
    expect(document).toContain("| the target was not found |");
  });
});

describe("nested boundaries, rows and pins in Results.md (REPORT-01, ST-17.1)", () => {
  const nested = run({
    datasetRowId: "ada",
    profile: "Practice",
    blockPins: ["login-1", "login-1/credentials"],
    steps: [
      {
        occurrence: "case/main/open#ada",
        stepId: "open",
        instruction: "Open /login.",
        status: "passed",
        durationMs: 10,
      },
      {
        occurrence: "case/main/login-1/credentials/user#ada",
        stepId: "login-1/credentials/user",
        instruction: "Enter the session username in “Email”.",
        status: "passed",
        durationMs: 12,
      },
      {
        occurrence: "case/main/login-1/submit#ada",
        stepId: "login-1/submit",
        instruction: "Select the button “Sign in”.",
        status: "passed",
        durationMs: 14,
      },
    ],
  });

  it("names the block boundary each step came from", () => {
    const document = renderResults(definition(), nested, CONTEXT);
    expect(document).toContain("| login-1 → credentials | case/main/login-1/credentials/user#ada |");
    expect(document).toContain("| login-1 | case/main/login-1/submit#ada |");
    // A step the case wrote itself has no block boundary.
    expect(document).toContain("| — | case/main/open#ada |");
  });

  it("records the row, the profile and the block occurrences", () => {
    const document = renderResults(definition(), nested, CONTEXT);
    expect(document).toContain("- Dataset row: ada");
    expect(document).toContain("- Profile fingerprint: Practice");
    expect(document).toContain("- Block occurrence: login-1/credentials");
  });

  it("says nothing extra for a run that has none of them", () => {
    const document = renderResults(definition(), run(), CONTEXT);
    expect(document).not.toContain("- Dataset row:");
    expect(document).not.toContain("- Block occurrence:");
  });

  it("keeps the expanded order the run executed", () => {
    const document = renderResults(definition(), nested, CONTEXT);
    const rows = document
      .split("\n")
      .filter((line) => line.startsWith("| ") && line.includes("case/main/"));
    expect(rows.map((line) => line.split("|")[2]?.trim())).toEqual([
      "case/main/open#ada",
      "case/main/login-1/credentials/user#ada",
      "case/main/login-1/submit#ada",
    ]);
  });
});
