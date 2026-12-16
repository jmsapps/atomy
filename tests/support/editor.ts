import { EditorServer, RecorderSession, TargetController, WorkspaceStore } from "@atomy/backend";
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
  stop(): Promise<void>;
}

export interface StartEditorOptions {
  readonly prefillUrl?: string;
  readonly port?: number;
  /** Supply a persistent store to survive an editor restart in a test. */
  readonly store?: WorkspaceStore;
}

const GUI_ROOT = resolve(process.cwd(), "packages/gui/dist");

/** Starts the real editor service in-process, exactly as the CLI does. */
export async function startEditor(options: StartEditorOptions = {}): Promise<RunningEditor> {
  const recorder = new RecorderSession();
  const store = options.store ?? new WorkspaceStore(":memory:");
  const workspace = store.listWorkspaces()[0] ?? store.createWorkspace("Practice");
  const controller = new TargetController({ headless: true, navigationTimeoutMs: 5000, recorder });
  const server = new EditorServer({
    guiRoot: GUI_ROOT,
    controller,
    recorder,
    store,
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
    async stop() {
      await server.stop();
    },
  };
}

export function editorOrigin(editor: RunningEditor): string {
  return `http://127.0.0.1:${editor.port}`;
}
