import { describe, expect, it } from "vitest";
import { parseCommand } from "./protocol.js";
import { parseRecorderControl } from "./recorder-view.js";
import { parseRecorderEvent } from "./recorder.js";

describe("command parsing", () => {
  it("accepts the three supported commands", () => {
    expect(parseCommand({ id: "1", body: { type: "ping" } })).toEqual({
      id: "1",
      body: { type: "ping" },
    });
    expect(parseCommand({ id: "2", body: { type: "close-target" } })).toEqual({
      id: "2",
      body: { type: "close-target" },
    });
    expect(parseCommand({ id: "3", body: { type: "open-browser" } })).toEqual({
      id: "3",
      body: { type: "open-browser" },
    });
  });

  it("keeps only the declared fields of an environment", () => {
    const fields = { name: "SIT", baseUrl: "https://sit.example.test", sites: ["https://login.example.test"] };
    expect(parseCommand({ id: "4", body: { type: "create-environment", ...fields, evaluate: "fetch('/secrets')" } })?.body)
      .toEqual({ type: "create-environment", ...fields });
    expect(parseCommand({ id: "4", body: { type: "update-environment", environmentId: "env-1", ...fields } })?.body)
      .toEqual({ type: "update-environment", environmentId: "env-1", ...fields });
    expect(parseCommand({ id: "4", body: { type: "create-environment", ...fields, sites: [7] } })).toBeNull();
    expect(parseCommand({ id: "4", body: { type: "update-environment", ...fields } })).toBeNull();
  });

  it.each(["select-environment", "delete-environment", "review-environment"])("requires an identity for %s", (type) => {
    expect(parseCommand({ id: "5", body: { type, environmentId: "env-1" } })?.body).toEqual({ type, environmentId: "env-1" });
    expect(parseCommand({ id: "5", body: { type } })).toBeNull();
  });

  it("requires an identity to delete a project", () => {
    expect(parseCommand({ id: "5", body: { type: "delete-project", projectId: "p-1" } })?.body).toEqual({ type: "delete-project", projectId: "p-1" });
    expect(parseCommand({ id: "5", body: { type: "delete-project" } })).toBeNull();
  });

  it("requires a block to rename or delete one", () => {
    const rename = { type: "rename-block", blockUuid: "b-1", name: "Log in" };
    expect(parseCommand({ id: "5", body: rename })?.body).toEqual(rename);
    expect(parseCommand({ id: "5", body: { type: "rename-block", blockUuid: "b-1" } })).toBeNull();
    expect(parseCommand({ id: "5", body: { type: "delete-block", blockUuid: "b-1" } })?.body).toEqual({ type: "delete-block", blockUuid: "b-1" });
    expect(parseCommand({ id: "5", body: { type: "delete-block" } })).toBeNull();
  });

  it("accepts a site only with the environments that use it", () => {
    const body = { type: "save-site", site: "https://login.example.test", replaces: null, environmentIds: ["env-1", "env-2"] };
    expect(parseCommand({ id: "5", body: { ...body, evaluate: "x" } })?.body).toEqual(body);
    expect(parseCommand({ id: "5", body: { ...body, environmentIds: [1] } })).toBeNull();
    expect(parseCommand({ id: "5", body: { ...body, replaces: undefined } })).toBeNull();
    expect(parseCommand({ id: "5", body: { type: "remove-site", site: body.site } })?.body).toEqual({ type: "remove-site", site: body.site });
    expect(parseCommand({ id: "5", body: { type: "remove-site" } })).toBeNull();
  });

  it("accepts a new group order made of group ids only", () => {
    expect(parseCommand({ id: "5", body: { type: "reorder-groups", groupIds: ["b", "a"] } })?.body).toEqual({
      type: "reorder-groups",
      groupIds: ["b", "a"],
    });
    expect(parseCommand({ id: "5", body: { type: "reorder-groups", groupIds: ["b", 1] } })).toBeNull();
    expect(parseCommand({ id: "5", body: { type: "reorder-groups" } })).toBeNull();
  });

  it.each([
    [null],
    ["open-browser"],
    [{ body: { type: "ping" } }],
    [{ id: "", body: { type: "ping" } }],
    [{ id: "5" }],
    [{ id: "5", body: null }],
    [{ id: "5", body: { type: "evaluate", script: "1" } }],
    [{ id: "5", body: { type: "open-target", url: "http://x.test" } }],
    [{ id: "5", body: { type: "archive-environment", environmentId: "env-1" } }],
  ])("rejects %j", (raw) => {
    expect(parseCommand(raw)).toBeNull();
  });
});

