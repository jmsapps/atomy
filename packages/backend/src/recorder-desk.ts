import {
  nextCaseId,
  nextName,
  operationCounts,
  screenshotCaption,
  suggestCaseId,
  suggestedExpectation,
  type BlockInput,
  type Choice,
  type ConnectionAnswer,
  type CredentialRole,
  type CredentialScreen,
  type DockEdge,
  type InsertScreen,
  type NewStep,
  type OperationView,
  type PanelScreen,
  type PanelView,
  type PickModifier,
  type RecorderActivity,
  type RecorderControl,
  type RecorderEvent,
  type RecoverableView,
  type RecordingKind,
  type ReviewScreen,
  type SerializedTarget,
  type StepSummaryView,
  type StepTarget,
  type StripView,
  type ToastContent,
  type ValueRequest,
} from "@atomy/core";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { Locator, Page } from "playwright";
import { bridgeFor, type PageControl } from "./page-bridge.js";
import {
  checkProblem,
  checkScope,
  checkScreen,
  checkStep,
  checkTimeout,
  chooseProperty,
  openCheck,
  openStep,
  operationView,
  stepScreen,
  type CheckForm,
  type StepForm,
} from "./recorder-forms.js";
import type { RecorderHost, SurfaceName } from "./recorder-host.js";
import type { RecorderSession, RecordingCheckpoint } from "./recorder-session.js";
import type { VaultStatus } from "./secret-store.js";
import { locatorFor } from "./step-execution.js";

export interface BlockOption {
  readonly uuid: string;
  readonly name: string;
  readonly steps: number;
  readonly inputs: readonly BlockInput[];
}

export interface RecordingPublication {
  readonly kind: RecordingKind;
  readonly name: string;
  readonly tcid: string;
  readonly groupId: string | null;
  readonly newGroupName: string;
}

export interface PublishedRecording {
  readonly uuid: string;
  readonly number: number;
  readonly blocks: readonly string[];
}

export interface SavedValueDetails {
  readonly role: CredentialRole;
  readonly site: string;
  readonly field: string;
  readonly localName: string;
  readonly value: string;
  readonly referenceId?: string;
}

export interface NeededValue {
  readonly referenceId: string;
  readonly role: CredentialRole;
  readonly site: string;
  readonly field: string;
}

export interface RecorderServices {
  blocks(): readonly BlockOption[];
  blockNames(): readonly string[];
  caseIds(): readonly string[];
  groups(): readonly { readonly id: string; readonly name: string }[];
  projectName(): string;
  savedValues(site: string, role?: CredentialRole): readonly Choice[];
  otherValues(site: string, role?: CredentialRole): readonly Choice[];
  connectValue(valueId: string, use: Omit<NeededValue, "referenceId"> & { readonly referenceId?: string }): string;
  savedName(referenceId: string): string | null;
  vault(): Promise<VaultStatus>;
  unlockVault(): Promise<VaultStatus>;
  saveValue(details: SavedValueDetails): Promise<string>;
  fillValue(referenceId: string, site: string): Promise<void>;
  neededValues(uuid: string, bindings: Readonly<Record<string, string>>): Promise<readonly NeededValue[]>;
  insertBlock(uuid: string, bindings: Readonly<Record<string, string>>): Promise<void>;
  checkpoint(): void;
  recordings(): readonly RecoverableView[];
  readRecording(id: string): RecordingCheckpoint | null;
  discardRecording(id: string): void;
  publish(publication: RecordingPublication): PublishedRecording;
  viewCase?: (uuid: string) => "shown" | "opened";
}

export interface ValueReview {
  readonly note: string;
  readonly needsVault: boolean;
  requests(): readonly ValueRequest[];
  connect(answers: readonly ConnectionAnswer[]): Promise<void>;
}

const OTHER_VALUE = "value:";

const NO_VAULT: VaultStatus = { state: "unsupported", reason: "Saved values are not available here." };

const NO_SERVICES: RecorderServices = {
  blocks: () => [],
  blockNames: () => [],
  caseIds: () => [],
  groups: () => [],
  projectName: () => "",
  savedValues: () => [],
  otherValues: () => [],
  connectValue: () => {
    throw new Error("Saved values are not available here.");
  },
  savedName: () => null,
  vault: () => Promise.resolve(NO_VAULT),
  unlockVault: () => Promise.resolve(NO_VAULT),
  saveValue: () => Promise.reject(new Error("Saved values are not available here.")),
  fillValue: () => Promise.reject(new Error("Saved values are not available here.")),
  neededValues: () => Promise.resolve([]),
  insertBlock: () => Promise.reject(new Error("Blocks are not available.")),
  checkpoint: () => undefined,
  recordings: () => [],
  readRecording: () => null,
  discardRecording: () => undefined,
  publish: () => {
    throw new Error("This recording cannot be saved here.");
  },
};

interface InsertForm {
  query: string;
  selected: string | null;
  readonly bindings: Map<string, string>;
}

interface ValueForm {
  readonly origin:
    | { readonly kind: "field"; readonly event: RecorderEvent }
    | { readonly kind: "typed"; readonly key: number }
    | { readonly kind: "needed"; readonly referenceId: string; readonly blockName: string; readonly insert: InsertForm };
  readonly returnTo: Work | null;
  readonly field: string;
  readonly site: string;
  readonly role: CredentialRole;
  readonly name: string;
  readonly typed: string;
  mode: "use" | "create";
  vault: VaultStatus;
  busy: boolean;
}

interface ConnectForm {
  readonly review: ValueReview;
  vault: VaultStatus;
  busy: boolean;
  settle(confirmed: boolean): void;
}

interface ReviewForm {
  name: string;
  tcid: string | null;
  group: string;
  newGroup: string;
  saving: boolean;
  confirmingDiscard: boolean;
}

interface SetupInProgress {
  readonly cancellation: AbortController;
  readonly finished: Promise<void>;
  finish(): void;
}

type Work =
  | { readonly id: "timeline"; confirmingCancel: boolean }
  | { readonly id: "check"; readonly form: CheckForm }
  | { readonly id: "insert"; readonly form: InsertForm }
  | { readonly id: "stopped" }
  | { readonly id: "preparing"; readonly label: string }
  | { readonly id: "credential"; readonly form: ValueForm }
  | { readonly id: "connect"; readonly form: ConnectForm }
  | { readonly id: "step"; readonly form: StepForm; readonly returnTo: "review" | "timeline" | null }
  | { readonly id: "unfinished" }
  | { readonly id: "empty" }
  | { readonly id: "review"; readonly form: ReviewForm };

export type RecordingDestination = "browser" | "draft" | "replacement";

const TOAST_MS = { captured: 8000, saved: 20_000, offer: 0, stored: 8000, failed: 20_000 } as const;

function describe(cause: unknown): string {
  return cause instanceof Error ? (cause.message.split("\n")[0] ?? "") : String(cause);
}

function pathOf(url: string): string {
  try {
    return new URL(url).pathname;
  } catch {
    return url;
  }
}

