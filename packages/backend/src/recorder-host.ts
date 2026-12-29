import type { RecorderControl, RecorderView } from "@atomy/core";
import { parseRecorderControl } from "@atomy/core";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { BrowserContext, CDPSession } from "playwright";

const BINDING = "atomySend";

export type SurfaceName = "strip" | "toast" | "panel";

interface TargetInfo {
  readonly targetId: string;
  readonly type: string;
  readonly url: string;
}

interface Reply {
  readonly result?: Record<string, unknown>;
  readonly error?: { readonly message: string };
}

export class SurfaceUnavailableError extends Error {
  constructor(detail: string) {
    super(detail);
    this.name = "SurfaceUnavailableError";
  }
}

export function resolveRecorderExtension(from = dirname(fileURLToPath(import.meta.url))): string {
  const candidates = [
    join(from, "..", "gui", "recorder-extension"),
    resolve(from, "..", "..", "gui", "dist", "recorder-extension"),
  ];
  return candidates.find((candidate) => existsSync(join(candidate, "manifest.json"))) ?? candidates[0]!;
}

class Surface {
  readonly name: SurfaceName;
  readonly targetId: string;
  readonly #session: CDPSession;
  readonly #sessionId: string;
  readonly #replies = new Map<number, (reply: Reply) => void>();
  readonly #listener: (event: { sessionId: string; message: string }) => void;
  #next = 0;
  #closed = false;

  constructor(
    name: SurfaceName,
    targetId: string,
    session: CDPSession,
    sessionId: string,
    onMessage: (payload: string) => void,
  ) {
    this.name = name;
    this.targetId = targetId;
    this.#session = session;
    this.#sessionId = sessionId;
    this.#listener = (event) => {
      if (event.sessionId !== sessionId) return;
      const message = JSON.parse(event.message) as {
        id?: number;
        method?: string;
        params?: { name?: string; payload?: string };
      } & Reply;
      if (message.id !== undefined) {
        this.#replies.get(message.id)?.(message);
        this.#replies.delete(message.id);
      } else if (message.method === "Runtime.bindingCalled" && message.params?.name === BINDING) {
        onMessage(message.params.payload ?? "");
      }
    };
    session.on("Target.receivedMessageFromTarget", this.#listener);
  }

  async send(method: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    if (this.#closed) throw new SurfaceUnavailableError("That recorder control has closed.");
    this.#next += 1;
    const id = this.#next;
    const reply = new Promise<Reply>((settle) => this.#replies.set(id, settle));
    await this.#session.send("Target.sendMessageToTarget", {
      sessionId: this.#sessionId,
      message: JSON.stringify({ id, method, params }),
    });
    const answered = await reply;
    if (answered.error !== undefined) throw new SurfaceUnavailableError(answered.error.message);
    return answered.result ?? {};
  }

  async evaluate<T>(expression: string, userGesture = false): Promise<T> {
    const answer = (await this.send("Runtime.evaluate", {
      expression,
      userGesture,
      awaitPromise: true,
      returnByValue: true,
    })) as { result?: { value?: T }; exceptionDetails?: { exception?: { description?: string }; text: string } };
    if (answer.exceptionDetails !== undefined) {
      throw new SurfaceUnavailableError(
        answer.exceptionDetails.exception?.description ?? answer.exceptionDetails.text,
      );
    }
    return answer.result?.value as T;
  }

  close(): void {
    this.#closed = true;
    this.#session.off("Target.receivedMessageFromTarget", this.#listener);
    for (const settle of this.#replies.values()) settle({ error: { message: "The recorder control closed." } });
    this.#replies.clear();
  }
}

export interface RecorderHostHandlers {
  onControl(surface: SurfaceName, control: RecorderControl): void;
  onPanelClosed(): void;
}

export class RecorderHost {
  readonly #session: CDPSession;
  readonly #installed: string;
  readonly #origin: string;
  readonly #nonce = randomUUID();
  readonly #handlers: RecorderHostHandlers;
  readonly #surfaces = new Map<SurfaceName, Surface>();
  readonly #attaching = new Set<string>();
  readonly #waiting = new Set<() => void>();
  readonly #latest = new Map<SurfaceName, RecorderView>();
  #disposed = false;

  private constructor(session: CDPSession, installed: string, extensionId: string, handlers: RecorderHostHandlers) {
    this.#session = session;
    this.#installed = installed;
    this.#origin = `chrome-extension://${extensionId}`;
    this.#handlers = handlers;
  }

  static async start(
    context: BrowserContext,
    extensionRoot: string,
    handlers: RecorderHostHandlers,
  ): Promise<RecorderHost> {
    const browser = context.browser();
    if (browser === null) throw new SurfaceUnavailableError("The browser window closed.");
    if (!existsSync(join(extensionRoot, "manifest.json"))) {
      throw new SurfaceUnavailableError("The recorder panel files are missing from this installation.");
    }
    const installed = await mkdtemp(join(tmpdir(), "atomy-panel-"));
    try {
      await cp(extensionRoot, installed, { recursive: true });
      const session = await browser.newBrowserCDPSession();
      const loaded = (await session.send("Extensions.loadUnpacked" as never, { path: installed } as never)) as {
        id: string;
      };
      const host = new RecorderHost(session, installed, loaded.id, handlers);
      await host.#watch();
      return host;
    } catch (cause) {
      await rm(installed, { recursive: true, force: true });
      throw cause;
    }
  }

