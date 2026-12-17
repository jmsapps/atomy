import { defineConfig, devices } from "@playwright/test";

const pysxUrl = new URL(process.env["ATOMY_TEST_PYSX_URL"] ?? "http://127.0.0.1:8751");
const viteUrl = new URL(process.env["ATOMY_TEST_VITE_URL"] ?? "http://127.0.0.1:5174");

function practicePort(url: URL): number {
  const port = Number(url.port);
  if (url.protocol !== "http:" || url.hostname !== "127.0.0.1" ||
      !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("Practice test URLs require an explicit loopback port.");
  }
  return port;
}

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
      command: "uv run --project . pysx --app app:app --port " + practicePort(pysxUrl),
      cwd: "fixtures/pysx-app",
      url: new URL("/login", pysxUrl).href,
      reuseExistingServer: !process.env["CI"],
      stdout: "pipe",
      timeout: 60_000,
    },
    {
      command: "npm exec --workspace @atomy/fixture-vite-react -- vite --strictPort --port " + practicePort(viteUrl),
      url: new URL("/login", viteUrl).href,
      reuseExistingServer: !process.env["CI"],
      stdout: "pipe",
      timeout: 60_000,
    },
  ],
});
