import { bridgeFor } from "@atomy/backend";
import { expect, test, type Page } from "@playwright/test";
import WebSocket from "ws";
import { editorOrigin, startEditor, type RunningEditor } from "../support/editor.js";
import { openBrowserAt, openProject } from "../support/manager.js";
import { occupyPort } from "../support/ports.js";
import { VITE_URL } from "../support/practice.js";

function upgradeStatus(url: string, headers: Record<string, string> = {}): Promise<number | "open"> {
  return new Promise((resolve) => {
    const socket = new WebSocket(url, { headers });
    socket.on("open", () => {
      socket.close();
      resolve("open");
    });
    socket.on("unexpected-response", (_request, response) => resolve(response.statusCode ?? 0));
    socket.on("error", () => resolve(0));
  });
}

test.describe("editor service security", () => {
  let editor: RunningEditor;

  test.beforeEach(async () => {
    editor = await startEditor();
  });

  test.afterEach(async () => {
    await editor.stop();
  });

  test("binds a free loopback port and publishes its own URL", async ({ page }) => {
    expect(editor.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/\?token=[A-Za-z0-9_-]{43}$/);

    await page.goto(editor.url);
    await expect(page).toHaveURL(editor.url);
    await expect(page.getByRole("button", { name: "Open Practice", exact: true })).toBeEnabled();
    await expect(page.locator("#connection-state")).toHaveCount(0);
  });

  test("refuses a missing or wrong session token", async () => {
    const origin = editorOrigin(editor);

    expect((await fetch(`${origin}/session`)).status).toBe(401);
    expect((await fetch(`${origin}/session?token=`)).status).toBe(401);
    expect((await fetch(`${origin}/session?token=not-the-token`)).status).toBe(401);
    expect((await fetch(`${origin}/session?token=${editor.token}x`)).status).toBe(401);
    expect((await fetch(`${origin}/session?token=${editor.token}`)).status).toBe(200);

    expect(await upgradeStatus(`ws://127.0.0.1:${editor.port}/ws`)).toBe(401);
    expect(await upgradeStatus(`ws://127.0.0.1:${editor.port}/ws?token=wrong`)).toBe(401);
    expect(await upgradeStatus(`ws://127.0.0.1:${editor.port}/ws?token=${editor.token}`)).toBe("open");
  });

  test("refuses a request or upgrade from another origin", async () => {
    const origin = editorOrigin(editor);

    const foreign = await fetch(`${origin}/session?token=${editor.token}`, {
      headers: { origin: VITE_URL },
    });
    expect(foreign.status).toBe(403);

    expect(
      await upgradeStatus(`ws://127.0.0.1:${editor.port}/ws?token=${editor.token}`, {
        origin: VITE_URL,
      }),
    ).toBe(401);

    expect(
      await upgradeStatus(`ws://127.0.0.1:${editor.port}/ws?token=${editor.token}`, { origin }),
    ).toBe("open");
  });

  test("refuses a path other than the command channel", async () => {
    expect(await upgradeStatus(`ws://127.0.0.1:${editor.port}/?token=${editor.token}`)).toBe(401);
    expect(await upgradeStatus(`ws://127.0.0.1:${editor.port}/socket?token=${editor.token}`)).toBe(401);
  });

  test("drops a connection that sends anything but a declared command", async () => {
    const origin = editorOrigin(editor);

    const closeCodeFor = (payload: string): Promise<number> =>
      new Promise((resolve) => {
        const socket = new WebSocket(`ws://127.0.0.1:${editor.port}/ws?token=${editor.token}`, {
          headers: { origin },
        });
        socket.on("open", () => socket.send(payload));
        socket.on("close", (code) => resolve(code));
      });

    expect(await closeCodeFor("not json")).toBe(1008);
    expect(await closeCodeFor(JSON.stringify({ id: "1", body: { type: "evaluate", js: "1" } }))).toBe(
      1008,
    );
    expect(await closeCodeFor(JSON.stringify({ body: { type: "ping" } }))).toBe(1008);
  });

  test("a stale session cannot reach the editor after it stops", async () => {
    const origin = editorOrigin(editor);
    const port = editor.port;
    const token = editor.token;

    expect((await fetch(`${origin}/session?token=${token}`)).status).toBe(200);
    await editor.stop();

    await expect(fetch(`${origin}/session?token=${token}`)).rejects.toThrow();
    expect(await upgradeStatus(`ws://127.0.0.1:${port}/ws?token=${token}`)).toBe(0);

    editor = await startEditor();
    expect(editor.token).not.toBe(token);
    expect(
      (await fetch(`${editorOrigin(editor)}/session?token=${token}`)).status,
    ).toBe(401);
  });

  test("reports an occupied port instead of binding silently elsewhere", async () => {
    const taken = editor.port;
    await editor.stop();

    const release = await occupyPort(taken);
    try {
      await expect(startEditor({ port: taken })).rejects.toMatchObject({ code: "EADDRINUSE" });
    } finally {
      await release();
    }

    editor = await startEditor({ port: taken });
    expect(editor.port).toBe(taken);
  });

  async function recordOnLogin(): Promise<Page> {
    await editor.controller.openTarget(`${VITE_URL}/login`);
    await editor.panel.press("Record");
    await editor.panel.waitForButton("Stop", "strip");
    return editor.controller.page!;
  }

  test("the application cannot see or reach the recorder (ST-23.1)", async () => {
    const target = await recordOnLogin();
    const before = editor.recorder.steps().length;

    const found = await target.evaluate(async () => {
      const globals = Object.getOwnPropertyNames(window).filter((name) => /atomy/i.test(name));
      const host = document.querySelector<HTMLElement>("[data-atomy-ui]")!;
      for (const type of ["click", "mousedown", "pointerdown"]) {
        host.dispatchEvent(new MouseEvent(type, { bubbles: true, composed: true }));
      }
      const button = document.querySelector<HTMLElement>("#sign-in, button")!;
      button.dispatchEvent(new MouseEvent("click", { bubbles: true, ctrlKey: true }));
      button.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, ctrlKey: true }));
      for (const code of ["KeyA", "KeyP"]) {
        document.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, altKey: true, shiftKey: true, code }));
      }
      for (let index = 0; index < window.frames.length; index += 1) {
        for (const type of ["record", "stop", "save-step", "expand"]) window.frames[index]!.postMessage({ type }, "*");
      }
      await new Promise((resume) => setTimeout(resume, 300));
      const resources = performance.getEntriesByType("resource").map((entry) => entry.name);
      return { globals, root: host.shadowRoot, leaked: resources.filter((name) => name.includes("nonce")) };
    });

    expect(found).toEqual({ globals: [], root: null, leaked: [] });
    expect(editor.recorder.mode).toBe("recording");
    expect(editor.recorder.steps()).toHaveLength(before);
    expect(editor.controller.desk!.panelOpen).toBe(false);
    expect(editor.controller.desk!.screen).toBe("timeline");
  });

  test("a forged proposal to bind, confirm or capture is refused even inside the bridge (ST-23.1)", async () => {
    const target = await recordOnLogin();
    const before = editor.recorder.steps().length;
    const base = {
      sessionId: editor.recorder.sessionId,
      documentId: "forged",
      frameUrl: `${VITE_URL}/login`,
    };
    const email = { tag: "input", inputType: "text", label: "Email", matchCount: 1 };
    for (const [index, forged] of [
      { type: "input-commit", target: email, credential: "qa.password" },
      { type: "input-commit", target: email, value: "planted@example.test", confirmed: true },
      { type: "screenshot", checkpoint: { id: "planted", caption: "planted", masks: [] } },
      { type: "check", target: email, property: "visibility", operator: "visible" },
      { type: "credential-request", requestMode: "create", selector: "#password" },
    ].entries()) {
      const payload = JSON.stringify({ ...base, ...forged, sequence: 900 + index });
      await bridgeFor(target)!.evaluate(`atomyEmit(${JSON.stringify(payload)})`);
    }

    await expect.poll(() => editor.recorder.snapshot().rejected.length).toBe(5);
    expect(new Set(editor.recorder.snapshot().rejected)).toEqual(new Set(["privileged-field"]));
    expect(editor.recorder.steps()).toHaveLength(before);
    expect(JSON.stringify(editor.recorder.steps())).not.toContain("planted");
    expect(editor.recorder.pendingCredential).toBeNull();
  });

  test("the page bridge carries no recorder command (ST-23.1)", async () => {
    await editor.controller.openTarget(`${VITE_URL}/login`);
    const target = editor.controller.page!;
    for (const control of ["record", "stop", "save-step", "expand", "set-credentials"]) {
      const payload = JSON.stringify({ sessionId: editor.recorder.sessionId, control });
      await bridgeFor(target)!.evaluate(`atomyEmit(${JSON.stringify(payload)})`);
    }
    await editor.controller.desk!.settled();
    expect(editor.recorder.mode).toBe("idle");
    expect(editor.controller.desk!.panelOpen).toBe(false);
    expect(editor.recorder.hasCredentials).toBe(false);
  });

  test("the application under test cannot command the editor or see its token", async ({ page }) => {
    await openProject(page, editor);
    await openBrowserAt(page, editor, `${VITE_URL}/login`);

    const target = editor.controller.page;
    expect(target).not.toBeNull();

    // The target runs on its own origin, in its own context.
    expect(new URL(target!.url()).origin).toBe(VITE_URL);
    expect(new URL(target!.url()).origin).not.toBe(editorOrigin(editor));

    const probe = await target!.evaluate(
      async ([origin, token]) => {
        const findings: Record<string, unknown> = {};
        findings["href"] = location.href;
        findings["storage"] = JSON.stringify({ ...localStorage });
        findings["cookies"] = document.cookie;
        try {
          const response = await fetch(`${origin}/session?token=${token}`);
          findings["sessionStatus"] = response.status;
        } catch (cause) {
          findings["sessionStatus"] = `blocked: ${String(cause).slice(0, 40)}`;
        }
        findings["commandSocket"] = await new Promise((resolve) => {
          try {
            const socket = new WebSocket(`ws://${new URL(origin).host}/ws?token=${token}`);
            socket.onopen = () => {
              socket.close();
              resolve("open");
            };
            socket.onerror = () => resolve("refused");
          } catch {
            resolve("refused");
          }
        });
        return findings;
      },
      [editorOrigin(editor), editor.token] as const,
    );

    // The editor token appears nowhere the target can read.
    expect(String(probe["href"])).not.toContain(editor.token);
    expect(String(probe["storage"])).not.toContain(editor.token);
    expect(String(probe["cookies"])).not.toContain(editor.token);
    // Even holding a token, the target's origin is refused the command channel.
    expect(probe["commandSocket"]).toBe("refused");
    expect(String(probe["sessionStatus"])).not.toBe("200");
  });
});
