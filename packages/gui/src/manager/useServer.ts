import type { CommandBody, ServerEvent } from "@atomy/core";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { connect, type Connection, type ConnectionState } from "../connection.js";

export interface Reply {
  readonly ok: boolean;
  readonly error?: string;
}

export interface Server {
  readonly state: ConnectionState;
  readonly connected: boolean;
  readonly busy: boolean;
  readonly error: string;
  setError(error: string): void;
  send(body: CommandBody): Promise<Reply>;
  sendQuietly(body: CommandBody): Promise<Reply>;
  subscribe(listener: (event: ServerEvent) => void): () => void;
}

const OFFLINE: Reply = { ok: false, error: "The editor is not connected." };

export function refusalOf(reply: Reply, fallback = "That did not work. Try again."): string | null {
  return reply.ok ? null : (reply.error ?? fallback);
}

export function useServer(token: string): Server {
  const channel = useRef<Connection | null>(null);
  const listeners = useRef(new Set<(event: ServerEvent) => void>());
  const [state, setState] = useState<ConnectionState>("connecting");
  const [pending, setPending] = useState(0);
  const [error, setError] = useState("");

  useEffect(() => {
    const live = connect(token, {
      onEvent: (event) => {
        for (const listener of listeners.current) listener(event);
      },
      onState: setState,
    });
    channel.current = live;
    return () => {
      channel.current = null;
      live.close();
    };
  }, [token]);

  const sendQuietly = useCallback(
    async (body: CommandBody): Promise<Reply> => (await channel.current?.send(body)) ?? OFFLINE,
    [],
  );

  const send = useCallback(
    async (body: CommandBody): Promise<Reply> => {
      setPending((count) => count + 1);
      setError("");
      const reply = await sendQuietly(body);
      setError(refusalOf(reply) ?? "");
      setPending((count) => count - 1);
      return reply;
    },
    [sendQuietly],
  );

  const subscribe = useCallback((listener: (event: ServerEvent) => void) => {
    listeners.current.add(listener);
    return () => {
      listeners.current.delete(listener);
    };
  }, []);

  const connected = state === "open";
  const busy = pending > 0;
  return useMemo(
    () => ({ state, connected, busy, error, setError, send, sendQuietly, subscribe }),
    [state, connected, busy, error, send, sendQuietly, subscribe],
  );
}

export function useServerEvents(server: Server, listener: (event: ServerEvent) => void): void {
  const latest = useRef(listener);
  latest.current = listener;
  const { subscribe } = server;
  useEffect(() => subscribe((event) => latest.current(event)), [subscribe]);
}
