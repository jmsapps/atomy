import {
  BrowserService,
  FakeProtectedStore,
  EditorServer,
  RecorderSession,
  TargetController,
  WorkspaceStore,
} from "@atomy/backend";
import { resolve } from "node:path";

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
