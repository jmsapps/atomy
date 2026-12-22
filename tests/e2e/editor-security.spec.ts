import { expect, test } from "@playwright/test";
import WebSocket from "ws";
import { editorOrigin, startEditor, type RunningEditor } from "../support/editor.js";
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
    await expect(page.getByText(editor.url)).toBeVisible();
    await expect(page.getByText("Connected")).toBeVisible();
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

  test("the target bridge refuses a synthetic proposal to bind, confirm or capture (ST-2.1)", async ({
    page,
  }) => {
    await page.goto(editor.url);
    await page.getByLabel("Target URL").fill(`${VITE_URL}/login`);
    await page.getByRole("button", { name: "Open browser" }).click();
    await expect(page.getByText("Target open", { exact: true })).toBeVisible();

    const target = editor.controller.page!;
    await editor.recorder.start(target);
    expect(editor.recorder.mode).toBe("recording");

    const before = editor.recorder.steps().length;

    // The page hosts the instrumentation, so it can read the session id. Authority
    // has to come from somewhere the page cannot reach (CRED-02).
    const sessionId = await target.evaluate(() => (window as never)["__atomySession"]);
    expect(sessionId).toBe(editor.recorder.sessionId);

    await target.evaluate(
      async ([session, origin]) => {
        const emit = (window as never)["__atomyEmit"] as (payload: unknown) => unknown;
        const base = { sessionId: session, documentId: "forged", frameUrl: `${origin}/login` };
        await emit({
          ...base,
          sequence: 900,
          type: "input-commit",
          target: { tag: "input", inputType: "password", label: "Password", matchCount: 1 },
          credential: "qa.password",
        });
        await emit({
          ...base,
          sequence: 901,
          type: "input-commit",
          target: { tag: "input", inputType: "text", label: "Email", matchCount: 1 },
          value: "planted@example.test",
          confirmed: true,
        });
        await emit({
          ...base,
          sequence: 902,
          type: "screenshot",
          checkpoint: { id: "planted", caption: "planted", masks: [] },
        });
      },
      [sessionId, VITE_URL] as const,
    );

    const steps = editor.recorder.steps();
    expect(steps).toHaveLength(before);
    expect(JSON.stringify(steps)).not.toContain("planted");
    expect(JSON.stringify(steps)).not.toContain("{credential:");
    expect(editor.recorder.snapshot().rejected).toContain("privileged-field");

    await editor.recorder.cancel(target);
  });

  test("the target bridge refuses a strip command that is not the strip's to ask for (ST-2.1)", async ({
    page,
  }) => {
    await page.goto(editor.url);
    await page.getByLabel("Target URL").fill(`${VITE_URL}/login`);
    await page.getByRole("button", { name: "Open browser" }).click();
    await expect(page.getByText("Target open", { exact: true })).toBeVisible();

    const target = editor.controller.page!;
    expect(editor.recorder.mode).toBe("idle");

    const refused = await target.evaluate(async () => {
      const command = (window as never)["__atomyCommand"] as (payload: unknown) => Promise<boolean>;
      return {
        credentials: await command({ type: "set-credentials", username: "qa", password: "p" }),
        save: await command({ type: "save-case" }),
        smuggled: await command({ type: "start-recording", credential: "qa.password" }),
        nonsense: await command("start-recording"),
      };
    });

    expect(refused).toEqual({
      credentials: false,
      save: false,
      smuggled: false,
      nonsense: false,
    });
    expect(editor.recorder.mode).toBe("idle");
    expect(editor.recorder.hasCredentials).toBe(false);

    // A declared mode change from the approved main frame is the one thing it can do.
    const accepted = await target.evaluate(async () => {
      const command = (window as never)["__atomyCommand"] as (payload: unknown) => Promise<boolean>;
      return command({ type: "start-recording" });
    });
    expect(accepted).toBe(true);
    expect(editor.recorder.mode).toBe("recording");

    await editor.recorder.cancel(target);
  });

  test("the application under test cannot command the editor or see its token", async ({ page }) => {
    await page.goto(editor.url);
    await page.getByLabel("Target URL").fill(`${VITE_URL}/login`);
    await page.getByRole("button", { name: "Open browser" }).click();
    await expect(page.getByText("Target open", { exact: true })).toBeVisible();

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
