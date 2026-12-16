import { expect, test } from "@playwright/test";
import {
  PRACTICE_ACCOUNT,
  VITE_URL,
  markDocument,
  readDocumentMarker,
  resetPractice,
  signIn,
} from "../support/practice.js";

test.describe("Vite React practice application", () => {
  test.beforeEach(async ({ page }) => {
    await resetPractice(page, VITE_URL);
  });

  test("rejects an incomplete and an incorrect submission without signing in", async ({ page }) => {
    await page.goto(`${VITE_URL}/login`);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByRole("alert")).toHaveText("Email and password are required.");

    await page.getByLabel("Email", { exact: true }).fill(PRACTICE_ACCOUNT.email);
    await page.getByLabel("Password", { exact: true }).fill("not-the-password");
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByRole("alert")).toHaveText("Those credentials were not accepted.");
    await expect(page).toHaveURL(`${VITE_URL}/login`);
  });

  test("keeps the document and changes the client-side route on sign-in", async ({ page }) => {
    await page.goto(`${VITE_URL}/login`);
    await markDocument(page, "login-document");

    await page.getByLabel("Email", { exact: true }).fill(PRACTICE_ACCOUNT.email);
    await page.getByLabel("Password", { exact: true }).fill(PRACTICE_ACCOUNT.password);
    await page.getByRole("button", { name: "Sign in" }).click();

    await expect(page).toHaveURL(`${VITE_URL}/dashboard`);
    await expect(page.getByRole("heading", { name: "Dashboard" })).toBeVisible();
    expect(await readDocumentMarker(page)).toBe("login-document");
    await expect(page.getByRole("button", { name: "Account menu" })).toBeVisible();
  });

  test("detaches the old dashboard control and leaves a usable replacement", async ({ page }) => {
    await signIn(page, VITE_URL);

    const before = await page.getByRole("button", { name: "Refresh activity" }).elementHandle();
    expect(before).not.toBeNull();
    expect(await before!.evaluate((node) => node.isConnected)).toBe(true);

    await expect(page.getByRole("heading", { name: "Recent activity" })).toBeVisible();

    await expect
      .poll(async () => await before!.evaluate((node) => node.isConnected), { timeout: 5000 })
      .toBe(false);

    const after = page.getByRole("button", { name: "Refresh activity" });
    await expect(after).toBeVisible();
    await expect(after).toBeEnabled();
    await after.click();
    expect(await after.elementHandle().then((node) => node!.evaluate((n) => n.isConnected))).toBe(
      true,
    );
  });

  test("navigates between routes without ever replacing the document", async ({ page }) => {
    await signIn(page, VITE_URL);
    await markDocument(page, "spa-document");

    await page.getByRole("button", { name: "Customers" }).click();
    await expect(page).toHaveURL(`${VITE_URL}/customers`);
    await expect(page.getByRole("heading", { name: "Customers" })).toBeVisible();

    await page.getByRole("button", { name: "View Ada Fairweather" }).click();
    await expect(page).toHaveURL(`${VITE_URL}/customers/CUS-0001`);
    await expect(page.getByRole("heading", { name: "Ada Fairweather" })).toBeVisible();

    await page.getByRole("button", { name: "Account menu" }).click();
    await page.getByRole("menuitem", { name: "Sign out" }).click();
    await expect(page).toHaveURL(`${VITE_URL}/login`);

    expect(await readDocumentMarker(page)).toBe("spa-document");
  });
});
