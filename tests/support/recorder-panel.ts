import type { SurfaceName, TargetController } from "@atomy/backend";
import type { Locator } from "@playwright/test";

const LOOKUP = `
  const shown = (node) => node.getClientRects().length > 0;
  const tidy = (text) => (text ?? "").replace(/\\s+/g, " ").trim();
  const buttons = [...document.querySelectorAll("button, summary")].filter(shown);
  const buttonName = (node) => tidy(node.getAttribute("aria-label") ?? node.textContent);
  const button = (name) => buttons.find((node) => buttonName(node) === name) ?? null;
  const controls = [...document.querySelectorAll("input, select, textarea")].filter(shown);
  const controlName = (node) => {
    if (node.hasAttribute("aria-label")) return tidy(node.getAttribute("aria-label"));
    const label = node.closest("label")?.cloneNode(true);
    label?.querySelectorAll("input, select, textarea").forEach((child) => child.remove());
    return tidy(label?.textContent);
  };
  const control = (name) => controls.find((node) => controlName(node) === name) ?? null;
`;

export interface SurfaceSnapshot {
  readonly title: string;
  readonly badge: string;
  readonly text: string;
  readonly buttons: readonly { readonly name: string; readonly disabled: boolean }[];
  readonly controls: readonly { readonly name: string; readonly value: string; readonly checked: boolean }[];
  readonly focused: string;
}

export class RecorderPanel {
  readonly #controller: TargetController;

  constructor(controller: TargetController) {
    this.#controller = controller;
  }

  async #evaluate<T>(surface: SurfaceName, body: string): Promise<T> {
    const host = this.#controller.desk?.host;
    if (host === null || host === undefined) throw new Error("The recorder has no controls yet.");
    return host.evaluate<T>(surface, `(() => { ${LOOKUP} ${body} })()`);
  }

  async #until<T>(surface: SurfaceName, body: string, describe: string, timeoutMs = 6000): Promise<T> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const found = await this.#evaluate<T | null>(surface, body).catch(() => null);
      if (found !== null && found !== undefined && found !== false) return found;
      if (Date.now() > deadline) {
        const state = await this.read(surface).catch((cause: unknown) => String(cause));
        throw new Error(`${describe} did not appear in the ${surface}: ${JSON.stringify(state)}`);
      }
      await new Promise((resume) => setTimeout(resume, 40));
    }
  }

  get screen(): string {
    return this.#controller.desk?.screen ?? "";
  }

  async waitForScreen(...screens: readonly string[]): Promise<void> {
    const deadline = Date.now() + 20_000;
    while (!screens.includes(this.screen) || this.#controller.desk?.panelOpen !== true) {
      if (Date.now() > deadline) throw new Error(`Expected ${screens.join(" or ")}, still on ${this.screen}.`);
      await new Promise((resume) => setTimeout(resume, 40));
    }
  }

  async pick(target: Locator, modifier: "Control" | "Alt" = "Control"): Promise<void> {
    await target.click({ modifiers: [modifier] });
    await this.waitForScreen("check");
  }

  read(surface: SurfaceName = "panel"): Promise<SurfaceSnapshot> {
    return this.#evaluate(
      surface,
      `return {
        title: tidy(document.querySelector("h2")?.textContent),
        badge: tidy(document.querySelector("header .badge")?.textContent),
        text: tidy(document.body.innerText),
        buttons: buttons.map((node) => ({ name: buttonName(node), disabled: node.disabled === true })),
        controls: controls.map((node) => ({ name: controlName(node), value: node.value, checked: node.checked === true })),
        focused: tidy(document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.textContent),
      };`,
    );
  }

  waitForTitle(title: string): Promise<unknown> {
    return this.#until(
      "panel",
      `return tidy(document.querySelector("h2")?.textContent) === ${JSON.stringify(title)};`,
      `“${title}”`,
      20_000,
    );
  }

  waitForText(text: string, surface: SurfaceName = "panel"): Promise<unknown> {
    return this.#until(
      surface,
      `return tidy(document.body.innerText).includes(${JSON.stringify(text)});`,
      `“${text}”`,
      15_000,
    );
  }

  async waitForButton(name: string, surface: SurfaceName = "panel"): Promise<void> {
    await this.#until(
      surface,
      `const node = button(${JSON.stringify(name)}); return node !== null && !node.disabled;`,
      `An enabled “${name}” button`,
      15_000,
    );
  }

  async click(name: string, surface: SurfaceName = "panel"): Promise<void> {
    await this.waitForButton(name, surface);
    await this.#evaluate(surface, `button(${JSON.stringify(name)}).click();`);
    await this.#controller.desk?.settled();
  }

  async press(name: string): Promise<void> {
    await this.click(name, "strip");
  }

  async fill(name: string, value: string): Promise<void> {
    await this.#until("panel", `return control(${JSON.stringify(name)}) !== null;`, `The “${name}” field`);
    await this.#evaluate(
      "panel",
      `const node = control(${JSON.stringify(name)});
       Object.getOwnPropertyDescriptor(Object.getPrototypeOf(node), "value").set.call(node, ${JSON.stringify(value)});
       node.dispatchEvent(new Event("input", { bubbles: true }));`,
    );
    await this.#controller.desk?.settled();
  }

  async choose(name: string, option: string, surface: SurfaceName = "panel"): Promise<void> {
    await this.#until(
      surface,
      `return [...(control(${JSON.stringify(name)})?.options ?? [])].some((entry) => tidy(entry.textContent) === ${JSON.stringify(option)});`,
      `“${option}” in “${name}”`,
    );
    await this.#evaluate(
      surface,
      `const node = control(${JSON.stringify(name)});
       const chosen = [...node.options].find((entry) => tidy(entry.textContent) === ${JSON.stringify(option)});
       Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set.call(node, chosen.value);
       node.dispatchEvent(new Event("change", { bubbles: true }));`,
    );
    await this.#controller.desk?.settled();
  }

  async check(name: string, checked = true): Promise<void> {
    await this.#until("panel", `return control(${JSON.stringify(name)}) !== null;`, `The “${name}” checkbox`);
    await this.#evaluate(
      "panel",
      `const node = control(${JSON.stringify(name)}); if (node.checked !== ${checked}) node.click();`,
    );
    await this.#controller.desk?.settled();
  }

  async value(name: string): Promise<string> {
    return this.#until<string>(
      "panel",
      `const node = control(${JSON.stringify(name)}); return node === null ? null : node.value + "\\u0000";`,
      `The “${name}” field`,
    ).then((text) => text.slice(0, -1));
  }
}
