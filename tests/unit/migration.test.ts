import { randomUUID } from "node:crypto";
import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import { readBundleFile, validateIncoming } from "@atomy/backend";
import {
  APP_VERSION,
  ApprovalRefused,
  approveBaseline,
  checkVersions,
  DecisionRefused,
  PACKAGE_FORMAT,
  requireUserDecision,
  SCHEMA_VERSION,
  standingOf,
  type RenderingFingerprint,
  type NewStep,
} from "@atomy/core";

describe("version lines move independently", () => {
  it("judges schema and package format separately", () => {
    const report = checkVersions({ schemaVersion: SCHEMA_VERSION, packageFormat: PACKAGE_FORMAT - 1, producerVersion: APP_VERSION });
    expect(report.schema.verdict).toBe("current");
    expect(report.package.verdict).toBe("unsupported");
    expect(report.verdict).toBe("unsupported");
    expect(report.problems).toEqual([expect.stringContaining("no migration")]);
  });

  it("refuses a version written by a newer build, on either line", () => {
    const newerFormat = checkVersions({ schemaVersion: SCHEMA_VERSION, packageFormat: PACKAGE_FORMAT + 1 });
    expect(newerFormat.package.verdict).toBe("unsupported");
    expect(newerFormat.schema.verdict).toBe("current");
    expect(newerFormat.package.reason).toContain("newer build");

    const newerSchema = checkVersions({ schemaVersion: SCHEMA_VERSION + 1, packageFormat: PACKAGE_FORMAT });
    expect(newerSchema.schema.verdict).toBe("unsupported");
    expect(newerSchema.package.verdict).toBe("current");
  });

  it("records the producing application without letting it decide readability", () => {
    const report = checkVersions({
      schemaVersion: SCHEMA_VERSION,
      packageFormat: PACKAGE_FORMAT,
      producerVersion: "99.0.0",
    });
    expect(report.producer).toEqual({ found: "99.0.0", current: APP_VERSION, matches: false });
    expect(report.verdict).toBe("current");
    expect(report.problems).toEqual([]);
  });
});

describe("a package this version cannot read", () => {
  const packaged = (formatVersion: unknown): Promise<Buffer> => {
    const archive = new JSZip();
    archive.file("manifest.json", JSON.stringify({ formatVersion, producerVersion: "9.9.9", roots: [], files: [], environments: [] }));
    return archive.generateAsync({ type: "nodebuffer" });
  };

  it.each([
    ["an earlier format", 3, /made by an earlier Atomy/],
    ["a newer format", PACKAGE_FORMAT + 1, /made by a newer Atomy/],
    ["no format", undefined, /not an Atomy project bundle/],
  ])("refuses %s and leaves the file and the project alone", async (_label, format, reason) => {
    const bytes = await packaged(format);
    const original = Buffer.from(bytes);
    await expect(readBundleFile(bytes)).rejects.toThrow(reason);
    expect(bytes.equals(original)).toBe(true);
  });

  it("refuses a file that is not a package at all", async () => {
    await expect(readBundleFile(Buffer.from("not a zip"))).rejects.toThrow();
  });
});

describe("origin never changes the checks", () => {
  const authored = [
    `schemaVersion: ${SCHEMA_VERSION}`,
    "kind: block",
    `uuid: ${randomUUID()}`,
    "id: BLK-LOGIN",
    "name: Sign in",
    `revisionId: ${randomUUID()}`,
    "inputs: []",
    "steps:",
    "  - id: open",
    "    kind: action",
    "    enabled: true",
    "    action: goto",
    "    value: /login",
    "",
  ].join("\n");

  it("validates a person's, the recorder's and an agent's work identically", () => {
    const results = (["user", "recorder", "agent"] as const).map((origin) =>
      validateIncoming("block", authored, { origin, name: origin }),
    );
    expect(results.every((result) => result.ok)).toBe(true);

    const rejected = (["user", "recorder", "agent"] as const).map((origin) =>
      validateIncoming("block", `${authored}unknownField: 1\n`, { origin, name: origin }),
    );
    expect(rejected.every((result) => !result.ok)).toBe(true);
    const reasons = rejected.map((result) => (result.ok ? "" : result.errors.map((e) => e.reason).join()));
    expect(new Set(reasons).size).toBe(1);
  });

  it("lets an agent propose but not publish", () => {
    expect(standingOf("agent")).toBe("propose");
    expect(standingOf("user")).toBe("publish");
    expect(standingOf("recorder")).toBe("publish");

    const proposed = validateIncoming("block", authored, { origin: "agent", name: "assistant" });
    expect(proposed.ok && proposed.standing).toBe("propose");
  });

  it("keeps import conflict resolution a person's decision", () => {
    expect(() => requireUserDecision("resolve an import conflict", { origin: "agent", name: "assistant" }))
      .toThrow(DecisionRefused);
    expect(() => requireUserDecision("resolve an import conflict", { origin: "user", name: "QA" })).not.toThrow();
  });
});

describe("baseline approval stays explicit", () => {
  const FINGERPRINT: RenderingFingerprint = {
    browser: "chromium",
    platform: "darwin",
    viewport: { width: 1280, height: 720 },
    scale: 1,
    locale: "en-GB",
    timeZone: "UTC",
    colourScheme: "light",
    fonts: "system",
  };

  const check: NewStep = {
    kind: "assert",
    target: { role: "region", name: "Overview" },
    operator: "visible",
    screenshot: { area: "viewport" },
  };

  const image = { assetId: "shot-1", sha256: "a".repeat(64) };

  it("refuses an approval from anything but a person", () => {
    for (const origin of ["agent", "recorder"] as const) {
      expect(() =>
        approveBaseline(
          check,
          image,
          { reviewer: origin, approvedAt: "2026-01-01T00:00:00.000Z", sourceRunId: "run-1", actor: { origin, name: origin }, revisionId: "rev-1" },
          FINGERPRINT,
        ),
      ).toThrow(DecisionRefused);
    }
  });

  it("refuses an approval against an unpublished draft", () => {
    expect(() =>
      approveBaseline(
        check,
        image,
        {
          reviewer: "QA",
          approvedAt: "2026-01-01T00:00:00.000Z",
          sourceRunId: "run-1",
          actor: { origin: "user", name: "QA" },
          revisionId: null,
        },
        FINGERPRINT,
      ),
    ).toThrow(ApprovalRefused);
  });

  it("records who approved what, against which revision", () => {
    const approved = approveBaseline(
      check,
      image,
      {
        reviewer: "QA",
        approvedAt: "2026-01-01T00:00:00.000Z",
        sourceRunId: "run-1",
        actor: { origin: "user", name: "QA" },
        revisionId: "rev-7",
      },
      FINGERPRINT,
    );
    expect(approved.baseline?.revisionId).toBe("rev-7");
    expect(approved.baseline?.reviewerOrigin).toBe("user");
    expect(approved.baseline?.approved).toBe(true);
  });
});
