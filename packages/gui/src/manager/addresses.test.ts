import { describe, expect, it } from "vitest";
import { addressAt, pathOf, type Address, type Page } from "./addresses.js";

const COLLECTIONS: readonly Page[] = ["cases", "blocks", "suites", "details", "values", "data", "runs", "import", "export", "settings"];
const ITEMS: readonly Page[] = ["editor", "block", "history", "revisions", "run", "batch"];

describe("page addresses", () => {
  it("names the project, the collection and the case being edited", () => {
    expect(pathOf({ page: "editor", projectId: "p1", id: "c1" })).toBe("/p1/cases/edit/c1");
    expect(pathOf({ page: "suites", projectId: "p1", id: null })).toBe("/p1/suites");
  });

  it("reads back every address it writes", () => {
    const addresses: readonly Address[] = [
      { page: "projects", projectId: null, id: null },
      { page: "settings", projectId: null, id: null },
      ...COLLECTIONS.map((page) => ({ page, projectId: "p1", id: null })),
      ...ITEMS.map((page) => ({ page, projectId: "p1", id: "x1" })),
    ];
    for (const address of addresses) expect(addressAt(pathOf(address)!)).toEqual(address);
  });

  it("has no address for a result that has not been saved yet", () => {
    expect(pathOf({ page: "run", projectId: "p1", id: null })).toBeNull();
    expect(pathOf({ page: "batch", projectId: "p1", id: null })).toBeNull();
  });

  it("falls back to the project's cases for an address it does not know", () => {
    expect(addressAt("/p1")).toEqual({ page: "cases", projectId: "p1", id: null });
    expect(addressAt("/p1/cases/edit")).toEqual({ page: "cases", projectId: "p1", id: null });
    expect(addressAt("/p1/unknown/x")).toEqual({ page: "cases", projectId: "p1", id: null });
  });
});
