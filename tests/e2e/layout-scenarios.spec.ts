import { expect, test, type Page } from "@playwright/test";
import { PYSX_URL, VITE_URL, resetPractice, signIn } from "../support/practice.js";

const TARGETS = [
  { name: "PYSX", url: PYSX_URL, other: VITE_URL },
  { name: "Vite React", url: VITE_URL, other: PYSX_URL },
] as const;

/** Reaches the customer through the UI, so no target loses in-document state. */
async function openFirstCustomer(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Customers", exact: true }).click();
  await page.getByRole("button", { name: "View Ada Fairweather" }).click();
  await expect(page.getByRole("heading", { name: "Ada Fairweather" })).toBeVisible();
}

async function setNumericVariation(page: Page, baseUrl: string, label: string, value: number) {
  await page.goto(`${baseUrl}/fixtures`);
  const field = page.getByLabel(label);
  await field.fill(String(value));
  await field.blur();
  await expect(field).toHaveValue(String(value));
}

async function setToggleVariation(page: Page, baseUrl: string, label: string, on: boolean) {
  await page.goto(`${baseUrl}/fixtures`);
  const box = page.getByLabel(label);
  if (on) await box.check();
  else await box.uncheck();
  await expect(box).toBeChecked({ checked: on });
}

for (const target of TARGETS) {
  test.describe(`${target.name} layout and form scenarios`, () => {
    test.beforeEach(async ({ page }) => {
      await resetPractice(page, target.url);
    });

    test("reveals a concealed form without disturbing its hidden token", async ({ page }) => {
      await page.goto(`${target.url}/login`);

      const token = page.locator("#recovery-token");
      await expect(token).toHaveAttribute("type", "hidden");
      await expect(token).toHaveValue("practice-recovery-token");

      const fieldset = page.locator("#recovery-fieldset");
      await expect(fieldset).toBeHidden();
      await expect(page.getByLabel("Recovery email")).toBeHidden();

      await page.getByRole("button", { name: "Show recovery options" }).click();

      await expect(fieldset).toBeVisible();
      const recoveryEmail = page.getByLabel("Recovery email");
      await expect(recoveryEmail).toBeVisible();
      await recoveryEmail.fill("recovery@example.test");
      await expect(recoveryEmail).toHaveValue("recovery@example.test");

      await expect(page.getByLabel("Recovery reference")).toHaveAttribute("readonly", "");
      await expect(token).toHaveValue("practice-recovery-token");
      await expect(page.locator("#form-token")).toHaveValue("practice-token");
    });

    test("scrolls the nested panel and its container independently", async ({ page }) => {
      await signIn(page, target.url);
      await expect(page.getByRole("heading", { name: "Recent activity" })).toBeVisible();

      const outer = page.getByRole("region", { name: "Activity feed" });
      const inner = page.getByLabel("Feed details");

      const outerScrollable = await outer.evaluate((node) => node.scrollHeight > node.clientHeight);
      const innerScrollable = await inner.evaluate((node) => node.scrollHeight > node.clientHeight);
      expect(outerScrollable).toBe(true);
      expect(innerScrollable).toBe(true);

      await inner.evaluate((node) => {
        node.scrollTop = 40;
      });
      expect(await inner.evaluate((node) => node.scrollTop)).toBeGreaterThan(0);
      expect(await outer.evaluate((node) => node.scrollTop)).toBe(0);

      await outer.evaluate((node) => {
        node.scrollTop = 60;
      });
      expect(await outer.evaluate((node) => node.scrollTop)).toBeGreaterThan(0);
      expect(await inner.evaluate((node) => node.scrollTop)).toBeGreaterThan(0);
    });

    test("adds 600 px of spacing and restores the original geometry on reset", async ({ page }) => {
      await signIn(page, target.url);
      const title = page.getByRole("heading", { name: "Dashboard" });
      const original = await title.boundingBox();
      expect(original).not.toBeNull();

      await setNumericVariation(page, target.url, "Extra spacing above the heading (px)", 600);

      await page.goto(`${target.url}/dashboard`);
      const shifted = await title.boundingBox();
      expect(shifted).not.toBeNull();
      expect(shifted!.y - original!.y).toBeGreaterThanOrEqual(590);

      await resetPractice(page, target.url);
      await signIn(page, target.url);
      const restored = await title.boundingBox();
      expect(restored).not.toBeNull();
      expect(Math.abs(restored!.y - original!.y)).toBeLessThanOrEqual(1);
    });

    test("covers the heading on request and uncovers it on reset", async ({ page }) => {
      await signIn(page, target.url);
      const title = page.getByRole("heading", { name: "Dashboard" });

      const topmostAtTitle = async (): Promise<string | null> => {
        const box = await title.boundingBox();
        if (box === null) return null;
        return await page.evaluate(
          ([x, y]) => document.elementFromPoint(x as number, y as number)?.id ?? "",
          [box.x + box.width / 2, box.y + box.height / 2],
        );
      };

      expect(await topmostAtTitle()).toBe("page-title");

      await setToggleVariation(page, target.url, "Cover the dashboard heading", true);
      await page.goto(`${target.url}/dashboard`);
      await expect(page.locator("#heading-cover")).toBeVisible();
      expect(await topmostAtTitle()).toBe("heading-cover");

      await resetPractice(page, target.url);
      await signIn(page, target.url);
      await expect(page.locator("#heading-cover")).toHaveCount(0);
      expect(await topmostAtTitle()).toBe("page-title");
    });

    test("keeps the banner fixed and pins the navigation once it reaches its offset", async ({
      page,
    }) => {
      await setNumericVariation(page, target.url, "Extra spacing above the heading (px)", 600);
      await signIn(page, target.url);

      const banner = page.locator("#practice-banner");
      const nav = page.getByRole("navigation", { name: "Primary" });

      const bannerAtRest = await banner.boundingBox();
      const navAtRest = await nav.boundingBox();
      expect(bannerAtRest!.y).toBeCloseTo(0, 0);

      await page.evaluate(() => window.scrollTo(0, 500));
      await expect.poll(async () => await page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
      const bannerNear = await banner.boundingBox();
      const navNear = await nav.boundingBox();

      await page.evaluate(() => window.scrollTo(0, 900));
      await expect.poll(async () => await page.evaluate(() => window.scrollY)).toBeGreaterThan(500);
      const bannerFar = await banner.boundingBox();
      const navFar = await nav.boundingBox();

      // The banner is fixed: it never moves, at any scroll offset.
      expect(Math.abs(bannerNear!.y - bannerAtRest!.y)).toBeLessThanOrEqual(1);
      expect(Math.abs(bannerFar!.y - bannerAtRest!.y)).toBeLessThanOrEqual(1);

      // The navigation is sticky: it travels to its offset, then pins and stays.
      expect(navNear!.y).toBeLessThan(navAtRest!.y);
      expect(Math.abs(navFar!.y - navNear!.y)).toBeLessThanOrEqual(1);
      expect(navFar!.y).toBeCloseTo(44, 0);
    });

    test("exposes duplicate labels that only a scoped locator can tell apart", async ({ page }) => {
      await signIn(page, target.url);
      await openFirstCustomer(page);

      await expect(page.getByLabel("Notes")).toHaveCount(2);

      const billing = page.locator("#billing-contact").getByLabel("Notes");
      const technical = page.locator("#technical-contact").getByLabel("Notes");
      await expect(billing).toHaveValue("Invoices to finance.");
      await expect(technical).toHaveValue("Uses the reporting API.");

      await billing.fill("Edited billing note");
      await expect(billing).toHaveValue("Edited billing note");
      await expect(technical).toHaveValue("Uses the reporting API.");
    });

    test("shows disabled and read-only controls that cannot be edited", async ({ page }) => {
      await signIn(page, target.url);
      await openFirstCustomer(page);

      const readOnly = page.getByLabel("Customer ID");
      const disabled = page.getByLabel("Created");
      await expect(readOnly).toHaveAttribute("readonly", "");
      await expect(readOnly).toHaveValue("CUS-0001");
      await expect(disabled).toBeDisabled();
      await expect(disabled).toHaveValue("2024-01-08");

      await readOnly.click();
      await page.keyboard.type("XXXX");
      await expect(readOnly).toHaveValue("CUS-0001");

      await expect(page.locator("#record-token")).toHaveAttribute("type", "hidden");
      await expect(page.locator("#record-token")).toHaveValue("CUS-0001");
    });

    test("never contacts the other practice application", async ({ page }) => {
      const foreign: string[] = [];
      page.on("request", (request) => {
        if (request.url().startsWith(target.other)) foreign.push(request.url());
      });

      await signIn(page, target.url);
      await openFirstCustomer(page);

      expect(foreign).toEqual([]);
    });
  });
}
