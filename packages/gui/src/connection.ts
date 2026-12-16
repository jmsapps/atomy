import type { Command, CommandBody, ServerEvent } from "@atomy/core";

export type ConnectionState = "connecting" | "open" | "closed";

export interface Connection {
  send(body: CommandBody): Promise<{ ok: boolean; error?: string }>;
  close(): void;
}

export interface ConnectionHandlers {
  onEvent(event: ServerEvent): void;
  onState(state: ConnectionState): void;
}

/** The editor's half of GUI-07: one authenticated loopback channel, typed both ways. */
export function connect(token: string, handlers: ConnectionHandlers): Connection {
  const socket = new WebSocket(`ws://${location.host}/ws?token=${encodeURIComponent(token)}`);
  const pending = new Map<string, (result: { ok: boolean; error?: string }) => void>();
  let sequence = 0;

  handlers.onState("connecting");
  socket.addEventListener("open", () => handlers.onState("open"));
  socket.addEventListener("close", () => {
    handlers.onState("closed");
    for (const resolve of pending.values()) resolve({ ok: false, error: "The editor disconnected." });
    pending.clear();
  });

  socket.addEventListener("message", (message) => {
    let event: ServerEvent;
    try {
      event = JSON.parse(String(message.data)) as ServerEvent;
    } catch {
      return;
    }
    if (event.type === "ack") {
      const resolve = pending.get(event.id);
      if (resolve !== undefined) {
        pending.delete(event.id);
        resolve(event.error === undefined ? { ok: event.ok } : { ok: event.ok, error: event.error });
      }
      return;
    }
    handlers.onEvent(event);
  });

  return {
    async send(body) {
      if (socket.readyState !== WebSocket.OPEN) {
        return { ok: false, error: "The editor is not connected." };
      }
      sequence += 1;
      const command: Command = { id: `c${sequence}`, body };
      const result = new Promise<{ ok: boolean; error?: string }>((resolve) =>
        pending.set(command.id, resolve),
      );
      socket.send(JSON.stringify(command));
      return await result;
    },
    close() {
      socket.close();
    },
  };
}