export class RecorderDesk {
  services: RecorderServices = NO_SERVICES;
  readonly #session: RecorderSession;
  readonly #currentPage: () => Page | null;
  #host: RecorderHost | null = null;
  #work: Work = { id: "timeline", confirmingCancel: false };
  #token = randomUUID();
  #acknowledged = 0;
  #panelOpen = false;
  #folded = false;
  #destination: RecordingDestination = "browser";
  #dock: DockEdge = "top";
  #pickModifier: PickModifier = "ctrlKey";
  #toast: ToastContent | null = null;
  #toastTimer: NodeJS.Timeout | null = null;
  #declinedOffer = new Set<number>();
  #savedCase: string | null = null;
  #error: string | null = null;
  #notice: string | null = null;
  #editing = false;
  #setup: SetupInProgress | null = null;
  #picking: "check" | "screenshot" | null = null;
  #queue: Promise<void> = Promise.resolve();
  readonly #sizes = new Map<SurfaceName, { width: number; height: number }>();
  #visibleArea: { width: number; height: number } | null = null;

  constructor(session: RecorderSession, currentPage: () => Page | null) {
    this.#session = session;
    this.#currentPage = currentPage;
    session.onChange(() => this.#sessionChanged());
    session.onPick((event) => this.#enqueue(() => this.#openPick(event)));
  }

  get host(): RecorderHost | null {
    return this.#host;
  }

  get panelOpen(): boolean {
    return this.#panelOpen;
  }

  get screen(): string {
    return this.#panelScreen().id;
  }

  get destination(): RecordingDestination {
    return this.#destination;
  }

  attach(host: RecorderHost): void {
    this.#host = host;
    this.#panelOpen = false;
    this.#render();
  }

  detach(): void {
    this.#setup?.cancellation.abort();
    this.#host = null;
    this.#panelOpen = false;
    this.#picking = null;
    this.#clearToast();
    this.#work = { id: "timeline", confirmingCancel: false };
  }

  async settled(): Promise<void> {
    await this.#queue;
  }

  #enqueue(work: () => Promise<void> | void): Promise<void> {
    this.#queue = this.#queue.then(async () => {
      try {
        this.#error = null;
        await work();
      } catch (cause) {
        this.#error = describe(cause);
        if (!this.#panelOpen) this.#notify({ kind: "failed", text: this.#error });
      }
      this.#render();
    });
    return this.#queue;
  }

