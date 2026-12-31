import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { Page } from "playwright";
import { bridgeFor } from "./page-bridge.js";

export class CaptureSuppressed extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CaptureSuppressed";
  }
}

const MASKED = "[data-atomy-mask]";

async function maskPage(page: Page, echoes: readonly string[]): Promise<readonly string[]> {
  return await page.evaluate(
    (secrets) => {
      const SENSITIVE = /pass|secret|otp|token|cvv/i;

      const isSensitive = (element: Element): boolean => {
        const input = element as HTMLInputElement;
        if (input.type === "password") return true;
        const hints = `${input.name ?? ""} ${element.id} ${element.getAttribute("aria-label") ?? ""}`;
        return SENSITIVE.test(hints);
      };

      // --- masks: credential controls and any visible echo of the session account ---
      // OPS-01. Each one is marked so it can be masked by locator without needing an
      // id; the marker carries no styling and is removed after the capture.
      const unmaskedSensitive: string[] = [];
      const mark = (node: Element): void => {
        node.setAttribute("data-atomy-mask", "");
      };

      for (const node of document.querySelectorAll("input, textarea")) {
        if (isSensitive(node)) mark(node);
      }
      for (const secret of secrets) {
        if (secret === "") continue;
        let masked = false;
        let shown = false;
        for (const node of document.querySelectorAll("body *")) {
          if (!(node.textContent ?? "").includes(secret)) continue;
          shown = true;
          // CRED-02 / MVP-12: only a leaf can be masked by locator without hiding
          // unrelated content with it. A value echoed into an element that has
          // children of its own cannot be masked, and suppresses the capture.
          if (node.children.length > 0) continue;
          mark(node);
          masked = true;
        }
        // An input holding the value is already masked as a credential control.
        for (const node of document.querySelectorAll("input, textarea")) {
          if ((node as HTMLInputElement).value === secret) masked = true;
        }
        if (shown && !masked) unmaskedSensitive.push("a saved value shown on this page");
      }
      return [...new Set(unmaskedSensitive)];
    },
    echoes,
  );
}

/** Wait until layout stops moving, bounded, so a capture is not taken mid-animation. */
export async function waitForStableLayout(page: Page, budgetMs: number): Promise<void> {
  await page.evaluate(() => document.fonts?.ready).catch(() => undefined);
  const deadline = Date.now() + budgetMs;
  let previous = "";
  let stableSince = Date.now();
  while (Date.now() < deadline) {
    const signature = await page.evaluate(() => {
      const body = document.body.getBoundingClientRect();
      return `${body.width}x${body.height}@${window.scrollX},${window.scrollY}`;
    });
    if (signature !== previous) {
      previous = signature;
      stableSince = Date.now();
    } else if (Date.now() - stableSince >= 200) {
      return;
    }
    await page.waitForTimeout(50);
  }
}

export interface CaptureOptions {
  readonly path: string;
  readonly echoes: readonly string[];
  readonly timeoutMs?: number;
  /** SHOT-02: the whole document rather than the viewport. */
  readonly fullPage?: boolean;
}

/**
 * SHOT-01: capture the masked viewport once, without moving the page.
 *
 * OPS-01: if a required mask cannot be applied the capture is suppressed rather than
 * written, so an unsafe image never reaches the run.
 */
export async function captureViewport(page: Page, options: CaptureOptions): Promise<void> {
  const budget = options.timeoutMs ?? 10_000;

  const recorder = bridgeFor(page);
  await recorder?.call("__atomyChromeVisible", false);
  try {
    await captureConcealed(page, options, budget);
  } finally {
    await recorder?.call("__atomyChromeVisible", true);
  }
}

async function captureConcealed(page: Page, options: CaptureOptions, budget: number): Promise<void> {
  await waitForStableLayout(page, Math.min(budget, 3000));

  const before = await page.evaluate(() => ({ x: window.scrollX, y: window.scrollY }));
  const unmasked = await maskPage(page, options.echoes);

  if (unmasked.length > 0) {
    throw new CaptureSuppressed(`${unmasked.join(", ")} could not be hidden from the picture.`);
  }

  let image: Buffer;
  try {
    image = await page.screenshot({
      mask: [page.locator(MASKED)],
      animations: "disabled",
      scale: "css",
      ...(options.fullPage === true ? { fullPage: true } : {}),
    });
  } finally {
    await page
      .evaluate(() => {
        for (const node of document.querySelectorAll("[data-atomy-mask]")) {
          node.removeAttribute("data-atomy-mask");
        }
      })
      .catch(() => undefined);
  }

  const after = await page.evaluate(() => ({ x: window.scrollX, y: window.scrollY }));
  if (after.x !== before.x || after.y !== before.y) {
    throw new CaptureSuppressed("the page moved while the picture was taken.");
  }

  await mkdir(dirname(options.path), { recursive: true });
  await writeFile(options.path, image);
}
