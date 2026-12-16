import { expect, test } from "@playwright/test";
import { PYSX_URL, VITE_URL, resetPractice, signIn } from "../support/practice.js";

const TARGETS = [
  { name: "PYSX", url: PYSX_URL },
  { name: "Vite React", url: VITE_URL },
] as const;

/**
 * One semantic journey, run unchanged against both targets. Every step uses a role,
 * accessible name or label — no ids, no CSS selectors, no target-specific branches.
 */
for (const target of TARGETS) {
  test.describe(`${target.name} shared customer journey`, () => {
    test.beforeEach(async ({ page }) => {
      await resetPractice(page, target.url);
    });

    test("finds a second-page record, rejects invalid input, cancels, saves and signs out", async ({
      page,
    }) => {
      await signIn(page, target.url);

      await page.getByRole("button", { name: "Customers", exact: true }).click();
      await expect(page.getByRole("heading", { name: "Customers" })).toBeVisible();
      await expect(page.getByText("14 matching customers")).toBeVisible();

      // --- a record that is not on the first page -------------------------------
      await expect(page.getByText("Page 1 of 3")).toBeVisible();
      await expect(page.getByRole("button", { name: "Previous" })).toBeDisabled();
      await expect(page.getByRole("button", { name: "View Greta Mbeki" })).toHaveCount(0);

      await page.getByRole("button", { name: "Next" }).click();
      await expect(page.getByText("Page 2 of 3")).toBeVisible();
      await expect(page.getByRole("button", { name: "View Greta Mbeki" })).toBeVisible();

      // --- the filter narrows to the same record --------------------------------
      await page.getByRole("searchbox", { name: "Search customers" }).fill("Mbeki");
      await expect(page.getByText("1 matching customers")).toBeVisible();
      await expect(page.getByText("Page 1 of 1")).toBeVisible();

      await page.getByRole("combobox", { name: "Status filter" }).selectOption("Active");
      await expect(page.getByText("0 matching customers")).toBeVisible();
      await expect(page.getByText("No customers match this search.")).toBeVisible();

      await page.getByRole("combobox", { name: "Status filter" }).selectOption("Trial");
      await expect(page.getByRole("button", { name: "View Greta Mbeki" })).toBeVisible();
      await page.getByRole("button", { name: "View Greta Mbeki" }).click();
      await expect(page.getByRole("heading", { name: "Greta Mbeki" })).toBeVisible();

      // --- validation rejects both invalid shapes -------------------------------
      await page.getByLabel("Full name").fill("   ");
      await page.getByRole("button", { name: "Save changes" }).click();
      await expect(page.getByRole("alert")).toHaveText("Full name is required.");

      await page.getByLabel("Full name").fill("Greta Mbeki");
      await page.getByLabel("Email address").fill("greta.mbeki@");
      await page.getByRole("button", { name: "Save changes" }).click();
      await expect(page.getByRole("alert")).toHaveText("Enter a valid email address.");

      // --- cancel confirms, and discarding mutates nothing ----------------------
      await page.getByLabel("Email address").fill("changed@example.test");
      await page.getByRole("button", { name: "Cancel" }).click();
      const dialog = page.getByRole("dialog", { name: "Discard changes" });
      await expect(dialog).toBeVisible();

      await dialog.getByRole("button", { name: "Keep editing" }).click();
      await expect(dialog).toBeHidden();
      await expect(page.getByLabel("Email address")).toHaveValue("changed@example.test");

      await page.getByRole("button", { name: "Cancel" }).click();
      await page.getByRole("dialog").getByRole("button", { name: "Discard" }).click();
      await expect(page.getByRole("heading", { name: "Customers" })).toBeVisible();

      await page.getByRole("searchbox", { name: "Search customers" }).fill("Mbeki");
      await expect(page.getByRole("cell", { name: "greta.mbeki@example.test" })).toBeVisible();

      // --- a real edit across every control kind --------------------------------
      await page.getByRole("button", { name: "View Greta Mbeki" }).click();
      await expect(page.getByRole("heading", { name: "Greta Mbeki" })).toBeVisible();

      await page.getByLabel("Full name").fill("Greta Mbeki-Rossi");
      await page.getByLabel("Email address").fill("greta.rossi@example.test");
      await page.getByLabel("Plan").selectOption("Premium");
      await page.getByLabel("Annual").check();
      await page.getByRole("group", { name: "Billing contact" }).getByLabel("Notes").fill("Converted from trial.");

      // conditional settings appear only while the checkbox is on
      await page.getByLabel("Send product updates").uncheck();
      await expect(page.getByRole("group", { name: "Account settings" })).toHaveCount(0);
      await page.getByLabel("Send product updates").check();
      await expect(page.getByRole("group", { name: "Account settings" })).toBeVisible();
      await page.getByLabel("Notification frequency").selectOption("Monthly digest");

      await page.getByRole("button", { name: "Save changes" }).click();
      await expect(page.getByRole("status")).toHaveText("Customer saved.");

      // --- the saved details survive leaving and reopening the record -----------
      await page.getByRole("button", { name: "Cancel" }).click();
      await expect(page.getByRole("heading", { name: "Customers" })).toBeVisible();
      await page.getByRole("searchbox", { name: "Search customers" }).fill("Rossi");
      await page.getByRole("button", { name: "View Greta Mbeki-Rossi" }).click();

      await expect(page.getByLabel("Full name")).toHaveValue("Greta Mbeki-Rossi");
      await expect(page.getByLabel("Email address")).toHaveValue("greta.rossi@example.test");
      await expect(page.getByLabel("Plan")).toHaveValue("Premium");
      await expect(page.getByLabel("Annual")).toBeChecked();
      await expect(page.getByLabel("Monthly", { exact: true })).not.toBeChecked();
      await expect(page.getByLabel("Send product updates")).toBeChecked();
      await expect(page.getByLabel("Notification frequency")).toHaveValue("Monthly digest");
      await expect(page.getByRole("group", { name: "Billing contact" }).getByLabel("Notes")).toHaveValue(
        "Converted from trial.",
      );
      await expect(page.getByRole("group", { name: "Technical contact" }).getByLabel("Notes")).toHaveValue(
        "Evaluating imports.",
      );

      // --- sign out ends the session --------------------------------------------
      await page.getByRole("button", { name: "Account menu" }).click();
      await page.getByRole("menuitem", { name: "Sign out" }).click();
      await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
      await expect(page.getByRole("button", { name: "Account menu" })).toHaveCount(0);
    });
  });
}
