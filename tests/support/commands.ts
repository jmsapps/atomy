import type { Acknowledgement, CommandBody } from "@atomy/core";
import WebSocket from "ws";
import { editorOrigin, type RunningEditor } from "./editor.js";

export interface CommandChannel {
  send(body: CommandBody): Promise<Acknowledgement>;
  close(): void;
}

export async function openChannel(editor: RunningEditor): Promise<CommandChannel> {
  const socket = new WebSocket(`ws://127.0.0.1:${editor.port}/ws`, {
    headers: { cookie: editor.cookie, origin: editorOrigin(editor) },
  });
  await new Promise<void>((resolve, reject) => {
    socket.once("open", () => resolve());
    socket.once("error", reject);
  });
  let sent = 0;
  return {
    send: (body) =>
      new Promise((resolve) => {
        const id = `direct-${++sent}`;
        const receive = (raw: WebSocket.RawData): void => {
          const event = JSON.parse(raw.toString()) as Acknowledgement;
          if (event.type !== "ack" || event.id !== id) return;
          socket.off("message", receive);
          resolve(event);
        };
        socket.on("message", receive);
        socket.send(JSON.stringify({ id, body }));
      }),
    close: () => socket.close(),
  };
}
