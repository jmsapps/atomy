import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "tests/e2e",
  outputDir: "artifacts/playwright/output",
  fullyParallel: false,
  workers: 1,
  forbidOnly: process.env["CI"] === "true",
  retries: 0,
  reporter: [
    ["list"],
    ["json", { outputFile: "artifacts/playwright/results.json" }],
    ["html", { outputFolder: "artifacts/playwright/report", open: "never" }],
  ],
  use: {
    ...devices["Desktop Chrome"],
    trace: "retain-on-failure",
    video: "off",
    screenshot: "only-on-failure",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: [
    {
      command: "uv run --project . pysx --app app:app --port 8751",
      cwd: "fixtures/pysx-app",
      url: "http://127.0.0.1:8751/login",
      reuseExistingServer: !process.env["CI"],
      stdout: "pipe",
      timeout: 60_000,
    },
    {
      command: "npm run dev --workspace @atomy/fixture-vite-react",
      url: "http://127.0.0.1:5174/login",
      reuseExistingServer: !process.env["CI"],
      stdout: "pipe",
      timeout: 60_000,
    },
  ],
});
