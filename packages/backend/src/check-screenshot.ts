import { screenshotSubject, type Step } from "@atomy/core";
import type { Locator, Page } from "playwright";
import { captureViewport, waitForStableLayout } from "./capture.js";
import { locatorFor } from "./step-execution.js";

type CheckStep = Pick<Step, "target" | "scope" | "property" | "operator" | "screenshot">;
type Placement = "shown" | "out-of-view" | "covered" | "taller-than-screen" | "larger-than-its-area";

const SETTLE_MS = 3000;

async function placementOf(element: Locator, fullPage: boolean): Promise<Placement> {
  return await element.evaluate(async (node, wholePage): Promise<Placement> => {
    const tolerance = 1;
    const labelled = (node as HTMLInputElement).labels?.[0];
    const own = node.getBoundingClientRect();
    const shown = labelled !== undefined && own.width <= 1 && own.height <= 1 ? labelled : node;

    const seen = await new Promise<IntersectionObserverEntry>((resolve) => {
      const observer = new IntersectionObserver(
        (entries) => {
          observer.disconnect();
          resolve(entries[0]!);
        },
        wholePage ? { rootMargin: "1000000px" } : {},
      );
      observer.observe(shown);
    });
    const { boundingClientRect: box, intersectionRect: visible } = seen;
    const whole =
      visible.width >= box.width - tolerance && visible.height >= box.height - tolerance && box.width > 0 && box.height > 0;

    if (!whole) {
      if (!wholePage && box.height > window.innerHeight + tolerance) return "taller-than-screen";
      for (let area = shown.parentElement; area !== null && area !== document.body; area = area.parentElement) {
        const style = getComputedStyle(area);
        const scrolls = [style.overflowX, style.overflowY].some((value) => ["auto", "scroll", "hidden", "clip"].includes(value));
        if (scrolls && (box.height > area.clientHeight + tolerance || box.width > area.clientWidth + tolerance)) {
          return "larger-than-its-area";
        }
      }
      return "out-of-view";
    }

    const left = Math.max(box.left, 0);
    const top = Math.max(box.top, 0);
    const width = Math.min(box.right, window.innerWidth) - left;
    const height = Math.min(box.bottom, window.innerHeight) - top;
    const root = shown.getRootNode() as Document | ShadowRoot;
    const covered = [
      [0.5, 0.5],
      [0.1, 0.1],
      [0.9, 0.1],
      [0.1, 0.9],
      [0.9, 0.9],
    ].filter(([across, down]) => {
      const hit = root.elementFromPoint(left + width * across!, top + height * down!);
      if (hit === null) return false;
      const label = hit.closest("label");
      return !shown.contains(hit) && !hit.contains(shown) && label?.control !== shown;
    });
    return covered.length > 2 ? "covered" : "shown";
  }, fullPage);
}

function nameOf(step: CheckStep): string {
  const name = step.target?.name ?? step.target?.label;
  return name === undefined ? "The element" : `“${name}”`;
}

function describe(placement: Placement, step: CheckStep): string | null {
  switch (placement) {
    case "shown":
      return null;
    case "covered":
      return `${nameOf(step)} is covered by something else on the page.`;
    case "taller-than-screen":
      return `${nameOf(step)} is taller than the screen. Choose Full page for this screenshot.`;
    case "larger-than-its-area":
      return `${nameOf(step)} is larger than the area it sits in, so it cannot be shown in one picture.`;
    case "out-of-view":
      return `${nameOf(step)} could not be scrolled into view.`;
  }
}

export async function bringIntoView(page: Page, step: CheckStep): Promise<string | null> {
  if (step.screenshot === undefined || screenshotSubject(step) === null) return null;
  const element = locatorFor(page, step.target, step.scope).first();
  const fullPage = step.screenshot.area === "fullPage";

  await waitForStableLayout(page, SETTLE_MS);
  if ((await placementOf(element, fullPage)) === "shown") return null;
  await element.evaluate((node) => {
    const own = node.getBoundingClientRect();
    const labelled = (node as HTMLInputElement).labels?.[0];
    const shown = labelled !== undefined && own.width <= 1 && own.height <= 1 ? labelled : node;
    shown.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
  });
  await waitForStableLayout(page, SETTLE_MS);
  return describe(await placementOf(element, fullPage), step);
}

export async function captureCheck(
  page: Page,
  step: CheckStep,
  options: { readonly path: string; readonly echoes: readonly string[] },
): Promise<void> {
  const problem = await bringIntoView(page, step);
  if (problem !== null) throw new Error(problem);
  await captureViewport(page, { ...options, fullPage: step.screenshot?.area === "fullPage" });
}
