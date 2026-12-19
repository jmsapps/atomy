import { defineConfig, devices } from "@playwright/test";

const altViteUrl = new URL(process.env["ATOMY_TEST_ALT_VITE_URL"] ?? "http://127.0.0.1:5175");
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
  // The long authoring journeys drive a real browser against a real application and
  // sit close to the 30s default under load. This raises the ceiling; it does not
  // weaken any assertion, each of which keeps its own explicit timeout.
  timeout: 90_000,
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
      command: "npm exec --workspace @atomy/fixture-vite-react -- vite --strictPort --port " + practicePort(altViteUrl),
      url: new URL("/login", altViteUrl).href,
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
