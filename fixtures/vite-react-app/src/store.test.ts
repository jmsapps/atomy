import { beforeEach, describe, expect, it } from "vitest";
import {
  ACCOUNT_EMAIL,
  ACCOUNT_PASSWORD,
  DEFAULT_VARIATIONS,
  PAGE_SIZE,
  SEED_CUSTOMERS,
  credentialsAccepted,
  filterCustomers,
  findCustomer,
  getState,
  pageCount,
  resetForTests,
  resetPractice,
  setVariations,
  storeCustomer,
} from "./store.js";

beforeEach(() => {
  resetForTests();
});

describe("practice store", () => {
  it("restores the seed, variations and session on reset", () => {
    storeCustomer({ ...SEED_CUSTOMERS[0]!, name: "Changed" });
    setVariations({ delayMs: 4000 });

    resetPractice();

    expect(getState().customers).toEqual(SEED_CUSTOMERS);
    expect(getState().variations).toEqual(DEFAULT_VARIATIONS);
    expect(getState().signedIn).toBe(false);
  });

  it.each([
    [ACCOUNT_EMAIL, ACCOUNT_PASSWORD, true],
    [ACCOUNT_EMAIL.toUpperCase(), ACCOUNT_PASSWORD, true],
    [`  ${ACCOUNT_EMAIL}  `, ACCOUNT_PASSWORD, true],
    [ACCOUNT_EMAIL, "wrong", false],
    ["someone@example.test", ACCOUNT_PASSWORD, false],
    ["", "", false],
  ])("accepts %s/%s as %s", (email, password, accepted) => {
    expect(credentialsAccepted(email as string, password as string)).toBe(accepted);
  });

  it.each([
    ["", "All statuses", 14],
    ["", "Active", 8],
    ["", "Suspended", 3],
    ["", "Trial", 3],
    ["mbeki", "All statuses", 1],
    ["MBEKI", "All statuses", 1],
    ["example.test", "Trial", 3],
    ["no-such-customer", "All statuses", 0],
  ])("filters %s/%s to %i records", (query, status, expected) => {
    expect(filterCustomers(SEED_CUSTOMERS, query as string, status as string)).toHaveLength(
      expected as number,
    );
  });

  it.each([
    [0, 1],
    [1, 1],
    [5, 1],
    [6, 2],
    [10, 2],
    [11, 3],
    [14, 3],
  ])("pages %i records into %i pages", (total, pages) => {
    expect(pageCount(total as number)).toBe(pages as number);
  });

  it("replaces only the named record", () => {
    const target = SEED_CUSTOMERS[3]!;
    storeCustomer({ ...target, name: "Renamed", status: "Active" });

    expect(findCustomer(target.id)).toMatchObject({
      name: "Renamed",
      status: "Active",
      email: target.email,
    });
    expect(getState().customers).toHaveLength(SEED_CUSTOMERS.length);
    expect(findCustomer(SEED_CUSTOMERS[4]!.id)).toEqual(SEED_CUSTOMERS[4]);
  });

  it("seeds enough records and statuses for pagination practice", () => {
    expect(SEED_CUSTOMERS.length).toBeGreaterThan(2 * PAGE_SIZE);
    expect(new Set(SEED_CUSTOMERS.map((item) => item.status))).toEqual(
      new Set(["Active", "Suspended", "Trial"]),
    );
    expect(new Set(SEED_CUSTOMERS.map((item) => item.id)).size).toBe(SEED_CUSTOMERS.length);
  });
});