  async #perform(work: () => Promise<void> | void): Promise<void> {
    let failure: unknown;
    await this.#enqueue(async () => {
      try {
        await work();
      } catch (cause) {
        failure = cause;
        throw cause;
      }
    });
    if (failure !== undefined) throw failure;
  }

  #page(): Page {
    const page = this.#currentPage();
    if (page === null) throw new Error("No target is open.");
    return page;
  }

  start(destination: RecordingDestination): Promise<void> {
    return this.#perform(() => this.#start(destination));
  }

  pause(): Promise<void> {
    return this.#perform(() => this.#session.pause(this.#page(), "Paused by the analyst."));
  }

  resume(): Promise<void> {
    return this.#perform(() => this.#resume());
  }

  saveStep(): Promise<void> {
    return this.#perform(() => this.#requestSaveStep(false));
  }

  stop(): Promise<void> {
    return this.#perform(() => this.#stop());
  }

  cancel(): Promise<void> {
    if (this.#session.preparing) this.#session.cancelInsertion();
    this.#setup?.cancellation.abort();
    return this.#perform(() => this.#cancelRecording());
  }

  beginSetup(): AbortSignal {
    let finish = (): void => undefined;
    const finished = new Promise<void>((resolve) => {
      finish = resolve;
    });
    this.#setup = { cancellation: new AbortController(), finished, finish };
    return this.#setup.cancellation.signal;
  }

  endSetup(): void {
    this.#setup?.finish();
    this.#setup = null;
  }

  async askForValues(review: ValueReview): Promise<boolean> {
    const signal = this.#setup?.cancellation.signal;
    if (signal === undefined || signal.aborted) return false;
    const answer = new Promise<boolean>((settle) => {
      signal.addEventListener("abort", () => settle(false), { once: true });
      void this.#perform(async () => {
        const form: ConnectForm = { review, vault: await this.services.vault(), busy: false, settle };
        if (signal.aborted) return;
        await this.#host?.waitFor("strip");
        this.#clearToast();
        this.#show({ id: "connect", form });
        await this.#openPanel();
      }).catch(() => settle(false));
    });
    return answer;
  }

  valuesChanged(): void {
    if (this.#work.id !== "connect") return;
    const { form } = this.#work;
    this.#queue = this.#queue.then(async () => {
      form.vault = await this.services.vault().catch(() => form.vault);
      this.#render();
    });
  }

  adoptDraft(): void {
    this.#destination = "draft";
  }

  recover(id: string): Promise<void> {
    return this.#perform(() => this.#recover(id));
  }

  async leave(): Promise<void> {
    const active = this.#session.mode === "recording" || this.#session.mode === "paused";
    if (!active) return;
    if (this.#setup !== null && !this.#setup.cancellation.signal.aborted) {
      this.#setup.cancellation.abort();
      await this.#session.cancel(null);
      return;
    }
    if (this.#destination !== "browser" || this.#session.edit !== null) await this.#session.finish(null);
    else await this.#session.cancel(null);
  }

  async pageChanged(page: Page): Promise<void> {
    this.#picking = null;
    const host = this.#host;
    const bridge = bridgeFor(page);
    if (host === null || bridge === undefined || !(await bridge.ready())) return;
    await bridge.call("__atomyMountChrome", host.stripUrl);
    await bridge.call("__atomySetPickModifier", this.#pickModifier);
    this.#render();
  }

  receive(surface: SurfaceName, control: RecorderControl): void {
    if (control.type === "ready") return;
    if (control.type === "resize") {
      this.#sizes.set(surface, { width: Math.ceil(control.width), height: Math.ceil(control.height) });
      this.#place();
      return;
    }
    if (control.type === "visible-area") {
      this.#visibleArea = { width: control.width, height: control.height };
      this.#place();
      return;
    }
    const cancels =
      (control.type === "act" && control.action === "cancel-setup") ||
      (control.type === "stop" && this.#session.preparing);
    if (cancels) {
      if (this.#setup === null) this.#session.cancelInsertion();
      else if (!this.#setup.cancellation.signal.aborted) void this.cancel().catch(() => undefined);
      return;
    }
    void this.#enqueue(() => this.#apply(surface, control));
  }

  receiveFromPage(control: PageControl): void {
    if (control === "editing") {
      this.#editing = true;
      this.#render();
      return;
    }
    void this.#enqueue(async () => {
      if (control === "focus-strip") await this.#focusStrip();
      if (control === "pick-element") await this.#pickElement("check");
      if (control === "pick-cancelled") await this.#endPicking();
      if (control === "escape") await this.#escape();
    });
  }

  panelClosed(): void {
    if (!this.#panelOpen) return;
    this.#panelOpen = false;
    this.#folded = true;
    this.#render();
  }

  #sessionChanged(): void {
    if (this.#session.pendingOperations > 0) this.#editing = false;
    if (this.#session.insertion !== null && this.#work.id !== "stopped") {
      this.#show({ id: "stopped" });
      void this.#enqueue(() => this.#openPanel());
    }
    this.#render();
  }

  async #apply(surface: SurfaceName, control: RecorderControl): Promise<void> {
    switch (control.type) {
      case "expand":
        if (this.#session.mode === "recording" && !this.#session.preparing) await this.#session.flushPendingEdits(this.#page());
        if (!this.#hasDecision) this.#show({ id: "timeline", confirmingCancel: false });
        return this.#openPanel();
      case "collapse":
        return this.#collapse();
      case "record":
        return this.#start("browser");
      case "stop":
        return this.#stop();
      case "pause":
        await this.#session.pause(this.#page(), "Paused by the analyst.");
        return this.#collapse();
      case "resume":
        return this.#resume();
      case "screenshot":
        return this.#pickElement("screenshot");
      case "cancel-pick":
        return this.#endPicking();
      case "save-step":
        return this.#requestSaveStep(false);
      case "set-kind":
        this.#session.setKind(control.kind);
        return;
      case "escape":
        return surface === "panel" ? this.#escape() : this.#returnFocus();
      case "drag": {
        const edge = await bridgeFor(this.#page())?.call<DockEdge | null>(
          "__atomyDragStrip",
          control.dx,
          control.dy,
          control.done,
        );
        if (control.done && edge !== null && edge !== undefined) this.#dock = edge;
        return;
      }
      case "dock":
        this.#dock = control.edge;
        return;
      case "pick-modifier":
        this.#pickModifier = control.modifier;
        await bridgeFor(this.#page())?.call("__atomySetPickModifier", control.modifier);
        return;
      case "dismiss-toast":
        this.#clearToast();
        return;
      case "view-saved":
        return this.#viewSaved();
      case "save-typed":
        await this.#saveNextTyped(null);
        return;
      case "dismiss-offer":
        for (const { key } of this.#session.unsavedSignIn()) this.#declinedOffer.add(key);
        return;
      case "save-value":
        if (control.token === this.#token && this.#work.id === "credential") {
          await this.#storeValue(this.#work.form, control);
        }
        return;
      case "connect-values":
        if (control.token === this.#token && this.#work.id === "connect") {
          await this.#connect(this.#work.form, control.answers);
        }
        return;
      case "change":
        this.#acknowledged = control.seq;
        if (control.token === this.#token) await this.#change(control.field, control.value);
        return;
      case "act":
        if (control.token === this.#token) await this.#act(control.action, control.key);
        return;
      default:
        return;
    }
  }

  get #hasDecision(): boolean {
    return this.#work.id !== "timeline";
  }

  #show(work: Work): void {
    this.#work = work;
    this.#token = randomUUID();
  }

  async #openPanel(): Promise<void> {
    if (this.#host === null) throw new Error("The recorder panel is not available. Choose Open browser in Atomy.");
    try {
      await this.#host.openPanel();
      this.#panelOpen = true;
      this.#folded = false;
      this.#notice = null;
    } catch (cause) {
      this.#notice = describe(cause);
      this.#folded = true;
    }
  }

  async #closePanel(): Promise<void> {
    this.#panelOpen = false;
    this.#render();
    await this.#host?.closePanel();
  }

  async #collapse(): Promise<void> {
    this.#folded = this.#hasDecision;
    await this.#closePanel();
    if (!this.#hasDecision) await this.#returnFocus();
  }

  async #retreat(): Promise<void> {
    this.#show({ id: "timeline", confirmingCancel: false });
    this.#folded = false;
    await this.#closePanel();
    await this.#returnFocus();
  }

  async #returnFocus(): Promise<void> {
    const page = this.#currentPage();
    const restored = await bridgeFor(page)?.call<boolean>("__atomyReleasePick", true);
    if (restored !== true) await bridgeFor(page)?.evaluate("window.focus()");
  }

  async #focusStrip(): Promise<void> {
    if (this.#panelOpen) {
      await this.#host?.evaluate("panel", "window.atomyFocus?.()").catch(() => undefined);
      return;
    }
    this.#place();
    await bridgeFor(this.#currentPage())?.call("__atomyFocusSurface", "strip");
    await this.#host?.evaluate("strip", "window.atomyFocus?.()").catch(() => undefined);
  }

  async #escape(): Promise<void> {
    switch (this.#work.id) {
      case "check":
      case "insert":
        return this.#retreat();
      case "credential":
        return this.#cancelValue(this.#work.form);
      default:
        return this.#collapse();
    }
  }

  async #start(destination: RecordingDestination): Promise<void> {
    const page = this.#page();
    if (this.#host === null || !(await this.#host.waitFor("strip"))) {
      throw new Error("The recorder controls did not load. Choose Open browser again to reopen the window.");
    }
    if (this.#session.mode === "paused") return this.#resume();
    if (!this.#session.approves(page.url())) {
      throw new Error("This page is outside the environment’s sites. Go back to one of its pages, then record.");
    }
    if (this.#setup?.cancellation.signal.aborted === true) await this.#setup.finished;
    this.#clearToast();
    this.#destination = this.#session.kind === "case" ? destination : "browser";
    this.#editing = false;
    this.#declinedOffer.clear();
    await this.#session.start(page, { standalone: this.#destination === "browser" });
    this.#show({ id: "timeline", confirmingCancel: false });
    if (this.#panelOpen) await this.#closePanel();
  }

  async #resume(): Promise<void> {
    if (this.#session.recovered) {
      throw new Error("This recording was recovered without its page. Save it, or discard it and record again.");
    }
    if (this.#session.reviewing) await this.#session.cancelSaveStep(this.#page());
    else await this.#session.resume(this.#page());
    await this.#retreat();
  }

  async #showPreview(key: number, step: NewStep): Promise<void> {
    if (step.screenshot === undefined) return;
    const captured = { kind: "captured", caption: screenshotCaption(step) } as const;
    try {
      const image = await readFile(await this.#session.preview(this.#page(), key, step.screenshot));
      this.#notify({ ...captured, thumbnail: `data:image/png;base64,${image.toString("base64")}`, problem: null });
    } catch (cause) {
      const reason = cause instanceof Error && "code" in cause ? "the picture could not be saved on this computer." : describe(cause);
      this.#notify({ ...captured, thumbnail: null, problem: `No preview: ${reason}` });
    }
  }

  async #pickElement(purpose: "check" | "screenshot"): Promise<void> {
    if (this.#session.mode !== "recording") {
      throw new Error(purpose === "screenshot" ? "Resume recording to take a screenshot." : "Resume recording to pick an element.");
    }
    this.#clearToast();
    this.#picking = purpose;
    await this.#closePanel();
    const page = this.#page();
    await this.#session.inspect(page);
    await bridgeFor(page)?.evaluate("window.focus()");
  }

  async #endPicking(): Promise<void> {
    if (this.#picking === null) {
      await bridgeFor(this.#page())?.call("__atomyReleasePick", false);
      return;
    }
    this.#picking = null;
    await this.#session.reattach(this.#page());
    await this.#returnFocus();
  }

  #locate({ role, name, label }: SerializedTarget, scope?: StepTarget): Locator {
    return locatorFor(
      this.#page(),
      {
        ...(role === undefined ? {} : { role }),
        ...(name === undefined ? {} : { name }),
        ...(label === undefined ? {} : { label }),
      },
      scope,
    );
  }

  async #countMatches(target: SerializedTarget | undefined, form?: CheckForm): Promise<number> {
    if (target === undefined) return 1;
    if (target.name === undefined && target.label === undefined) return target.matchCount;
    const scope = form === undefined ? undefined : checkScope(form);
    return this.#locate(target, scope)
      .count()
      .catch(() => 0);
  }

  async #tallerThanScreen(target: SerializedTarget | undefined): Promise<boolean> {
    if (target === undefined || (target.name === undefined && target.label === undefined)) return false;
    return this.#locate(target)
      .first()
      .evaluate((node) => node.getBoundingClientRect().height > window.innerHeight, undefined, { timeout: 1000 })
      .catch(() => false);
  }

  async #openPick(event: RecorderEvent): Promise<void> {
    if (this.#session.mode !== "recording") return;
    const purpose = this.#picking;
    if (purpose !== null) {
      this.#picking = null;
      await this.#session.reattach(this.#page());
    }
    const form = openCheck(
      event,
      this.#page().url(),
      await this.#countMatches(event.target),
      await this.#tallerThanScreen(event.target),
    );
    if (purpose === "screenshot") {
      chooseProperty(form, "visibility");
      form.screenshot = true;
      if (checkProblem(form) === null) return this.#addCheck(form);
    }
    this.#show({ id: "check", form });
    await this.#openPanel();
  }

  readonly #savedName = (referenceId: string): string | null => this.services.savedName(referenceId);

  async #askForField(event: RecorderEvent, mode: "use" | "create"): Promise<void> {
    await this.#session.flushPendingEdits(this.#page());
    if (!this.#session.requestCredential(event, mode)) return;
    const { field, site, role } = this.#session.pendingCredential!;
    await this.#openValue({
      origin: { kind: "field", event },
      returnTo: null,
      field: field === "" ? "this field" : field,
      site,
      role,
      typed: this.#session.typedInto(event),
      mode,
    });
  }

  async #saveTyped(key: number, returnTo: Work | null): Promise<void> {
    const typed = this.#session.typedValue(key);
    if (typed === null) throw new Error("That value is no longer part of this recording.");
    const { here, elsewhere } = this.#savedChoices(typed);
    await this.#openValue({
      origin: { kind: "typed", key },
      returnTo,
      field: typed.field,
      site: typed.site,
      role: typed.role,
      typed: typed.value,
      mode: here.length + elsewhere.length > 0 ? "use" : "create",
    });
  }

  async #saveNextTyped(returnTo: Work | null): Promise<boolean> {
    const next = this.#session.unsavedSignIn().find(({ key }) => !this.#declinedOffer.has(key));
    if (next === undefined) return false;
    await this.#saveTyped(next.key, returnTo);
    return true;
  }

  async #openValue(asked: Omit<ValueForm, "name" | "vault" | "busy">): Promise<void> {
    const named = asked.field === "this field" ? "Saved value" : asked.field;
    const taken = this.services.savedValues(asked.site).map((choice) => choice.label);
    const form: ValueForm = {
      ...asked,
      name: taken.includes(named) ? nextName(named, taken) : named,
      vault: await this.services.vault(),
      busy: false,
    };
    this.#clearToast();
    this.#show({ id: "credential", form });
    await this.#openPanel();
  }

  #savedChoices({ site, role }: Pick<ValueForm, "site" | "role">): { readonly here: readonly Choice[]; readonly elsewhere: readonly Choice[] } {
    const wanted = role === "other" ? undefined : role;
    return { here: this.services.savedValues(site, wanted), elsewhere: this.services.otherValues(site, wanted) };
  }

  #valueChoices(form: ValueForm): readonly Choice[] {
    const { here, elsewhere } = this.#savedChoices(form);
    const others = elsewhere
      .map(({ value, label }) => ({ value: `${OTHER_VALUE}${value}`, label }));
    return form.origin.kind === "needed" ? others : [...here, ...others];
  }

  #chosenReference({ origin, role, site, field }: ValueForm, choice: string): string {
    if (!choice.startsWith(OTHER_VALUE)) return choice;
    return this.services.connectValue(choice.slice(OTHER_VALUE.length), {
      role,
      site,
      field,
      ...(origin.kind === "needed" ? { referenceId: origin.referenceId } : {}),
    });
  }

  #credentialScreen(form: ValueForm): CredentialScreen {
    return {
      id: "credential",
      mode: form.mode,
      purpose: ({ field: "fill", typed: "link", needed: "restore" } as const)[form.origin.kind],
      neededBy: form.origin.kind === "needed" ? form.origin.blockName : null,
      project: this.services.projectName(),
      site: form.site,
      field: form.field,
      role: form.role,
      name: form.name,
      typed: form.typed,
      choices: this.#valueChoices(form),
      vault: form.vault,
      busy: form.busy,
    };
  }

  async #actOnValue(form: ValueForm, action: string, key: string): Promise<void> {
    if (action === "cancel") return this.#cancelValue(form);
    if (action === "bind") return this.#applyValue(form, this.#chosenReference(form, key), false);
    if (action === "use" || action === "create") {
      this.#show({ id: "credential", form: { ...form, mode: action } });
      return;
    }
    if (action !== "unlock" && action !== "check-vault") return;
    await this.#whileBusy(form, async () => {
      form.vault = await (action === "unlock" ? this.services.unlockVault() : this.services.vault());
    });
  }

  async #whileBusy<T>(form: { busy: boolean }, work: () => Promise<T>): Promise<T> {
    form.busy = true;
    this.#render();
    try {
      return await work();
    } finally {
      form.busy = false;
    }
  }

  async #storeValue(form: ValueForm, entered: Extract<RecorderControl, { type: "save-value" }>): Promise<void> {
    const { site, field } = form;
    const { role, value } = entered;
    const localName = entered.name.trim();
    const referenceId = await this.#whileBusy(form, async () => {
      try {
        return await this.services.saveValue({
          role,
          site,
          field,
          localName,
          value,
          ...(form.origin.kind === "needed" ? { referenceId: form.origin.referenceId } : {}),
        });
      } catch (cause) {
        form.vault = await this.services.vault();
        throw cause;
      }
    });
    await this.#applyValue({ ...form, role, mode: "use" }, referenceId, true);
  }

  async #applyValue(form: ValueForm, referenceId: string, stored: boolean): Promise<void> {
    const name = this.services.savedName(referenceId) ?? form.name;
    if (form.origin.kind === "needed") {
      this.#notify({ kind: "stored", title: `${form.field} ${stored ? "saved to" : "linked from"} your vault`, detail: `${name} · ${form.site}` });
      this.#show({ id: "insert", form: form.origin.insert });
      return this.#insert(form.origin.insert);
    }
    if (form.origin.kind === "typed") {
      this.#session.bindTyped(form.origin.key, referenceId);
      this.#checkpoint();
    } else {
      try {
        await this.services.fillValue(referenceId, form.site);
      } catch (cause) {
        const reason = describe(cause);
        const explained = stored ? `${name} is saved in your vault, but ${form.field} wasn’t filled. ${reason}` : reason;
        if (this.#session.pendingCredential !== null) {
          if (stored) this.#show({ id: "credential", form });
          throw new Error(explained);
        }
        await this.#retreat();
        this.#notify({ kind: "failed", text: explained });
        return;
      }
    }
    await this.#leaveValue(form);
    const filled = form.origin.kind === "field";
    this.#notify({
      kind: "stored",
      title: stored
        ? `${form.field} saved to your vault${filled ? " and filled" : ""}`
        : `${form.field} ${filled ? "filled" : "linked"} from your vault`,
      detail: `${name} · ${form.site}`,
    });
  }

  async #leaveValue(form: ValueForm): Promise<void> {
    if (form.returnTo !== null) {
      this.#show(form.returnTo);
      return;
    }
    if (form.origin.kind === "typed" && (await this.#saveNextTyped(null))) return;
    await this.#retreat();
  }

  async #cancelValue(form: ValueForm): Promise<void> {
    if (form.origin.kind === "field") this.#session.cancelCredentialRequest();
    if (form.returnTo !== null) this.#show(form.returnTo);
    else await this.#retreat();
  }

  async #addCheck(form: CheckForm): Promise<void> {
    form.matchCount = await this.#countMatches(form.event.target, form);
    if (checkProblem(form) !== null) return;
    const page = this.#page();
    await this.#session.flushPendingEdits(page);
    const step = checkStep(form);
    const timeoutMs = checkTimeout(form);
    const key = this.#session.addCheck(
      page,
      step.target === undefined || form.event.target === undefined
        ? undefined
        : { ...form.event.target, matchCount: form.matchCount },
      {
        property: form.property,
        operator: form.operator,
        ...(step.expected === undefined ? {} : { expected: step.expected }),
        ...(form.property === "options" && form.requireOrder ? { requireOrder: true } : {}),
        ...(step.screenshot === undefined ? {} : { screenshot: step.screenshot }),
        ...(step.scope === undefined ? {} : { scope: step.scope }),
        ...(timeoutMs === null || timeoutMs === 5000 ? {} : { timeoutMs }),
        ...(form.instruction === null ? {} : { instruction: form.instruction }),
      },
    );
    await this.#retreat();
    await this.#showPreview(key, step);
  }

  async #requestSaveStep(finishing: boolean): Promise<void> {
    if (this.#session.reviewing) return this.#openPanel();
    if (!(await this.#session.requestSaveStep(this.#currentPage()))) {
      if (finishing) return this.#stop();
      throw new Error("There is nothing to save in this step yet.");
    }
    this.#clearToast();
    this.#reviewPending(finishing);
    await this.#openPanel();
  }

  #reviewPending(finishing: boolean): void {
    this.#show({
      id: "step",
      form: openStep(this.#session.operations("pending"), {
        index: null,
        finishing,
      }),
      returnTo: null,
    });
  }

  async #cancelReview(): Promise<void> {
    await this.#session.cancelSaveStep(this.#page());
    await this.#retreat();
  }

  #operationsFor(form: StepForm) {
    return this.#session.operations(form.index ?? "pending");
  }

  #takenBlockNames(): readonly string[] {
    return [
      ...this.services.blockNames(),
      ...this.#session.boundaries.flatMap((boundary) => (boundary.block === undefined ? [] : [boundary.block.name])),
    ];
  }

  #blockRemedy(name: string): string | null {
    const wanted = name.trim();
    const taken = this.#takenBlockNames();
    return wanted !== "" && taken.some((entry) => entry.toLowerCase() === wanted.toLowerCase())
      ? nextName(wanted, taken)
      : null;
  }

  #requireBlockName(name: string): string {
    const wanted = name.trim();
    if (wanted === "") throw new Error("Give the block a name.");
    if (this.#blockRemedy(wanted) !== null) throw new Error(`A block named ${wanted} already exists.`);
    return wanted;
  }

  async #confirmStep(form: StepForm, returnTo: "review" | "timeline" | null): Promise<void> {
    const blocked = this.#operationsFor(form)
      .map((operation) => operationView(operation))
      .find((view) => view.issue !== null);
    if (blocked !== undefined) throw new Error(`Resolve “${blocked.text}” before saving this step.`);
    if ([...form.actions.values()].some((text) => text.trim() === "")) {
      throw new Error("Each action needs a readable instruction.");
    }

    const details = {
      text: form.text,
      expectedResult: form.expected,
      actions: form.actions,
      captions: form.captions,
    };
    if (form.index !== null) {
      this.#session.editStep(form.index, details);
      this.#checkpoint();
      if (returnTo === "review") this.#openReview();
      else this.#show({ id: "timeline", confirmingCancel: false });
      return;
    }

    if (form.blockOn && this.#session.pendingOperations === 0) {
      throw new Error("There are no actions in this step to save as a block.");
    }
    const name = form.blockOn ? this.#requireBlockName(form.blockName) : "";
    const prepared = this.#session.edit !== null;
    const saved = await this.#session.confirmSaveStep(this.#page(), {
      ...details,
      ...(form.blockOn
        ? {
            block: {
              uuid: randomUUID(),
              id: this.#blockId(name),
              name,
            },
          }
        : {}),
      ...(form.finishing
        ? { pauseAfter: "Capture has stopped while you review this recording." }
        : prepared
          ? { pauseAfter: "This step is ready. Choose Stop to return to the editor." }
          : {}),
    });
    if (saved === null) return;
    this.#checkpoint();
    if (form.finishing) await this.#finishOrReview();
    else await this.#retreat();
  }

  #blockId(name: string): string {
    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "block";
    const staged = this.#session.boundaries.flatMap((boundary) => (boundary.block === undefined ? [] : [boundary.block.id]));
    const taken = new Set([...this.services.caseIds(), ...staged]);
    let candidate = slug;
    for (let suffix = 2; taken.has(candidate); suffix += 1) candidate = `${slug}-${suffix}`;
    return candidate;
  }

  #checkpoint(): void {
    try {
      this.services.checkpoint();
      this.#notice = null;
    } catch (cause) {
      this.#notice = `The recovery copy could not be written: ${describe(cause)} Your recording is still here.`;
    }
  }

  async #stop(): Promise<void> {
    if (this.#session.mode !== "recording" && this.#session.mode !== "paused") return;
    if (this.#session.reviewing) return this.#openPanel();
    const page = this.#currentPage();
    if (this.#session.mode === "recording") {
      await this.#session.flushPendingEdits(page);
      await this.#session.pause(page, "Capture has stopped while you finish this recording.");
    }
    this.#clearToast();
    const replacing = this.#destination === "replacement" || this.#session.edit?.boundary === "replace";
    if (this.#session.pendingOperations > 0 && !replacing) {
      this.#show({ id: "unfinished" });
      return this.#openPanel();
    }
    if (this.#session.boundaries.length === 0 && this.#session.edit === null && !replacing) {
      this.#show({ id: "empty" });
      return this.#openPanel();
    }
    await this.#finishOrReview();
  }

  async #finishOrReview(): Promise<void> {
    if (this.#destination !== "browser" || this.#session.edit !== null) {
      await this.#session.finish(this.#page());
      return this.#retreat();
    }
    if (this.#session.boundaries.length === 0) {
      this.#show({ id: "empty" });
      return this.#openPanel();
    }
    this.#openReview();
    await this.#openPanel();
  }

  #reviewForm: ReviewForm | null = null;

  #openReview(): void {
    const last = this.#session.boundaries.at(-1)?.text ?? "";
    const only = this.#session.boundaries.length === 1 ? this.#session.boundaries[0]?.text : undefined;
    this.#reviewForm ??= {
      name: (only ?? last).replace(/\.$/, ""),
      tcid: null,
      group: "",
      newGroup: "",
      saving: false,
      confirmingDiscard: false,
    };
    this.#show({ id: "review", form: this.#reviewForm });
  }

  #groupName(form: ReviewForm): string {
    if (form.group === "new") return form.newGroup.trim();
    return this.services.groups().find((group) => group.id === form.group)?.name ?? "";
  }

  #caseId(form: ReviewForm): string {
    return form.tcid ?? suggestCaseId(form.name, this.#groupName(form), this.services.caseIds());
  }

  #reviewScreen(form: ReviewForm): ReviewScreen {
    const kind = this.#session.kind;
    const tcid = this.#caseId(form);
    const steps = this.#session.boundaries.map((_, index) => this.#summary(index));
    const blockers = steps.flatMap((step) =>
      step.operations.flatMap((operation) =>
        operation.issue === null ? [] : [{ step: step.index, text: `${operation.text} ${operation.issue}` }],
      ),
    );
    const groupTaken =
      form.group === "new" &&
      this.services.groups().some((group) => group.name.toLowerCase() === form.newGroup.trim().toLowerCase());
    const missing =
      form.name.trim() === ""
        ? `Enter a ${kind} name.`
        : kind === "case" && tcid.trim() === ""
          ? "Enter a case ID."
          : kind === "case" && form.group === "new" && form.newGroup.trim() === ""
            ? "Name the new group."
            : kind === "case" && groupTaken
              ? `A group named ${form.newGroup.trim()} already exists. Choose it from Group.`
              : null;
    const remedy =
      kind === "block"
        ? this.#blockRemedy(form.name)
        : this.services.caseIds().includes(tcid.trim())
          ? nextCaseId(tcid.trim(), this.services.caseIds())
          : null;
    const staged = this.#session.boundaries.filter((boundary) => boundary.block !== undefined).length;
    const publishes = [
      `1 ${kind}`,
      ...(staged === 0 ? [] : [`${staged} new block${staged === 1 ? "" : "s"}`]),
    ].join(" and ");
    const clear = missing === null && remedy === null && blockers.length === 0 && this.#error === null;
    return {
      id: "review",
      kind,
      name: form.name,
      tcid,
      group: form.group,
      groups: [
        { value: "", label: "Ungrouped" },
        { value: "new", label: "New group" },
        ...this.services.groups().map((group) => ({ value: group.id, label: group.name })),
      ],
      newGroup: form.newGroup,
      remedy,
      steps,
      blockers,
      ready: clear ? `Ready to save ${publishes}` : null,
      missing,
      saving: form.saving,
      canResume: !this.#session.recovered,
      canUndo: this.#session.canUndo,
      canRedo: this.#session.canRedo,
      confirmingDiscard: form.confirmingDiscard,
    };
  }

  async #publish(form: ReviewForm): Promise<void> {
    if (form.saving) return;
    const screen = this.#reviewScreen(form);
    if (screen.missing !== null || screen.remedy !== null || screen.blockers.length > 0) return;
    form.saving = true;
    this.#render();
    let published: PublishedRecording;
    try {
      published = this.services.publish({
        kind: screen.kind,
        name: form.name.trim(),
        tcid: screen.kind === "block" ? this.#blockId(form.name.trim()) : screen.tcid.trim(),
        groupId: form.group === "" || form.group === "new" ? null : form.group,
        newGroupName: form.group === "new" ? form.newGroup.trim() : "",
      });
    } finally {
      form.saving = false;
    }
    const blocks = published.blocks.map((name) => `${name} · v1 saved to Blocks`);
    await this.#endRecording();
    this.#savedCase = screen.kind === "case" ? published.uuid : null;
    this.#notify({
      kind: "saved",
      title: `${form.name.trim()} · v${published.number} saved`,
      blocks,
      viewable: this.#savedCase !== null && this.services.viewCase !== undefined,
    });
  }

  async #endRecording(): Promise<void> {
    this.#reviewForm = null;
    this.#destination = "browser";
    await this.#retreat();
    await this.#session.cancel(this.#currentPage());
  }

  async #cancelRecording(): Promise<void> {
    this.services.discardRecording(this.#session.recordingId);
    await this.#endRecording();
  }

  async #recover(id: string): Promise<void> {
    const checkpoint = this.services.readRecording(id);
    if (checkpoint === null) throw new Error("That recording is no longer stored.");
    this.#session.restore(checkpoint);
    this.#destination = "browser";
    this.#reviewForm = null;
    this.#openReview();
    await this.#openPanel();
  }

  async #actOnConnect(form: ConnectForm, action: string): Promise<void> {
    if (action !== "unlock" && action !== "check-vault") return;
    await this.#whileBusy(form, async () => {
      form.vault = action === "unlock" ? await this.services.unlockVault() : await this.services.vault();
    });
    if (form.vault.state === "ready" && form.review.requests().length === 0) await this.#confirmValues(form);
  }

  async #connect(form: ConnectForm, answers: readonly ConnectionAnswer[]): Promise<void> {
    if (form.busy) return;
    try {
      await this.#whileBusy(form, () => form.review.connect(answers));
    } finally {
      form.vault = await this.services.vault();
    }
    const ready = !form.review.needsVault || form.vault.state === "ready";
    if (ready && form.review.requests().length === 0) await this.#confirmValues(form);
  }

  async #confirmValues(form: ConnectForm): Promise<void> {
    if (this.#work.id !== "connect" || this.#work.form !== form) return;
    await this.#retreat();
    form.settle(true);
  }

  async #insert(form: InsertForm): Promise<void> {
    const block = this.services.blocks().find((entry) => entry.uuid === form.selected);
    if (block === undefined) throw new Error("Choose a block to insert.");
    const missing = block.inputs.find(
      (input) => input.required && (form.bindings.get(input.name) ?? input.default ?? "") === "",
    );
    if (missing !== undefined) throw new Error(`${missing.label ?? missing.name} is required.`);
    const bindings = Object.fromEntries(form.bindings);
    const [needed] = await this.services.neededValues(block.uuid, bindings);
    if (needed !== undefined) {
      const { referenceId, ...asked } = needed;
      return this.#openValue({
        ...asked,
        origin: { kind: "needed", referenceId, blockName: block.name, insert: form },
        returnTo: { id: "insert", form },
        typed: "",
        mode: "create",
      });
    }
    await this.#session.flushPendingEdits(this.#page());
    this.#show({ id: "preparing", label: `Running ${block.name}` });
    this.#render();
    try {
      await this.services.insertBlock(block.uuid, bindings);
    } catch (cause) {
      this.#show({ id: "insert", form });
      throw cause;
    }
    if (this.#session.insertion === null) await this.#retreat();
  }

  async #change(field: string, value: string | boolean): Promise<void> {
    const text = String(value);
    const [name = "", key = ""] = field.split(/:(.*)/s);
    const work = this.#work;
    switch (work.id) {
      case "check":
        return this.#changeCheck(work.form, name, key, value);
      case "insert":
        if (name === "query") work.form.query = text;
        if (name === "input") work.form.bindings.set(key, text);
        return;
      case "step":
        return this.#changeStep(work.form, name, key, value);
      case "review": {
        const { form } = work;
        if (name === "name") form.name = text;
        if (name === "tcid") form.tcid = text;
        if (name === "group") form.group = text;
        if (name === "newGroup") form.newGroup = text;
        return;
      }
      default:
        return;
    }
  }

  async #changeCheck(form: CheckForm, name: string, key: string, value: string | boolean): Promise<void> {
    const text = String(value);
    if (name === "property") chooseProperty(form, text);
    if (name === "operator") {
      const allowed = checkScreen(form).operators.find((operator) => operator.value === text);
      if (allowed !== undefined) form.operator = allowed.value as CheckForm["operator"];
    }
    if (name === "expected") form.expected = text;
    if (name === "option" && form.options?.[Number(key)] !== undefined) form.options[Number(key)]!.checked = value === true;
    if (name === "requireOrder") form.requireOrder = value === true;
    if (name === "instruction") form.instruction = text;
    if (name === "screenshot") form.screenshot = value === true;
    if (name === "fullPage") form.fullPage = value === true;
    if (name === "timeout") form.timeoutSeconds = text;
    if (name === "within") {
      form.within = text;
      form.matchCount = await this.#countMatches(form.event.target, form);
    }
  }

  #changeStep(form: StepForm, name: string, key: string, value: string | boolean): void {
    const text = String(value);
    if (name === "text") form.text = text;
    if (name === "expected") form.expected = text;
    if (name === "action" && form.actions.has(Number(key))) form.actions.set(Number(key), text);
    if (name === "caption" && form.captions.has(Number(key))) form.captions.set(Number(key), text);
    if (name === "block") form.blockOn = value === true;
    if (name === "blockName") form.blockName = text;
    if (name === "refine") {
      const operation = this.#operationsFor(form).find((entry) => entry.key === Number(key));
      this.#session.refineOperation(Number(key), operation?.within[Number(text)]);
    }
  }

  async #act(action: string, key: string): Promise<void> {
    const work = this.#work;
    switch (work.id) {
      case "timeline":
        return this.#actOnTimeline(work, action, key);
      case "check":
        if (action === "confirm") return this.#addCheck(work.form);
        if (action === "cancel") return this.#retreat();
        if (action === "use-saved" || action === "create-saved") {
          return this.#askForField(work.form.event, action === "use-saved" ? "use" : "create");
        }
        return;
      case "credential":
        return this.#actOnValue(work.form, action, key);
      case "connect":
        return this.#actOnConnect(work.form, action);
      case "insert":
        if (action === "choose") {
          work.form.selected = key;
          work.form.bindings.clear();
        }
        if (action === "confirm") return this.#insert(work.form);
        if (action === "cancel") return this.#retreat();
        return;
      case "stopped":
        if (action === "confirm") return this.#resume();
        if (action === "cancel") return this.#cancelRecording();
        return;
      case "step":
        return this.#actOnStep(work.form, work.returnTo, action, key);
      case "unfinished":
        if (action === "confirm") return this.#requestSaveStep(true);
        if (action === "cancel") return this.#resume();
        if (action === "discard") {
          this.#session.discardPending();
          await this.#finishOrReview();
        }
        return;
      case "empty":
        return action === "discard" ? this.#cancelRecording() : this.#resume();
      case "review":
        return this.#actOnReview(work.form, action, key);
      default:
        return;
    }
  }

  async #actOnTimeline(work: Extract<Work, { id: "timeline" }>, action: string, key: string): Promise<void> {
    switch (action) {
      case "insert":
        this.#show({ id: "insert", form: { query: "", selected: null, bindings: new Map() } });
        return;
      case "pick":
        return this.#pickElement("check");
      case "remove-screenshot":
        this.#session.removeScreenshot(Number(key));
        return;
      case "discard-operation":
        this.#session.discardOperation(Number(key));
        return;
      case "save-typed":
        return this.#saveTyped(Number(key), work);
      case "edit-step":
        this.#editStep(Number(key), "timeline");
        return;
      case "cancel":
        work.confirmingCancel = true;
        return;
      case "keep":
        work.confirmingCancel = false;
        return;
      case "discard":
        return this.#cancelRecording();
      case "recover":
        return this.#recover(key);
      case "forget":
        this.services.discardRecording(key);
        return;
      default:
        return;
    }
  }

  #editStep(index: number, returnTo: "review" | "timeline"): void {
    const boundary = this.#session.boundaries[index];
    if (boundary === undefined) return;
    this.#show({
      id: "step",
      form: openStep(this.#session.operations(index), {
        index,
        finishing: false,
        text: boundary.text ?? "",
        expected: boundary.expectedResult ?? "",
      }),
      returnTo,
    });
  }

  async #actOnStep(
    form: StepForm,
    returnTo: "review" | "timeline" | null,
    action: string,
    key: string,
  ): Promise<void> {
    if (action === "confirm") return this.#confirmStep(form, returnTo);
    if (action === "save-typed") return this.#saveTyped(Number(key), this.#work);
    if (action === "use-block-name") {
      form.blockName = this.#blockRemedy(form.blockName) ?? form.blockName;
      return;
    }
    if (action === "remove-screenshot") {
      this.#session.removeScreenshot(Number(key));
      form.captions.delete(Number(key));
      return;
    }
    if (action === "discard-operation") {
      this.#session.discardOperation(Number(key));
      form.actions.delete(Number(key));
      form.captions.delete(Number(key));
      if (form.index === null && this.#session.pendingOperations === 0) await this.#cancelReview();
      return;
    }
    if (action !== "cancel") return;
    if (returnTo === "review") this.#openReview();
    else if (returnTo === "timeline") this.#show({ id: "timeline", confirmingCancel: false });
    else await this.#cancelReview();
  }

  async #actOnReview(form: ReviewForm, action: string, key: string): Promise<void> {
    form.confirmingDiscard = false;
    switch (action) {
      case "confirm":
        return this.#publish(form);
      case "resume":
        return this.#resume();
      case "remedy":
        if (this.#session.kind === "block") form.name = this.#blockRemedy(form.name) ?? form.name;
        else form.tcid = nextCaseId(this.#caseId(form).trim(), this.services.caseIds());
        return;
      case "edit-step":
        this.#editStep(Number(key), "review");
        return;
      case "undo":
      case "redo":
        if (action === "undo") this.#session.undo();
        else this.#session.redo();
        this.#checkpoint();
        return;
      case "ask-discard":
        form.confirmingDiscard = true;
        return;
      case "discard":
        return this.#cancelRecording();
      default:
        return;
    }
  }

  #notify(toast: ToastContent): void {
    if (this.#toastTimer !== null) clearTimeout(this.#toastTimer);
    this.#toast = toast;
    this.#toastTimer = setTimeout(() => {
      this.#clearToast();
      this.#render();
    }, TOAST_MS[toast.kind]);
    this.#toastTimer.unref();
  }

  #viewSaved(): void {
    const view = this.#savedCase === null ? undefined : this.services.viewCase?.(this.#savedCase);
    if (view === "shown") {
      this.#notify({ kind: "saved", title: "Switch to your Atomy tab to see it", blocks: [], viewable: false });
    } else {
      this.#clearToast();
    }
  }

  get #visibleToast(): ToastContent | null {
    return this.#toast ?? this.#offer;
  }

  get #offer(): ToastContent | null {
    if (this.#activity() !== "recording" || this.#hasDecision) return null;
    const fields = this.#session
      .unsavedSignIn()
      .filter((typed) => !this.#declinedOffer.has(typed.key))
      .map((typed) => typed.field);
    return fields.length === 0 ? null : { kind: "offer", fields };
  }

  #clearToast(): void {
    if (this.#toastTimer !== null) clearTimeout(this.#toastTimer);
    this.#toastTimer = null;
    this.#toast = null;
  }

  #summary(index: number): StepSummaryView {
    const boundary = this.#session.boundaries[index]!;
    const operations = this.#session.operations(index);
    return {
      index,
      text: boundary.text ?? "",
      expected: boundary.expectedResult ?? "",
      evidence: operations
        .filter((operation) => operation.step.screenshot !== undefined)
        .map((operation) => screenshotCaption(operation.step))
        .join(", "),
      block: boundary.block?.name ?? null,
      operations: operations.map((operation) => operationView(operation, this.#savedName)),
    };
  }

  #timelineOperation(operation: ReturnType<RecorderSession["operations"]>[number]): OperationView {
    const view = operationView(operation, this.#savedName);
    return operation.step.kind === "assert" && operation.step.description === undefined
      ? { ...view, text: suggestedExpectation(operation.step) }
      : view;
  }

  #insertScreen(form: InsertForm): InsertScreen {
    const query = form.query.trim().toLowerCase();
    const blocks = this.services.blocks();
    const chosen = blocks.find((block) => block.uuid === form.selected);
    const site = new URL(this.#page().url()).origin;
    return {
      id: "insert",
      query: form.query,
      blocks: blocks
        .filter((block) => block.name.toLowerCase().includes(query))
        .map((block) => ({
          uuid: block.uuid,
          name: block.name,
          steps: `${block.steps} step${block.steps === 1 ? "" : "s"}`,
        })),
      selected: form.selected,
      inputs: (chosen?.inputs ?? []).map((input) => ({
        name: input.name,
        label: input.label ?? input.name,
        required: input.required,
        value: form.bindings.get(input.name) ?? input.default ?? "",
        choices:
          input.type === "credential"
            ? this.services
                .savedValues(site)
                .map((choice) => ({ value: `{credential: ${choice.value}}`, label: choice.label }))
            : input.type === "choice"
              ? (input.allowed ?? []).map((value) => ({ value, label: value }))
              : null,
      })),
    };
  }

  #panelScreen(): PanelScreen {
    const session = this.#session;
    const work = this.#work;
    switch (work.id) {
      case "timeline":
        if (this.#activity() === "idle") return { id: "idle", recordings: this.services.recordings() };
        return {
          id: "timeline",
          steps: session.boundaries.map((_, index) => this.#summary(index)),
          currentNumber: session.boundaries.length + 1,
          operations: session.operations("pending").map((operation) => this.#timelineOperation(operation)),
          reason: session.snapshot().pauseReason,
          gap: session.snapshot().gapFlagged,
          picking: this.#picking !== null,
          confirmingCancel: work.confirmingCancel,
          canInsert: this.services.blocks().length > 0,
        };
      case "check":
        return checkScreen(work.form);
      case "insert":
        return this.#insertScreen(work.form);
      case "preparing":
        return work;
      case "stopped": {
        const failure = session.insertion;
        return {
          id: "stopped",
          insertion: {
            name: failure?.blockName ?? "Block",
            operationNumber: failure?.operationNumber ?? 1,
            instruction: failure?.instruction ?? "",
            reason: failure?.reason ?? "",
            path: pathOf(failure?.url ?? ""),
          },
        };
      }
      case "credential":
        return this.#credentialScreen(work.form);
      case "connect": {
        const { review, vault, busy } = work.form;
        return { id: "connect", note: review.note, requests: review.requests(), vault, busy };
      }
      case "step":
        return stepScreen(work.form, this.#operationsFor(work.form), {
          number: (work.form.index ?? session.boundaries.length) + 1,
          offersBlock: session.kind === "case" && work.form.index === null,
          blockRemedy: work.form.blockOn ? this.#blockRemedy(work.form.blockName) : null,
          savedName: this.#savedName,
        });
      case "unfinished": {
        const pending = session.operations("pending").filter((operation) => operation.key !== 0);
        const saved = session.boundaries.length;
        return {
          id: "unfinished",
          number: saved + 1,
          summary: operationCounts(pending.map((operation) => operation.step)).replace(/ · (?=[^·]*$)/, " and ").replaceAll(" · ", ", "),
          earlier:
            saved === 0 ? "" : saved === 1 ? "Step 1 is already in the draft." : `Steps 1–${saved} are already in the draft.`,
        };
      }
      case "empty":
        return { id: "empty" };
      case "review":
        return this.#reviewScreen(work.form);
    }
  }

  #title(screen: PanelScreen): string {
    switch (screen.id) {
      case "idle":
        return "Ready to record";
      case "timeline":
        return this.#activity() === "paused" ? "Paused" : "Recording";
      case "check":
        return screen.property === "options" ? "Check available options" : "Add a check";
      case "insert":
        return "Insert a block";
      case "preparing":
        return screen.label;
      case "stopped":
        return `${screen.insertion.name} stopped`;
      case "credential":
        return screen.mode === "use" ? "Use a saved value" : `Save ${screen.field} to your vault`;
      case "connect":
        return "Connect saved values";
      case "step":
        return `${screen.editing ? "Edit" : "Save"} Step ${screen.number}`;
      case "unfinished":
        return "Finish this step?";
      case "empty":
        return "Nothing recorded";
      case "review":
        return screen.kind === "block" ? "Save block" : "Review and save";
    }
  }

  #activity(): RecorderActivity {
    if (this.#session.preparing) return "preparing";
    if (this.#session.mode === "recording" || this.#session.mode === "paused") return this.#session.mode;
    return "idle";
  }

  #badge(screen: PanelScreen, activity: RecorderActivity): string {
    const kind = this.#session.kind === "block" ? "Block" : "Case";
    if (screen.id === "timeline") return activity === "paused" ? "Paused" : "Recording";
    if (screen.id === "stopped") return "Paused";
    if (screen.id === "preparing" || screen.id === "connect") return "Capture off";
    return screen.id === "step" || screen.id === "review" ? `${kind} · Reviewing` : kind;
  }

  #stripView(activity: RecorderActivity): StripView {
    return {
      surface: "strip",
      kind: this.#session.kind,
      kindLocked: this.#session.kindLocked,
      activity,
      canSaveStep: activity === "recording" && (this.#editing || this.#session.pendingOperations > 0),
      picking: this.#picking,
      dock: this.#dock,
      attention: this.#hasDecision && this.#folded ? this.#title(this.#panelScreen()) : null,
      notice: this.#notice,
    };
  }

  #render(): void {
    const host = this.#host;
    if (host === null || this.#currentPage() === null) return;
    const activity = this.#activity();
    host.show(this.#stripView(activity));
    host.show({ surface: "toast", toast: this.#visibleToast });
    if (this.#panelOpen) {
      const screen = this.#panelScreen();
      const view: PanelView = {
        surface: "panel",
        token: this.#token,
        acknowledged: this.#acknowledged,
        title: this.#title(screen),
        badge: this.#badge(screen, activity),
        kind: this.#session.kind,
        activity,
        dock: this.#dock,
        pickModifier: this.#pickModifier,
        error: this.#error ?? this.#notice,
        screen,
      };
      host.show(view);
    }
    this.#place();
  }

  #place(): void {
    const page = this.#currentPage();
    const bridge = bridgeFor(page);
    if (page === null || bridge === undefined) return;
    const usable = this.#session.approves(page.url()) || this.#activity() !== "idle";
    const area = this.#visibleArea;
    const strip = this.#sizes.get("strip") ?? { width: 1, height: 1 };
    void bridge.call("__atomyPlace", "strip", {
      visible: usable && !this.#panelOpen && strip.width > 1,
      dock: this.#dock,
      area,
      ...strip,
    });
    const toast = this.#sizes.get("toast") ?? { width: 1, height: 1 };
    void bridge.call(
      "__atomyPlace",
      "toast",
      this.#visibleToast === null
        ? null
        : {
            visible: usable && toast.width > 1,
            dock: this.#visibleToast.kind === "saved" ? "top-right" : "bottom-right",
            area,
            ...toast,
          },
    );
  }
}
