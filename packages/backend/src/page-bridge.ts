import type { CDPSession, Page } from "playwright";
import type { EventSource } from "@atomy/core";
import { instrumentationSource } from "./instrumentation.js";

const WORLD = "atomy";
const BINDING = "atomyEmit";

const PAGE_CONTROLS = ["focus-strip", "pick-element", "pick-cancelled", "escape", "editing"] as const;
export type PageControl = (typeof PAGE_CONTROLS)[number];

export interface PageBridgeHandlers {
  onEvent(payload: unknown, source: EventSource): void;
  onControl(control: PageControl): void;
  onDocument(): void;
  isCurrent(page: Page): boolean;
}

interface WorldContext {
  readonly id: number;
  readonly frameId: string;
}

const bridges = new WeakMap<Page, PageBridge>();

export function bridgeFor(page: Page | null): PageBridge | undefined {
  return page === null ? undefined : bridges.get(page);
}

export class PageBridge {
  readonly #page: Page;
  readonly #session: CDPSession;
  readonly #handlers: PageBridgeHandlers;
  readonly #sessionId: string;
  readonly #contexts = new Map<number, WorldContext>();
  readonly #waiting = new Set<() => void>();
  #mainFrameId = "";

  private constructor(page: Page, session: CDPSession, sessionId: string, handlers: PageBridgeHandlers) {
    this.#page = page;
    this.#session = session;
    this.#sessionId = sessionId;
    this.#handlers = handlers;
  }

  static async attach(page: Page, sessionId: string, handlers: PageBridgeHandlers): Promise<PageBridge> {
    const session = await page.context().newCDPSession(page);
    const bridge = new PageBridge(page, session, sessionId, handlers);
    await bridge.#start();
    bridges.set(page, bridge);
    return bridge;
  }

  async #start(): Promise<void> {
    this.#session.on("Runtime.executionContextCreated", ({ context }) => {
      const frameId = (context.auxData as { frameId?: string } | undefined)?.frameId;
      if (context.name !== WORLD || frameId === undefined) return;
      this.#contexts.set(context.id, { id: context.id, frameId });
      for (const wake of this.#waiting) wake();
      this.#waiting.clear();
      if (frameId === this.#mainFrameId) this.#handlers.onDocument();
    });
    this.#session.on("Runtime.executionContextDestroyed", ({ executionContextId }) => {
      this.#contexts.delete(executionContextId);
    });
    this.#session.on("Runtime.executionContextsCleared", () => this.#contexts.clear());
    this.#session.on("Runtime.bindingCalled", ({ name, payload, executionContextId }) => {
      const context = this.#contexts.get(executionContextId);
      if (name === BINDING && context !== undefined) this.#receive(payload, context);
    });

    await this.#session.send("Page.enable");
    const { frameTree } = await this.#session.send("Page.getFrameTree");
    this.#mainFrameId = frameTree.frame.id;
    await this.#session.send("Runtime.enable");
    await this.#session.send("Runtime.addBinding", { name: BINDING, executionContextName: WORLD });
    await this.#session.send("Page.addScriptToEvaluateOnNewDocument", {
      source: instrumentationSource(this.#sessionId),
      worldName: WORLD,
    });
  }

  #receive(raw: string, context: WorldContext): void {
    let payload: unknown;
    try {
      payload = JSON.parse(raw);
    } catch {
      return;
    }
    if (typeof payload !== "object" || payload === null) return;
    const mainFrame = context.frameId === this.#mainFrameId;
    const { control, sessionId } = payload as { control?: unknown; sessionId?: unknown };
    if (control !== undefined) {
      if (mainFrame && sessionId === this.#sessionId && (PAGE_CONTROLS as readonly unknown[]).includes(control)) {
        this.#handlers.onControl(control as PageControl);
      }
      return;
    }
    this.#handlers.onEvent(payload, {
      frameUrl: this.#page.mainFrame().url(),
      mainFrame,
      current: this.#handlers.isCurrent(this.#page) && !this.#page.isClosed(),
    });
  }

  get #mainContext(): WorldContext | undefined {
    return [...this.#contexts.values()].filter((entry) => entry.frameId === this.#mainFrameId).at(-1);
  }

  async ready(timeoutMs = 3000): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    while (this.#mainContext === undefined) {
      const remaining = deadline - Date.now();
      if (remaining <= 0 || this.#page.isClosed()) return false;
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, remaining);
        this.#waiting.add(() => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
    return true;
  }

  async call<T>(name: string, ...args: readonly unknown[]): Promise<T | undefined> {
    return this.evaluate<T>(`window[${JSON.stringify(name)}]?.(...${JSON.stringify(args)})`);
  }

  async callEverywhere(name: string, ...args: readonly unknown[]): Promise<void> {
    const expression = `window[${JSON.stringify(name)}]?.(...${JSON.stringify(args)})`;
    await Promise.all([...this.#contexts.values()].map((context) => this.#evaluateIn(context, expression)));
  }

  async evaluate<T>(expression: string): Promise<T | undefined> {
    const context = this.#mainContext;
    return context === undefined ? undefined : this.#evaluateIn<T>(context, expression);
  }

  async #evaluateIn<T>(context: WorldContext, expression: string): Promise<T | undefined> {
    const reply = await this.#session
      .send("Runtime.evaluate", {
        expression,
        contextId: context.id,
        returnByValue: true,
        awaitPromise: true,
      })
      .catch(() => null);
    return reply === null || reply.exceptionDetails !== undefined ? undefined : (reply.result.value as T);
  }
}
