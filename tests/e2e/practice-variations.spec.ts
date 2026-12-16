import { expect, test, type Page } from "@playwright/test";
import { PYSX_URL, VITE_URL, resetPractice, signIn } from "../support/practice.js";

const TARGETS = [
  { name: "PYSX", url: PYSX_URL },
  { name: "Vite React", url: VITE_URL },
] as const;

async function setToggle(page: Page, baseUrl: string, label: string, on: boolean): Promise<void> {
  await page.goto(`${baseUrl}/fixtures`);
  const box = page.getByLabel(label);
  if (on) await box.check();
  else await box.uncheck();
  await expect(box).toBeChecked({ checked: on });
}

async function openCustomers(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Customers", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Customers" })).toBeVisible();
}

for (const target of TARGETS) {
  test.describe(`${target.name} practice variations`, () => {
    test.beforeEach(async ({ page }) => {
      await resetPractice(page, target.url);
    });

    test("delays the activity panel and restores the default on reset", async ({ page }) => {
      await page.goto(`${target.url}/fixtures`);
      const delay = page.getByLabel("Delayed content (ms)");
      await delay.fill("3000");
      await delay.blur();

      await signIn(page, target.url);
      await expect(page.getByText("Loading recent activity")).toBeVisible();
      await expect(page.getByRole("heading", { name: "Recent activity" })).toHaveCount(0);
      await expect(page.getByRole("heading", { name: "Recent activity" })).toBeVisible({
        timeout: 6000,
      });

      await resetPractice(page, target.url);
      await page.goto(`${target.url}/fixtures`);
      await expect(page.getByLabel("Delayed content (ms)")).toHaveValue("600");
    });

    test("renames the save control and restores its wording on reset", async ({ page }) => {
      await setToggle(page, target.url, "Rename the save button", true);
      await signIn(page, target.url);
      await openCustomers(page);
      await page.getByRole("button", { name: "View Ada Fairweather" }).click();

      await expect(page.getByRole("button", { name: "Save customer" })).toBeVisible();
      await expect(page.getByRole("button", { name: "Save changes" })).toHaveCount(0);

      await resetPractice(page, target.url);
      await signIn(page, target.url);
      await openCustomers(page);
      await page.getByRole("button", { name: "View Ada Fairweather" }).click();
      await expect(page.getByRole("button", { name: "Save changes" })).toBeVisible();
    });

    test("removes the account menu and brings it back on reset", async ({ page }) => {
      await setToggle(page, target.url, "Remove the account menu", true);
      await signIn(page, target.url);
      await expect(page.getByRole("button", { name: "Account menu" })).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Dashboard" })).toBeVisible();

      await resetPractice(page, target.url);
      await signIn(page, target.url);
      await expect(page.getByRole("button", { name: "Account menu" })).toBeVisible();
    });

    test("forces a save failure that leaves the record untouched", async ({ page }) => {
      await setToggle(page, target.url, "Make saving fail", true);
      await signIn(page, target.url);
      await openCustomers(page);
      await page.getByRole("button", { name: "View Ada Fairweather" }).click();

      await page.getByLabel("Full name").fill("Should Not Persist");
      await page.getByRole("button", { name: "Save changes" }).click();
      await expect(page.getByRole("alert")).toHaveText("Saving failed. Try again.");

      await page.getByRole("button", { name: "Cancel" }).click();
      await page.getByRole("dialog").getByRole("button", { name: "Discard" }).click();
      await expect(page.getByRole("cell", { name: "Ada Fairweather", exact: true })).toBeVisible();
      await expect(page.getByRole("cell", { name: "Should Not Persist" })).toHaveCount(0);

      await resetPractice(page, target.url);
      await signIn(page, target.url);
      await openCustomers(page);
      await page.getByRole("button", { name: "View Ada Fairweather" }).click();
      await page.getByLabel("Full name").fill("Now It Saves");
      await page.getByRole("button", { name: "Save changes" }).click();
      await expect(page.getByRole("status")).toHaveText("Customer saved.");
    });

    test("resets saved customer data along with every variation", async ({ page }) => {
      await signIn(page, target.url);
      await openCustomers(page);
      await page.getByRole("button", { name: "View Ada Fairweather" }).click();
      await page.getByLabel("Full name").fill("Practice Edit");
      await page.getByLabel("Plan").selectOption("Starter");
      await page.getByRole("button", { name: "Save changes" }).click();
      await expect(page.getByRole("status")).toHaveText("Customer saved.");

      await page.goto(`${target.url}/fixtures`);
      await page.getByLabel("Delayed content (ms)").fill("2000");
      await page.getByLabel("Extra spacing above the heading (px)").fill("400");
      await page.getByLabel("Cover the dashboard heading").check();
      await page.getByLabel("Rename the save button").check();

      await resetPractice(page, target.url);

      await page.goto(`${target.url}/fixtures`);
      await expect(page.getByLabel("Delayed content (ms)")).toHaveValue("600");
      await expect(page.getByLabel("Extra spacing above the heading (px)")).toHaveValue("0");
      await expect(page.getByLabel("Cover the dashboard heading")).not.toBeChecked();
      await expect(page.getByLabel("Rename the save button")).not.toBeChecked();
      await expect(page.getByLabel("Remove the account menu")).not.toBeChecked();
      await expect(page.getByLabel("Make saving fail")).not.toBeChecked();

      await signIn(page, target.url);
      await openCustomers(page);
      await expect(page.getByRole("cell", { name: "Ada Fairweather", exact: true })).toBeVisible();
      await expect(page.getByRole("cell", { name: "Practice Edit" })).toHaveCount(0);
      await page.getByRole("button", { name: "View Ada Fairweather" }).click();
      await expect(page.getByLabel("Plan")).toHaveValue("Premium");
    });

    test("requires sign-in again after a reset", async ({ page }) => {
      await signIn(page, target.url);
      await resetPractice(page, target.url);
      await page.goto(`${target.url}/dashboard`);
      await expect(page.getByRole("heading", { name: "Sign in required" })).toBeVisible();
    });
  });
}