  get stripUrl(): string {
    return `${this.#origin}/strip.html#nonce=${this.#nonce}`;
  }

  get panelOpen(): boolean {
    return this.#surfaces.has("panel");
  }

  has(name: SurfaceName): boolean {
    return this.#surfaces.has(name);
  }

  async #watch(): Promise<void> {
    const seen = ({ targetInfo }: { targetInfo: TargetInfo }): void => {
      void this.#consider(targetInfo).catch(() => undefined);
    };
    this.#session.on("Target.targetCreated", seen);
    this.#session.on("Target.targetInfoChanged", seen);
    this.#session.on("Target.targetDestroyed", ({ targetId }) => this.#drop(targetId));
    this.#session.on("Target.targetCrashed", ({ targetId }) => this.#drop(targetId));
    await this.#session.send("Target.setDiscoverTargets", { discover: true });
  }

  #nameOf(info: TargetInfo): SurfaceName | null {
    if (info.url.startsWith(`${this.#origin}/panel.html`)) return "panel";
    if (info.type !== "iframe" || !info.url.startsWith(`${this.stripUrl}&surface=`)) return null;
    return info.url.endsWith("=toast") ? "toast" : "strip";
  }

  async #consider(info: TargetInfo): Promise<void> {
    const name = this.#nameOf(info);
    if (name === null || this.#attaching.has(info.targetId)) return;
    this.#attaching.add(info.targetId);
    const { sessionId } = await this.#session.send("Target.attachToTarget", {
      targetId: info.targetId,
      flatten: false,
    });
    const surface = new Surface(name, info.targetId, this.#session, sessionId, (payload) => {
      if (this.#surfaces.get(name) !== surface) return;
      const control = parseRecorderControl(payload);
      if (control === null) return;
      if (control.type === "ready") void this.#deliver(name);
      this.#handlers.onControl(name, control);
    });
    this.#surfaces.get(name)?.close();
    this.#surfaces.set(name, surface);
    try {
      await surface.send("Runtime.enable");
      await surface.send("Runtime.addBinding", { name: BINDING });
      await surface.evaluate("window.atomyConnect?.()");
    } catch {
      this.#drop(info.targetId);
      return;
    }
    for (const wake of this.#waiting) wake();
    this.#waiting.clear();
  }

  #drop(targetId: string): void {
    this.#attaching.delete(targetId);
    for (const [name, surface] of this.#surfaces) {
      if (surface.targetId !== targetId) continue;
      surface.close();
      this.#surfaces.delete(name);
      for (const wake of this.#waiting) wake();
      this.#waiting.clear();
      if (name === "panel" && !this.#disposed) this.#handlers.onPanelClosed();
    }
  }

  async #until(met: () => boolean, timeoutMs: number): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    while (!met()) {
      const remaining = deadline - Date.now();
      if (remaining <= 0 || this.#disposed) return met();
      await new Promise<void>((wake) => {
        const timer = setTimeout(wake, remaining);
        this.#waiting.add(() => {
          clearTimeout(timer);
          wake();
        });
      });
    }
    return true;
  }

  async waitFor(name: SurfaceName, timeoutMs = 4000): Promise<boolean> {
    return this.#until(() => this.#surfaces.has(name), timeoutMs);
  }

  show(view: RecorderView): void {
    this.#latest.set(view.surface, view);
    void this.#deliver(view.surface);
  }

  async #deliver(name: SurfaceName): Promise<void> {
    const view = this.#latest.get(name);
    const surface = this.#surfaces.get(name);
    if (view === undefined || surface === undefined) return;
    await surface.evaluate(`window.atomyReceive?.(${JSON.stringify(view)})`).catch(() => undefined);
  }

  async openPanel(): Promise<void> {
    if (this.panelOpen) return;
    if (!(await this.waitFor("strip"))) {
      throw new SurfaceUnavailableError("The recorder controls did not load on this page. Reload the page and try again.");
    }
    const strip = this.#surfaces.get("strip")!;
    try {
      await strip.evaluate(
        "chrome.windows.getCurrent().then((entry) => chrome.sidePanel.open({ windowId: entry.id }))",
        true,
      );
    } catch (cause) {
      const replacedByNavigation = this.#surfaces.get("strip") !== strip;
      if (!replacedByNavigation) throw cause;
      return this.openPanel();
    }
    if (!(await this.waitFor("panel"))) {
      throw new SurfaceUnavailableError("The recorder panel did not open. Try again, or choose Open browser in Atomy.");
    }
  }

  async closePanel(): Promise<void> {
    const panel = this.#surfaces.get("panel");
    if (panel === undefined) return;
    await panel.evaluate("window.close()").catch(() => undefined);
    await this.#until(() => !this.#surfaces.has("panel"), 2000);
  }

  async evaluate<T>(name: SurfaceName, expression: string): Promise<T> {
    if (!(await this.waitFor(name))) throw new SurfaceUnavailableError(`The recorder ${name} is not open.`);
    return this.#surfaces.get(name)!.evaluate<T>(expression);
  }

  async command(name: SurfaceName, method: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    if (!(await this.waitFor(name))) throw new SurfaceUnavailableError(`The recorder ${name} is not open.`);
    return this.#surfaces.get(name)!.send(method, params);
  }

  async dispose(): Promise<void> {
    this.#disposed = true;
    for (const surface of this.#surfaces.values()) surface.close();
    this.#surfaces.clear();
    for (const wake of this.#waiting) wake();
    this.#waiting.clear();
    await rm(this.#installed, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => undefined);
  }
}
