import { chromium, expect, test } from "@playwright/test";
import { readdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { freePort, occupyPort } from "../support/ports.js";
import { startStaticServer } from "../support/static-server.js";
import { createTempWorkspace } from "../support/workspace.js";

const fixturesRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "fixtures");

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

test.describe("browser harness", () => {
  test("serves a local page and records one event per click", async ({ page }) => {
    const server = await startStaticServer(fixturesRoot);
    try {
      await page.goto(`${server.url}/harness-page.html`);
      await expect(page.getByRole("heading", { name: "Harness page" })).toBeVisible();
      await expect(page.locator("#result")).toHaveText("idle");
      await page.getByRole("button", { name: "Ping" }).click();
      await expect(page.locator("#result")).toHaveText("pong");
    } finally {
      await server.dispose();
    }
  });

  test("reports a controlled product failure without leaking the owned server", async ({ page }) => {
    const server = await startStaticServer(fixturesRoot);
    let assertionFailed = false;
    try {
      await page.goto(`${server.url}/harness-page.html`);
      await expect(page.locator("#result")).toHaveText("pong", { timeout: 1000 });
    } catch {
      assertionFailed = true;
    } finally {
      await server.dispose();
    }
    expect(assertionFailed).toBe(true);

    const reuse = await startStaticServer(fixturesRoot, server.port);
    await reuse.dispose();
  });

  test("surfaces an occupied port as an environment failure", async () => {
    const port = await freePort();
    const release = await occupyPort(port);
    try {
      await expect(startStaticServer(fixturesRoot, port)).rejects.toMatchObject({ code: "EADDRINUSE" });
    } finally {
      await release();
    }
    const after = await startStaticServer(fixturesRoot, port);
    expect(after.port).toBe(port);
    await after.dispose();
  });

  test("leaves no browser process after an owned launch closes", async () => {
    const server = await chromium.launchServer();
    const pid = server.process().pid;
    expect(typeof pid).toBe("number");
    const browser = await chromium.connect(server.wsEndpoint());
    const context = await browser.newContext();
    await (await context.newPage()).goto("about:blank");
    expect(browser.isConnected()).toBe(true);
    await browser.close();
    await server.close();
    await expect.poll(() => processAlive(pid), { timeout: 5000 }).toBe(false);
  });

  test("isolates each run in its own temporary workspace", async () => {
    const first = await createTempWorkspace("harness");
    const second = await createTempWorkspace("harness");
    try {
      expect(first.root).not.toBe(second.root);
      expect(await readdir(first.root)).toEqual([]);
    } finally {
      await first.dispose();
      await second.dispose();
    }
  });
});
