import { describe, expect, it } from "vitest";
import {
  applyRow,
  selectedRows,
  validateDataset,
  validateDatasetUse,
  type DatasetDefinition,
} from "./datasets.js";
import { freezePlan } from "./run-plan.js";
import type { CaseDefinition } from "./definition.js";
import type { Step } from "./case-draft.js";

const CUSTOMERS: DatasetDefinition = {
  schemaVersion: 1,
  kind: "dataset",
  uuid: "dataset-customers",
  id: "DATA-CUSTOMERS",
  name: "Practice customers",
  revisionId: "data-rev-1",
  columns: [
    { name: "name", type: "text", required: true },
    { name: "status", type: "text", required: true },
    { name: "seats", type: "number" },
    { name: "premium", type: "boolean" },
    { name: "signIn", type: "credential" },
  ],
  rows: [
    {
      id: "ada",
      values: { name: "Ada Fairweather", status: "Active", seats: "4", premium: "true", signIn: "{credential: qa.username}" },
    },
    {
      id: "bruno",
      values: { name: "Bruno Castellan", status: "Trial", seats: "1", premium: "false", signIn: "{credential: qa.username}" },
    },
  ],
};

function caseWith(steps: readonly Step[], rows: readonly string[] = []): CaseDefinition {
  return {
    schemaVersion: 1,
    kind: "case",
    uuid: "case-1",
    id: "CUST-001",
    name: "Customer search",
    revisionId: "case-rev-1",
    ...(rows.length === 0
      ? {}
      : {
          dataset: {
            uuid: CUSTOMERS.uuid,
            revisionId: CUSTOMERS.revisionId,
            id: CUSTOMERS.id,
            name: CUSTOMERS.name,
            rows,
          },
        }),
    sections: [{ id: "main", name: "Main", steps: [...steps] }],
  };
}

const SEARCH: Step = {
  id: "search",
  kind: "action",
  enabled: true,
  action: "fill",
  target: { label: "Search customers" },
  value: "{dataset: name}",
};

const CHECK: Step = {
  id: "listed",
  kind: "assert",
  enabled: true,
  operator: "contains",
  target: { role: "button", name: "View {dataset: name}" },
  expected: "{dataset: status}",
};

describe("a typed data table (BLK-04, ST-14.3)", () => {
  it("accepts a well-formed table", () => {
    expect(validateDataset(CUSTOMERS)).toEqual([]);
  });

  it("rejects two rows that share one key", () => {
    const errors = validateDataset({
      ...CUSTOMERS,
      rows: [CUSTOMERS.rows[0]!, { ...CUSTOMERS.rows[1]!, id: "ada" }],
    });
    expect(errors.map((error) => error.reason)).toContain("duplicate row id ada");
  });

  it("rejects two columns that share one name", () => {
    const errors = validateDataset({
      ...CUSTOMERS,
      columns: [...CUSTOMERS.columns, { name: "name", type: "text" }],
    });
    expect(errors.map((error) => error.reason)).toContain("duplicate column name");
  });

  it("rejects a row missing a required value", () => {
    const errors = validateDataset({
      ...CUSTOMERS,
      rows: [{ id: "ada", values: { name: "Ada Fairweather" } }],
    });
    expect(errors.map((error) => error.reason)).toContain("status is required");
  });

  it("rejects a value that is not the type its column declares", () => {
    const errors = validateDataset({
      ...CUSTOMERS,
      rows: [{ ...CUSTOMERS.rows[0]!, values: { ...CUSTOMERS.rows[0]!.values, seats: "a few", premium: "yes" } }],
    });
    const reasons = errors.map((error) => error.reason);
    expect(reasons).toContain("a few is not a number");
    expect(reasons).toContain("yes is not true or false");
  });

  it("rejects a literal secret in a credential column (DATA-03)", () => {
    const errors = validateDataset({
      ...CUSTOMERS,
      rows: [{ ...CUSTOMERS.rows[0]!, values: { ...CUSTOMERS.rows[0]!.values, signIn: "hunter2" } }],
    });
    expect(errors.map((error) => error.reason)).toContain(
      "signIn must hold a session credential alias, not a value",
    );
  });

  it("rejects a literal in any column marked sensitive", () => {
    const errors = validateDataset({
      ...CUSTOMERS,
      columns: [...CUSTOMERS.columns, { name: "token", type: "text", sensitive: true }],
      rows: CUSTOMERS.rows.map((row) => ({ ...row, values: { ...row.values, token: "abc123" } })),
    });
    expect(errors.map((error) => error.field)).toContain("token");
  });

  it("rejects a value in a column the table does not have", () => {
    const errors = validateDataset({
      ...CUSTOMERS,
      rows: [{ id: "ada", values: { ...CUSTOMERS.rows[0]!.values, colour: "red" } }],
    });
    expect(errors.map((error) => error.reason)).toContain("unknown column colour");
  });

  it("rejects a table with no rows at all", () => {
    expect(validateDataset({ ...CUSTOMERS, rows: [] }).map((error) => error.field)).toContain("rows");
  });
});

