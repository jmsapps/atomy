import {
  AssetVault,
  BrowserService,
  FakeProtectedStore,
  EditorServer,
  RecorderSession,
  TargetController,
  WorkspaceStore,
  type ProtectedStore,
} from "@atomy/backend";
import { resolve } from "node:path";
import type { Page } from "@playwright/test";
import { RecorderPanel } from "./recorder-panel.js";

export interface RunningEditor {
  readonly url: string;
  readonly port: number;
  readonly token: string;
  readonly cookie: string;
  readonly controller: TargetController;
  readonly recorder: RecorderSession;
  readonly panel: RecorderPanel;
  readonly store: WorkspaceStore;
  readonly workspaceId: string;
  readonly server: EditorServer;
  readonly browsers: BrowserService;
  readonly secrets: FakeProtectedStore;
  stop(): Promise<void>;
}

export interface StartEditorOptions {
  readonly prefillUrl?: string;
  readonly openManager?: (url: string) => void;
  readonly openFolder?: (folder: string) => Promise<void>;
  readonly port?: number;
  /** Supply a persistent store to survive an editor restart in a test. */
  readonly store?: WorkspaceStore;
  /** BROWSER-01: supply a configured service to exercise selection and availability. */
  readonly browsers?: BrowserService;
  /** CRED-01: a stand-in protected store. It establishes mapping rules only (U-1). */
  readonly secrets?: FakeProtectedStore;
  readonly vault?: ProtectedStore;
  /** STORE-02: an image vault, for tests that exchange baselines. */
  readonly assets?: AssetVault;
  readonly recorderExtension?: string;
  readonly noProject?: boolean;
  readonly reportsRoot?: string;
}

const GUI_ROOT = resolve(process.cwd(), "packages/gui/dist");

/** Starts the real editor service in-process, exactly as the CLI does. */
export async function startEditor(options: StartEditorOptions = {}): Promise<RunningEditor> {
  const recorder = new RecorderSession();
  const store = options.store ?? new WorkspaceStore(":memory:");
  const workspace = options.noProject === true ? undefined : store.listWorkspaces()[0] ?? store.createWorkspace("Practice");
  const browsers =
    options.browsers ??
    new BrowserService({ settings: { authoring: "headless", replay: "headless" } });
  const secrets = options.secrets ?? new FakeProtectedStore();
  const controller = new TargetController({
    navigationTimeoutMs: 5000,
    recorder,
    browsers,
    ...(options.recorderExtension === undefined ? {} : { recorderExtension: options.recorderExtension }),
  });
  const server = new EditorServer({
    guiRoot: GUI_ROOT,
    controller,
    recorder,
    store,
    browsers,
    secrets: options.vault ?? secrets,
    ...(workspace === undefined ? {} : { workspaceId: workspace.id }),
    runHeadless: true,
    ...(options.openManager === undefined ? {} : { openManager: options.openManager }),
    ...(options.openFolder === undefined ? {} : { openFolder: options.openFolder }),
    ...(options.assets === undefined ? {} : { assets: options.assets }),
    ...(options.reportsRoot === undefined ? {} : { reportsRoot: options.reportsRoot }),
    ...(options.port === undefined ? {} : { port: options.port }),
    ...(options.prefillUrl === undefined ? {} : { prefillUrl: options.prefillUrl }),
  });
  const address = await server.start();
  return {
    url: address.url,
    port: address.port,
    token: address.token,
    cookie: sessionCookie(address.port, address.token),
    controller,
    recorder,
    panel: new RecorderPanel(controller),
    store,
    workspaceId: workspace?.id ?? "",
    server,
    browsers,
    secrets,
    async stop() {
      await server.stop();
    },
  };
}

export function sessionCookie(port: number, token: string): string {
  return `atomy_session_${port}=${token}`;
}

export function editorOrigin(editor: RunningEditor): string {
  return `http://127.0.0.1:${editor.port}`;
}

export interface StepAnswers {
  readonly instruction?: string;
  readonly expected?: string;
  readonly block?: { readonly name: string };
}

export async function reviewStep(editor: RunningEditor, answers: StepAnswers = {}): Promise<void> {
  const { panel } = editor;
  await panel.waitForScreen("step");
  if (answers.instruction !== undefined) await panel.fill("Instruction", answers.instruction);
  if (answers.expected !== undefined) await panel.fill("Expected result", answers.expected);
  if (answers.block !== undefined) {
    await panel.check("Save as Block");
    await panel.fill("Block name", answers.block.name);
  }
  await panel.click("Save Step");
}

export async function saveStep(editor: RunningEditor, answers: StepAnswers = {}): Promise<void> {
  await editor.panel.press("Save Step");
  await reviewStep(editor, answers);
}

export async function stopRecording(
  editor: RunningEditor,
  _page: Page,
  instruction: string,
): Promise<void> {
  const { panel } = editor;
  await panel.press("Stop");
  if (panel.screen !== "unfinished") return;
  await panel.click("Save Step");
  await reviewStep(editor, { instruction });
}

export async function publishCase(editor: RunningEditor, name: string, tcid: string, newGroup?: string): Promise<void> {
  const { panel } = editor;
  await panel.waitForTitle("Review and save");
  await panel.fill("Case name", name);
  await panel.fill("Case ID", tcid);
  if (newGroup !== undefined) {
    await panel.choose("Group", "New group");
    await panel.fill("New group", newGroup);
  }
  await panel.click("Save");
  await panel.waitForText(`${name} · v1 saved`, "toast");
}
