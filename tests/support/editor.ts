import {
  AssetVault,
  BrowserService,
  FakeProtectedStore,
  EditorServer,
  RecorderSession,
  TargetController,
  WorkspaceStore,
} from "@atomy/backend";
import { resolve } from "node:path";
import type { Page } from "@playwright/test";

export interface RunningEditor {
  readonly url: string;
  readonly port: number;
  readonly token: string;
  readonly controller: TargetController;
  readonly recorder: RecorderSession;
  readonly store: WorkspaceStore;
  readonly workspaceId: string;
  readonly server: EditorServer;
  readonly browsers: BrowserService;
  readonly secrets: FakeProtectedStore;
  stop(): Promise<void>;
}

export interface StartEditorOptions {
  readonly prefillUrl?: string;
  readonly port?: number;
  /** Supply a persistent store to survive an editor restart in a test. */
  readonly store?: WorkspaceStore;
  /** BROWSER-01: supply a configured service to exercise selection and availability. */
  readonly browsers?: BrowserService;
  /** CRED-01: a stand-in protected store. It establishes mapping rules only (U-1). */
  readonly secrets?: FakeProtectedStore;
  /** STORE-02: an image vault, for tests that exchange baselines. */
  readonly assets?: AssetVault;
}

const GUI_ROOT = resolve(process.cwd(), "packages/gui/dist");

/** Starts the real editor service in-process, exactly as the CLI does. */
export async function startEditor(options: StartEditorOptions = {}): Promise<RunningEditor> {
  const recorder = new RecorderSession();
  const store = options.store ?? new WorkspaceStore(":memory:");
  const workspace = store.listWorkspaces()[0] ?? store.createWorkspace("Practice");
  const browsers =
    options.browsers ??
    new BrowserService({ settings: { authoring: "headless", replay: "headless" } });
  const secrets = options.secrets ?? new FakeProtectedStore();
  const controller = new TargetController({ navigationTimeoutMs: 5000, recorder, browsers });
  const server = new EditorServer({
    guiRoot: GUI_ROOT,
    controller,
    recorder,
    store,
    browsers,
    secrets,
    workspaceId: workspace.id,
    runHeadless: true,
    ...(options.assets === undefined ? {} : { assets: options.assets }),
    ...(options.port === undefined ? {} : { port: options.port }),
    ...(options.prefillUrl === undefined ? {} : { prefillUrl: options.prefillUrl }),
  });
  const address = await server.start();
  return {
    url: address.url,
    port: address.port,
    token: address.token,
    controller,
    recorder,
    store,
    workspaceId: workspace.id,
    server,
    browsers,
    secrets,
    async stop() {
      await server.stop();
    },
  };
}

export function editorOrigin(editor: RunningEditor): string {
  return `http://127.0.0.1:${editor.port}`;
}

/**
 * REC-03: Stop never silently turns leftover operations into a step. When any
 * remain, the analyst says what they are; this answers with one saved step.
 */
export async function stopRecording(
  page: Page,
  instruction: string,
  options: { keepValues?: boolean } = {},
): Promise<void> {
  await page.getByRole("button", { name: "Finish", exact: true }).click();
  const choices = page.getByRole("dialog", { name: "Unfinished operations" });
  if (!(await choices.isVisible().catch(() => false))) return;

  await page.locator("#stop-save-step").click();
  await page.getByRole("dialog", { name: "Save Step" }).waitFor();
  if (options.keepValues !== false) {
    // REC-02: keep the values this recording captured, as the analyst would.
    const data = page.getByRole("table", { name: "Test data in this step" });
    const boxes = data.getByRole("checkbox");
    for (let index = 0; index < (await boxes.count()); index += 1) {
      await boxes.nth(index).check();
    }
  }
  await page.locator("#step-instruction").fill(instruction);
  await page.locator("#confirm-save-step").click();
}
