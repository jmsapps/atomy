import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

export interface TwoSiteSignIn {
  readonly app: string;
  readonly identity: string;
  close(): Promise<void>;
}

const page = (body: string): string => `<!doctype html><html lang="en"><body style="padding: 240px 40px">${body}</body></html>`;

async function serve(respond: (path: string) => string): Promise<{ readonly origin: string; readonly server: Server }> {
  const server = createServer((request, response) => {
    response.writeHead(200, { "content-type": "text/html" });
    response.end(page(respond(new URL(request.url ?? "/", "http://local.test").pathname)));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, server };
}

export async function startTwoSiteSignIn(): Promise<TwoSiteSignIn> {
  const app = await serve((path) =>
    path === "/home"
      ? "<h1>Home</h1>"
      : `<h1>Welcome</h1><button onclick="location.href='${identity.origin}/authorize'">Sign in with Contoso</button>`,
  );
  const identity = await serve(() => `<h1>Contoso</h1>
    <input id="login" type="text" aria-label="someone@example.test">
    <input id="secret" type="password" aria-label="Password">
    <button onclick="if ([...document.querySelectorAll('input')].every(({ value }) => value !== '')) location.href='${app.origin}/home'">Continue</button>`);
  return {
    app: app.origin,
    identity: identity.origin,
    close: async () => {
      for (const { server } of [app, identity]) {
        server.closeAllConnections();
        await new Promise((resolve) => server.close(resolve));
      }
    },
  };
}
