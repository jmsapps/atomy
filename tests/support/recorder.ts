import { BrowserService, RecorderSession, TargetController } from "@atomy/backend";
import type { Page } from "playwright";
import { RecorderPanel } from "./recorder-panel.js";
import { openEnvironmentAt } from "./environments.js";

export interface RecorderHarness {
  readonly controller: TargetController;
  readonly session: RecorderSession;
  readonly page: Page;
  readonly panel: RecorderPanel;
  stop(): Promise<void>;
}

/** Opens a target with the recorder attached, exactly as the editor does. */
export async function openRecorderTarget(url: string, sites: readonly string[] = []): Promise<RecorderHarness> {
  const session = new RecorderSession();
  const controller = new TargetController({
    browsers: new BrowserService({ settings: { authoring: "headless", replay: "headless" } }),
    navigationTimeoutMs: 10_000,
    recorder: session,
  });
  await openEnvironmentAt(controller, url, sites);
  const page = controller.page;
  if (page === null) throw new Error("the target did not open");
  return {
    controller,
    session,
    page,
    panel: new RecorderPanel(controller),
    async stop() {
      await controller.dispose();
    },
  };
}

/** The authored steps, without the seeded REC-05 start navigation. */
export function capturedSummaries(session: RecorderSession): readonly string[] {
  return stepSummaries(session).filter((entry, index) => !(index === 0 && entry.startsWith("goto")));
}

export function stepSummaries(session: RecorderSession): readonly string[] {
  return session.steps().map((entry) => {
    const step = entry.step;
    const target = step.target?.name ?? step.target?.label ?? "";
    return [step.action ?? step.kind, target, step.value ?? ""].filter((part) => part !== "").join(" ");
  });
}
