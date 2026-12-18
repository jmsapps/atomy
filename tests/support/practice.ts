import type { Page } from "@playwright/test";

export const ALT_VITE_URL = process.env["ATOMY_TEST_ALT_VITE_URL"] ?? "http://127.0.0.1:5175";
export const VITE_URL = process.env["ATOMY_TEST_VITE_URL"] ?? "http://127.0.0.1:5174";

export const PRACTICE_ACCOUNT = {
  email: "qa@example.test",
  password: "practice-password",
} as const;

/** Restore seeded data and clear every variation through the app's own fixtures page. */
export async function resetPractice(page: Page, baseUrl: string): Promise<void> {
  await page.goto(`${baseUrl}/fixtures`);
  await page.getByRole("button", { name: "Reset practice data" }).click();
  await page.getByText("Revision 1").waitFor();
}

export async function signIn(page: Page, baseUrl: string): Promise<void> {
  await page.goto(`${baseUrl}/login`);
  await page.getByLabel("Email", { exact: true }).fill(PRACTICE_ACCOUNT.email);
  await page.getByLabel("Password", { exact: true }).fill(PRACTICE_ACCOUNT.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.getByRole("heading", { name: "Dashboard" }).waitFor();
}

/** Marks the live document so a later read proves whether it was replaced. */
export async function markDocument(page: Page, marker: string): Promise<void> {
  await page.evaluate((value) => {
    (window as unknown as Record<string, unknown>)["__atomyDocumentMarker"] = value;
  }, marker);
}

export async function readDocumentMarker(page: Page): Promise<string | null> {
  return await page.evaluate(
    () => ((window as unknown as Record<string, unknown>)["__atomyDocumentMarker"] as string) ?? null,
  );
}