describe("the recorder controls' own channel (ST-23.1)", () => {
  const control = (value: unknown) => parseRecorderControl(JSON.stringify(value));

  it("accepts a plain control by name and drops anything smuggled with it", () => {
    expect(control({ type: "save-step" })).toEqual({ type: "save-step" });
    expect(control({ type: "record", credential: "qa.password" })).toEqual({ type: "record" });
  });

  it("carries a field edit with the token and order it was made under", () => {
    const edit = { type: "change", token: "t", seq: 3, field: "expected", value: "Dashboard" };
    expect(control(edit)).toEqual(edit);
    expect(control({ ...edit, seq: undefined })).toBeNull();
    expect(control({ ...edit, value: { nested: true } })).toBeNull();
  });

  it.each([
    [{ type: "set-credentials" }],
    [{ type: "save-case" }],
    [{ type: "open-target", url: "https://elsewhere.test" }],
    [{ type: "evaluate", expression: "1" }],
    [{ type: "dock", edge: "middle" }],
    [{ type: "drag", dx: "far", dy: 0 }],
    [{ type: "act", action: "confirm" }],
    [{ type: 7 }],
    [null],
    ["record"],
    [42],
  ])("refuses %j", (value) => {
    expect(control(value)).toBeNull();
  });

  it("carries one saved value, and only with a known role", () => {
    const save = { type: "save-value", token: "t", role: "password", name: "Password", value: "synthetic" };
    expect(control({ ...save, site: "https://elsewhere.test" })).toEqual(save);
    expect(control({ ...save, role: "owner" })).toBeNull();
    expect(control({ ...save, value: undefined })).toBeNull();
    expect(control({ ...save, token: undefined })).toBeNull();
  });

  it("carries answers about missing values, and only in their two shapes", () => {
    const answers = {
      type: "connect-values",
      token: "t",
      answers: [
        { key: "0", source: { kind: "existing", valueId: "one" } },
        { key: "1", source: { kind: "new", localName: "Mine", value: "synthetic" } },
      ],
    };
    expect(control({ ...answers, site: "https://elsewhere.test" })).toEqual(answers);
    expect(control({ ...answers, token: undefined })).toBeNull();
    expect(control({ ...answers, answers: "all" })).toBeNull();
    expect(control({ ...answers, answers: [{ key: "0" }] })).toBeNull();
    expect(control({ ...answers, answers: [{ source: answers.answers[0]!.source }] })).toBeNull();
  });

  it("refuses anything that is not JSON", () => {
    expect(parseRecorderControl("record")).toBeNull();
  });
});

describe("saved values over the authenticated channel (CRED-01, ST-6.2)", () => {
  const needed = { referenceId: "cred_1", site: "https://portal.example.test" };
  const created = { kind: "new", localName: "Admin password", value: "practice-password" };
  const connect = (...values: readonly unknown[]) => parseCommand({ id: "1", body: { type: "connect-values", values } });

  it("accepts new and existing values for the references that need them", () => {
    const values = [
      { ...needed, source: created },
      { ...needed, referenceId: "cred_2", source: { kind: "existing", valueId: "value-1" } },
    ];
    expect(connect(...values)?.body).toEqual({ type: "connect-values", values });
  });

  it("drops a role or field the page claims, so only the saved case decides them", () => {
    expect(connect({ ...needed, role: "username", field: "Email", source: created })?.body).toEqual({
      type: "connect-values",
      values: [{ ...needed, source: created }],
    });
  });

  it("refuses the whole connection when any part of it is malformed", () => {
    expect(connect()).toBeNull();
    expect(connect({ ...needed, site: 42, source: created })).toBeNull();
    expect(connect({ ...needed, source: { ...created, value: undefined } })).toBeNull();
    expect(connect({ ...needed, source: { kind: "by-name", localName: "Email" } })).toBeNull();
    expect(connect({ ...needed, source: created }, { ...needed, source: null })).toBeNull();
  });

  it("carries every request about a stored value by its identity alone", () => {
    for (const type of ["reveal-credential", "revoke-credential", "authenticate-credential"]) {
      expect(parseCommand({ id: "1", body: { type, valueId: "value-1" } })?.body).toEqual({ type, valueId: "value-1" });
      expect(parseCommand({ id: "1", body: { type } })).toBeNull();
    }
    const rename = { type: "rename-credential", valueId: "value-1", localName: "New" };
    expect(parseCommand({ id: "1", body: rename })?.body).toEqual(rename);
    const update = { type: "update-credential", valueId: "value-1", value: "changed" };
    expect(parseCommand({ id: "1", body: update })?.body).toEqual(update);
    expect(parseCommand({ id: "1", body: { ...update, value: 1 } })).toBeNull();
  });
});

describe("a page asking for a saved value (CRED-01, CRED-02, ST-6.2)", () => {
  const request = (overrides: Record<string, unknown> = {}) => ({
    sessionId: "session-1",
    documentId: "doc-1",
    frameUrl: "http://127.0.0.1:5174/login",
    sequence: 4,
    type: "credential-request",
    requestMode: "create",
    selector: "#password",
    target: { tag: "input", inputType: "password", matchCount: 1, label: "Password" },
    ...overrides,
  });

  it("accepts a selection that proposes where, and nothing more", () => {
    const parsed = parseRecorderEvent(request());
    expect(parsed).toMatchObject({ type: "credential-request", requestMode: "create", selector: "#password" });
  });

  it("refuses a request that tries to carry a value or a binding", () => {
    expect(parseRecorderEvent(request({ credential: "cred_1" }))).toBeNull();
    expect(parseRecorderEvent(request({ confirmed: true }))).toBeNull();
    // A sensitive source never carries a value, whatever the page attaches.
    expect(parseRecorderEvent(request({ sensitive: true, value: "practice-password" }))?.value).toBeUndefined();
  });

  it("refuses a request that names no control or no mode", () => {
    expect(parseRecorderEvent(request({ selector: undefined }))).toBeNull();
    expect(parseRecorderEvent(request({ requestMode: undefined }))).toBeNull();
    expect(parseRecorderEvent(request({ requestMode: "authorise" }))).toBeNull();
  });
});
