import { expect, test, type Page } from "@playwright/test";
import { startEditor, type RunningEditor } from "../support/editor.js";
import { PRACTICE_ACCOUNT, PYSX_URL, VITE_URL, resetPractice, signIn } from "../support/practice.js";

const TARGETS = [
  { name: "PYSX", url: PYSX_URL },
  { name: "Vite React", url: VITE_URL },
] as const;

let editor: RunningEditor;

async function openTarget(page: Page, url: string): Promise<void> {
  await page.getByLabel("Target URL").fill(url);
  await page.getByRole("button", { name: "Open target" }).click();
  await expect(page.getByText("Target open", { exact: true })).toBeVisible();
}

async function discover(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Find form fields" }).click();
  await expect(page.getByRole("table", { name: "Ordinary controls" })).toBeVisible();
}

function valueField(page: Page, label: string) {
  return page.getByRole("table", { name: "Ordinary controls" }).getByLabel(`Value for ${label}`);
}

test.afterEach(async () => {
  await editor?.stop();
});

for (const target of TARGETS) {
  test.describe(`${target.name} ordinary field editing (ST-8.1)`, () => {
    test.beforeEach(async ({ page }) => {
      editor = await startEditor();
      await resetPractice(page, target.url);
      await page.goto(editor.url);
      await openTarget(page, `${target.url}/login`);
      // Reach a customer record through the target's own UI.
      const targetPage = editor.controller.page!;
      await signIn(targetPage, target.url);
      await targetPage.getByRole("button", { name: "Customers", exact: true }).click();
      await targetPage.getByRole("button", { name: "View Ada Fairweather" }).click();
      await targetPage.getByRole("heading", { name: "Ada Fairweather" }).waitFor();
      await page.getByRole("button", { name: "Record" }).click();
    });

    test("groups controls by their form owner and marks what cannot be edited", async ({ page }) => {
      await discover(page);
      const rows = page.getByRole("table", { name: "Ordinary controls" }).getByRole("row");

      // Editable ordinary controls are offered.
      await expect(valueField(page, "Full name")).toBeVisible();
      await expect(valueField(page, "Plan")).toBeVisible();
      await expect(valueField(page, "Send product updates")).toBeVisible();

      // The hidden token, the read-only id and the disabled date are not.
      await expect(rows.filter({ hasText: "Customer ID" })).toHaveCount(0);
      await expect(rows.filter({ hasText: "Created" })).toHaveCount(0);
      await expect(rows.filter({ hasText: "record_token" })).toHaveCount(0);

      // Every offered control reports the form that owns it.
      const owners = await page
        .getByRole("table", { name: "Ordinary controls" })
        .getByRole("row")
        .evaluateAll((all) => all.slice(1).map((row) => row.querySelectorAll("td")[1]?.textContent ?? ""));
      expect(owners.every((owner) => owner !== "")).toBe(true);
    });

    test("applies each confirmed edit once and leaves hidden tokens untouched", async ({ page }) => {
      const targetPage = editor.controller.page!;
      const tokenBefore = await targetPage.locator("#record-token").inputValue();

      await discover(page);
      await valueField(page, "Full name").fill("Ada Edited");
      await valueField(page, "Email address").fill("ada.edited@example.test");
      await valueField(page, "Plan").selectOption("Starter");
      await expect(page.locator("#pending-edits")).toContainText("3 unsaved edits");

      await page.getByRole("button", { name: "Save as test data" }).click();
      await expect(page.locator("#pending-edits")).toContainText("no unsaved edits");

      await expect(targetPage.getByLabel("Full name")).toHaveValue("Ada Edited");
      await expect(targetPage.getByLabel("Email address")).toHaveValue("ada.edited@example.test");
      await expect(targetPage.getByLabel("Plan")).toHaveValue("Starter");

      // One step per field, applied once.
      const fills = editor.recorder.steps().filter((entry) => entry.step.action === "fill");
      expect(fills.filter((entry) => entry.step.value === "Ada Edited")).toHaveLength(1);
      expect(await targetPage.locator("#record-token").inputValue()).toBe(tokenBefore);
    });

    test("radio exclusion holds when one option is chosen", async ({ page }) => {
      const targetPage = editor.controller.page!;
      // Ada is seeded on the annual cycle.
      await expect(targetPage.getByLabel("Annual")).toBeChecked();

      await discover(page);
      await valueField(page, "Monthly").check();
      await page.getByRole("button", { name: "Save as test data" }).click();

      await expect(targetPage.getByLabel("Monthly", { exact: true })).toBeChecked();
      await expect(targetPage.getByLabel("Annual")).not.toBeChecked();
    });

    test("a checkbox edit reveals its conditional section", async ({ page }) => {
      const targetPage = editor.controller.page!;
      await discover(page);

      await valueField(page, "Send product updates").uncheck();
      await page.getByRole("button", { name: "Save as test data" }).click();
      await expect(targetPage.getByRole("group", { name: "Account settings" })).toHaveCount(0);

      await discover(page);
      await valueField(page, "Send product updates").check();
      await page.getByRole("button", { name: "Save as test data" }).click();
      await expect(targetPage.getByRole("group", { name: "Account settings" })).toBeVisible();
    });

    test("discarding edits applies nothing to the page", async ({ page }) => {
      const targetPage = editor.controller.page!;
      await discover(page);

      await valueField(page, "Full name").fill("Never Applied");
      await expect(page.locator("#pending-edits")).toContainText("1 unsaved edit");
      await page.getByRole("button", { name: "Discard edits" }).click();

      await expect(page.locator("#pending-edits")).toContainText("no unsaved edits");
      await expect(targetPage.getByLabel("Full name")).toHaveValue("Ada Fairweather");
      expect(JSON.stringify(editor.recorder.steps())).not.toContain("Never Applied");
    });

    test("refuses an edit the page no longer allows", async ({ page }) => {
      const targetPage = editor.controller.page!;
      await discover(page);
      await valueField(page, "Notification frequency").selectOption("Weekly");

      // The control disappears before the edit is applied.
      await targetPage.getByLabel("Send product updates").uncheck();
      await expect(targetPage.getByRole("group", { name: "Account settings" })).toHaveCount(0);

      await page.getByRole("button", { name: "Save as test data" }).click();
      await expect(page.getByRole("alert")).toContainText(/hidden|matched 0/);
    });
  });
}
