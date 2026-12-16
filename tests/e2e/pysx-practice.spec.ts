import { expect, test } from "@playwright/test";
import {
  PRACTICE_ACCOUNT,
  PYSX_URL,
  markDocument,
  readDocumentMarker,
  resetPractice,
  signIn,
} from "../support/practice.js";

test.describe("PYSX practice application", () => {
  test.beforeEach(async ({ page }) => {
    await resetPractice(page, PYSX_URL);
  });

  test("rejects an incomplete and an incorrect submission without signing in", async ({ page }) => {
    await page.goto(`${PYSX_URL}/login`);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByRole("alert")).toHaveText("Email and password are required.");

    await page.getByLabel("Email", { exact: true }).fill(PRACTICE_ACCOUNT.email);
    await page.getByLabel("Password", { exact: true }).fill("not-the-password");
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByRole("alert")).toHaveText("Those credentials were not accepted.");
    await expect(page).toHaveURL(`${PYSX_URL}/login`);
    await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  });

  test("replaces the document on a successful submission and shows an accessible dashboard", async ({
    page,
  }) => {
    await page.goto(`${PYSX_URL}/login`);
    await markDocument(page, "login-document");
    expect(await readDocumentMarker(page)).toBe("login-document");

    await page.getByLabel("Email", { exact: true }).fill(PRACTICE_ACCOUNT.email);
    await page.getByLabel("Password", { exact: true }).fill(PRACTICE_ACCOUNT.password);
    await page.getByRole("button", { name: "Sign in" }).click();

    await expect(page).toHaveURL(`${PYSX_URL}/dashboard`);
    await expect(page.getByRole("heading", { name: "Dashboard" })).toBeVisible();
    expect(await readDocumentMarker(page)).toBeNull();
    await expect(page.getByRole("button", { name: "Account menu" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Recent activity" })).toBeVisible();
  });

  test("opens the account menu and signs out through a full navigation", async ({ page }) => {
    await signIn(page, PYSX_URL);
    await markDocument(page, "dashboard-document");
    await page.getByRole("button", { name: "Account menu" }).click();
    await expect(page.getByRole("menu")).toBeVisible();
    await page.getByRole("menuitem", { name: "Sign out" }).click();

    await expect(page).toHaveURL(`${PYSX_URL}/login`);
    expect(await readDocumentMarker(page)).toBeNull();

    await page.goto(`${PYSX_URL}/dashboard`);
    await expect(page.getByRole("heading", { name: "Sign in required" })).toBeVisible();
  });

  test("resets edited customer data and variations from the fixtures page alone", async ({
    page,
  }) => {
    await signIn(page, PYSX_URL);
    await page.goto(`${PYSX_URL}/customers/CUS-0001`);
    await page.getByLabel("Full name").fill("Edited During Practice");
    await page.getByRole("button", { name: "Save changes" }).click();
    await expect(page.getByRole("status")).toHaveText("Customer saved.");

    await page.goto(`${PYSX_URL}/customers`);
    await expect(page.getByRole("cell", { name: "Edited During Practice", exact: true })).toBeVisible();

    await resetPractice(page, PYSX_URL);

    await signIn(page, PYSX_URL);
    await page.goto(`${PYSX_URL}/customers`);
    await expect(page.getByRole("cell", { name: "Ada Fairweather", exact: true })).toBeVisible();
    await expect(page.getByRole("cell", { name: "Edited During Practice", exact: true })).toHaveCount(0);
  });
});