describe("a case that uses a table (DATA-03)", () => {
  it("accepts references to columns the table has", () => {
    expect(validateDatasetUse(caseWith([SEARCH, CHECK], ["ada"]), CUSTOMERS)).toEqual([]);
  });

  it("rejects a reference to a column the table does not have", () => {
    const wrong: Step = { ...SEARCH, value: "{dataset: nickname}" };
    expect(validateDatasetUse(caseWith([wrong], ["ada"]), CUSTOMERS).map((error) => error.reason)).toContain(
      "unknown dataset column nickname",
    );
  });

  it("rejects dataset values in a case with no table", () => {
    expect(validateDatasetUse(caseWith([SEARCH]), null).map((error) => error.reason)).toContain(
      "this case uses dataset values but has no table",
    );
  });

  it("rejects a selected row the table does not have", () => {
    expect(
      validateDatasetUse(caseWith([SEARCH], ["ada", "gone"]), CUSTOMERS).map((error) => error.reason),
    ).toContain("unknown row gone");
  });
});

describe("freezing one plan per row (RUN-01)", () => {
  it("folds the row's values into every step", () => {
    const plan = freezePlan(caseWith([SEARCH, CHECK], ["ada"]), {
      baseUrl: "http://127.0.0.1:5174",
      row: CUSTOMERS.rows[0]!,
    });
    expect(plan.datasetRowId).toBe("ada");
    expect(plan.steps[0]?.step.value).toBe("Ada Fairweather");
    expect(plan.steps[1]?.step.target?.name).toBe("View Ada Fairweather");
    expect(plan.steps[1]?.step.expected).toBe("Active");
  });

  it("gives each row its own occurrence keys", () => {
    const ada = freezePlan(caseWith([SEARCH], ["ada", "bruno"]), {
      baseUrl: "http://127.0.0.1:5174",
      row: CUSTOMERS.rows[0]!,
    });
    const bruno = freezePlan(caseWith([SEARCH], ["ada", "bruno"]), {
      baseUrl: "http://127.0.0.1:5174",
      row: CUSTOMERS.rows[1]!,
    });
    expect(ada.steps[0]?.occurrence).toBe("case-1/main/search#ada");
    expect(bruno.steps[0]?.occurrence).toBe("case-1/main/search#bruno");
    expect(ada.steps[0]?.occurrence).not.toBe(bruno.steps[0]?.occurrence);
  });

  it("leaves a case with no row exactly as it was", () => {
    const plan = freezePlan(caseWith([SEARCH]), { baseUrl: "http://127.0.0.1:5174" });
    expect(plan.datasetRowId).toBeNull();
    expect(plan.steps[0]?.occurrence).toBe("case-1/main/search");
    expect(plan.steps[0]?.step.value).toBe("{dataset: name}");
  });

  it("a later edit to the table cannot reach a frozen plan", () => {
    const plan = freezePlan(caseWith([SEARCH], ["ada"]), {
      baseUrl: "http://127.0.0.1:5174",
      row: CUSTOMERS.rows[0]!,
    });
    // The table moves on; the plan was taken by value and does not follow.
    const edited: DatasetDefinition = {
      ...CUSTOMERS,
      revisionId: "data-rev-2",
      rows: [{ id: "ada", values: { ...CUSTOMERS.rows[0]!.values, name: "Renamed" } }, CUSTOMERS.rows[1]!],
    };
    expect(selectedRows(caseWith([], ["ada"]).dataset, edited)[0]?.values["name"]).toBe("Renamed");
    expect(plan.steps[0]?.step.value).toBe("Ada Fairweather");
  });
});

describe("choosing rows", () => {
  it("keeps the table's own order, whatever order they were selected in", () => {
    const rows = selectedRows(caseWith([], ["bruno", "ada"]).dataset, CUSTOMERS);
    expect(rows.map((row) => row.id)).toEqual(["ada", "bruno"]);
  });

  it("skips a row that is no longer in the table", () => {
    expect(selectedRows(caseWith([], ["ada", "gone"]).dataset, CUSTOMERS).map((row) => row.id)).toEqual([
      "ada",
    ]);
  });

  it("is empty when a case binds no table", () => {
    expect(selectedRows(undefined, CUSTOMERS)).toEqual([]);
    expect(selectedRows(caseWith([], ["ada"]).dataset, null)).toEqual([]);
  });
});

describe("applying one row to one step", () => {
  it("leaves a reference to a column the row does not fill", () => {
    const step = applyRow({ ...SEARCH, value: "{dataset: nickname}" }, CUSTOMERS.rows[0]!);
    expect(step.value).toBe("{dataset: nickname}");
  });

  it("fills every field a step can carry", () => {
    const step = applyRow(
      { ...CHECK, description: "Find {dataset: name}, who is {dataset: status}." },
      CUSTOMERS.rows[1]!,
    );
    expect(step.description).toBe("Find Bruno Castellan, who is Trial.");
    expect(step.target?.name).toBe("View Bruno Castellan");
    expect(step.expected).toBe("Trial");
  });
});
