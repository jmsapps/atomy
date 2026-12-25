import { MAX_LANDMARKS, type Landmark, type Rect, type StepTarget } from "@atomy/core";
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

export interface PageSurvey {
  readonly viewport: { width: number; height: number };
  readonly scroll: { x: number; y: number };
  readonly landmarks: readonly Landmark[];
  readonly maskSelectors: readonly string[];
  readonly unmaskedSensitive: readonly string[];
}

/**
 * SHOT-01: collect up to 20 distinct, uniquely locatable visible landmarks from one
 * stable frame, and every control that must be masked. Hidden, masked, sensitive and
 * volatile content is excluded, and fixed or sticky elements are marked so they can
 * never establish a scroll position.
 */
export async function surveyPage(page: Page, echoes: readonly string[]): Promise<PageSurvey> {
  return (await page.evaluate(
    ({ limit, secrets }) => {
      const SELECTOR = "h1, h2, h3, h4, [role=heading], button, a[href], label, th, [data-testid]";
      const SENSITIVE = /pass|secret|otp|token|cvv/i;

      const roleOf = (element: Element): string => {
        const explicit = element.getAttribute("role");
        if (explicit !== null && explicit !== "") return explicit;
        if (/^H[1-6]$/.test(element.tagName)) return "heading";
        if (element.tagName === "BUTTON") return "button";
        if (element.tagName === "A") return "link";
        if (element.tagName === "TH") return "columnheader";
        return element.tagName.toLowerCase();
      };

      const nameOf = (element: Element): string => {
        const aria = element.getAttribute("aria-label");
        if (aria !== null && aria !== "") return aria.trim();
        return (element.textContent ?? "").trim();
      };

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
      let marked = 0;

      const mark = (node: Element): void => {
        node.setAttribute("data-atomy-mask", "");
        marked += 1;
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
      const maskSelectors = marked > 0 ? ["[data-atomy-mask]"] : [];

      // --- scroll ancestors -------------------------------------------------------
      const scrollAncestors = (element: Element): Element[] => {
        const found: Element[] = [];
        let parent = element.parentElement;
        while (parent !== null && parent !== document.body) {
          const style = getComputedStyle(parent);
          const scrollable = ["auto", "scroll", "overlay"].includes(style.overflowY);
          if (scrollable && parent.scrollHeight > parent.clientHeight) found.push(parent);
          parent = parent.parentElement;
        }
        return found;
      };

      const containerTarget = (element: Element): { role: string; name: string } => ({
        role: element.getAttribute("role") ?? (element.tagName === "SECTION" ? "region" : "generic"),
        name: element.getAttribute("aria-label") ?? "",
      });

      const containerSelector = (element: Element): string => {
        const label = element.getAttribute("aria-label");
        if (label !== null && label !== "") return `[aria-label="${label}"]`;
        if (element.id !== "") return `#${CSS.escape(element.id)}`;
        return "";
      };

      const isFixed = (element: Element): boolean => {
        let node: Element | null = element;
        while (node !== null && node !== document.documentElement) {
          const position = getComputedStyle(node).position;
          if (position === "fixed" || position === "sticky") return true;
          node = node.parentElement;
        }
        return false;
      };

      const viewport = { width: window.innerWidth, height: window.innerHeight };
      const seen = new Map<string, number>();
      const landmarks: unknown[] = [];

      for (const element of document.querySelectorAll(SELECTOR)) {
        if (landmarks.length >= limit) break;
        if (element.closest("[data-atomy-highlight]") !== null) continue;
        if (isSensitive(element)) continue;

        const name = nameOf(element);
        if (name === "" || name.length > 120) continue;
        if (secrets.some((secret) => secret !== "" && name.includes(secret))) continue;

        const role = roleOf(element);
        const key = `${role}|${name}`;
        seen.set(key, (seen.get(key) ?? 0) + 1);

        const box = element.getBoundingClientRect();
        if (box.width === 0 || box.height === 0) continue;
        // Only content inside the current viewport was actually captured.
        const visible = box.bottom > 0 && box.right > 0 && box.top < viewport.height && box.left < viewport.width;
        if (!visible) continue;

        const fullyVisible =
          box.top >= 0 && box.left >= 0 && box.bottom <= viewport.height && box.right <= viewport.width;

        landmarks.push({
          target: { role, name },
          bounds: { x: box.x, y: box.y, width: box.width, height: box.height },
          visibility: fullyVisible ? "full" : "partial",
          containers: scrollAncestors(element).map((container) => {
            const containerBox = container.getBoundingClientRect();
            return {
              target: containerTarget(container),
              selector: containerSelector(container),
              // Container-relative placement: where it sat inside that scroller's
              // frame. The scroll offset is deliberately not folded in, so replay
              // computes a delta rather than replaying an offset (SHOT-03).
              bounds: {
                x: box.x - containerBox.x,
                y: box.y - containerBox.y,
                width: box.width,
                height: box.height,
              },
            };
          }),
          fixed: isFixed(element),
          required: false,
          removed: false,
        });
      }

      // REC-02: a landmark must be uniquely locatable to be usable.
      const unique = landmarks.filter((entry) => {
        const landmark = entry as { target: { role: string; name: string } };
        return seen.get(`${landmark.target.role}|${landmark.target.name}`) === 1;
      });

      return {
        viewport,
        scroll: { x: window.scrollX, y: window.scrollY },
        landmarks: unique,
        maskSelectors: [...new Set(maskSelectors)],
        unmaskedSensitive: [...new Set(unmaskedSensitive)],
      };
    },
    { limit: MAX_LANDMARKS, secrets: echoes },
  )) as PageSurvey;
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

export interface CaptureResult {
  readonly path: string;
  readonly survey: PageSurvey;
  readonly bytes: number;
}

export interface CaptureOptions {
  readonly path: string;
  readonly echoes: readonly string[];
  readonly timeoutMs?: number;
  /** Extra targets that must be masked; a missing one suppresses the capture. */
  readonly requiredMasks?: readonly StepTarget[];
  /** SHOT-02: an element or region crop, in page coordinates. */
  readonly clip?: { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
  /** SHOT-02: the whole document rather than the viewport. */
  readonly fullPage?: boolean;
}

/**
 * SHOT-01: capture the masked viewport once, without moving the page.
 *
 * OPS-01: if a required mask cannot be applied the capture is suppressed rather than
 * written, so an unsafe image never reaches the run.
 */
export async function captureViewport(page: Page, options: CaptureOptions): Promise<CaptureResult> {
  const budget = options.timeoutMs ?? 10_000;

  const recorder = bridgeFor(page);
  await recorder?.call("__atomyChromeVisible", false);
  try {
    return await captureConcealed(page, options, budget);
  } finally {
    await recorder?.call("__atomyChromeVisible", true);
  }
}

async function captureConcealed(page: Page, options: CaptureOptions, budget: number): Promise<CaptureResult> {
  await waitForStableLayout(page, Math.min(budget, 3000));

  const before = await page.evaluate(() => ({ x: window.scrollX, y: window.scrollY }));
  const survey = await surveyPage(page, options.echoes);

  if (survey.unmaskedSensitive.length > 0) {
    throw new CaptureSuppressed(
      `Capture suppressed: ${survey.unmaskedSensitive.join(", ")} could not be masked.`,
    );
  }

  for (const target of options.requiredMasks ?? []) {
    const name = target.name ?? target.label ?? "";
    const locator = page.getByText(name, { exact: true });
    if ((await locator.count()) === 0) {
      throw new CaptureSuppressed(`Capture suppressed: the mask “${name}” was not found.`);
    }
  }

  const masks = survey.maskSelectors.map((selector) => page.locator(selector));
  let image: Buffer;
  try {
    image = await page.screenshot({
      mask: masks,
      animations: "disabled",
      scale: "css",
      ...(options.fullPage === true ? { fullPage: true } : {}),
      ...(options.clip === undefined ? {} : { clip: options.clip, fullPage: true }),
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
    throw new CaptureSuppressed("Capture suppressed: the page moved while it was captured.");
  }

  await mkdir(dirname(options.path), { recursive: true });
  await writeFile(options.path, image);
  return { path: options.path, survey, bytes: image.byteLength };
}
