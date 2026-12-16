import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { extname, join, normalize, resolve, sep } from "node:path";

const MEDIA_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".png": "image/png",
  ".json": "application/json",
};

export interface StaticServer {
  readonly url: string;
  readonly port: number;
  dispose(): Promise<void>;
}

export async function startStaticServer(root: string, port = 0): Promise<StaticServer> {
  const base = resolve(root);
  const server: Server = createServer((request, response) => {
    const requested = new URL(request.url ?? "/", "http://127.0.0.1");
    const relative = normalize(decodeURIComponent(requested.pathname)).replace(/^(\.\.[/\\])+/, "");
    const target = join(base, relative === sep ? "index.html" : relative);
    if (!target.startsWith(base + sep) && target !== base) {
      response.writeHead(403).end("forbidden");
      return;
    }
    stat(target)
      .then((info) => {
        if (!info.isFile()) throw new Error("not a file");
        response.writeHead(200, { "content-type": MEDIA_TYPES[extname(target)] ?? "application/octet-stream" });
        createReadStream(target).pipe(response);
      })
      .catch(() => response.writeHead(404, { "content-type": "text/plain" }).end("not found"));
  });

  await new Promise<void>((ready, failed) => {
    server.once("error", failed);
    server.listen(port, "127.0.0.1", ready);
  });

  const address = server.address();
  if (address === null || typeof address === "string") {
    await new Promise<void>((done) => server.close(() => done()));
    throw new Error("static server did not bind a loopback port");
  }

  return {
    url: `http://127.0.0.1:${address.port}`,
    port: address.port,
    async dispose() {
      server.closeAllConnections();
      await new Promise<void>((done) => server.close(() => done()));
    },
  };
}
