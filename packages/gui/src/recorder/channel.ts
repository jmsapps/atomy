import type { RecorderControl, RecorderView } from "@atomy/core";
import { useSyncExternalStore } from "react";

declare global {
  interface Window {
    atomySend?: (payload: string) => void;
    atomyConnect?: () => void;
    atomyReceive?: (view: RecorderView) => void;
    atomyFocus?: () => void;
  }
}

let current: RecorderView | null = null;
const listeners = new Set<() => void>();

export function send(control: RecorderControl): void {
  window.atomySend?.(JSON.stringify(control));
}

export function connect(focus: () => void, connected: () => void = () => undefined): void {
  window.atomyFocus = focus;
  window.atomyReceive = (view) => {
    current = view;
    for (const listener of listeners) listener();
  };
  window.atomyConnect = () => {
    send({ type: "ready" });
    connected();
  };
  window.atomyConnect();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useView<S extends RecorderView["surface"]>(surface: S): Extract<RecorderView, { surface: S }> | null {
  const view = useSyncExternalStore(subscribe, () => current);
  return view?.surface === surface ? (view as Extract<RecorderView, { surface: S }>) : null;
}
