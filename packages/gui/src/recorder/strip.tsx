import type { DockEdge, StripView } from "@atomy/core";
import { useCallback, useLayoutEffect, useRef, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { connect, send, useView } from "./channel";
import { Icon } from "./Icon";
import "./recorder.css";
import { Toast } from "./Toast";

declare const chrome: {
  readonly tabs: { getCurrent(): Promise<{ readonly width?: number; readonly height?: number } | undefined> };
  readonly windows: { readonly onBoundsChanged: { addListener(listener: () => void): void } };
};

async function reportVisibleArea(): Promise<void> {
  const tab = await chrome.tabs.getCurrent();
  if (tab?.width !== undefined && tab.height !== undefined) {
    send({ type: "visible-area", width: tab.width, height: tab.height });
  }
}

const ARROW_EDGES: Readonly<Record<string, DockEdge>> = {
  ArrowUp: "top",
  ArrowRight: "right",
  ArrowDown: "bottom",
  ArrowLeft: "left",
};

function useReportedSize() {
  const element = useRef<HTMLDivElement>(null);
  const reported = useRef("");
  const report = useCallback(() => {
    if (element.current === null) return;
    const { width, height } = element.current.getBoundingClientRect();
    if (reported.current === `${width}x${height}`) return;
    reported.current = `${width}x${height}`;
    send({ type: "resize", width, height });
  }, []);
  useLayoutEffect(report);
  useLayoutEffect(() => {
    if (element.current === null) return;
    const observer = new ResizeObserver(report);
    observer.observe(element.current);
    return () => observer.disconnect();
  }, [report]);
  return element;
}

function useDrag() {
  const origin = useRef<{ x: number; y: number } | null>(null);
  const report = (event: PointerEvent, done: boolean): void => {
    if (origin.current === null) return;
    send({ type: "drag", dx: event.screenX - origin.current.x, dy: event.screenY - origin.current.y, done });
    if (done) origin.current = null;
  };
  return {
    onPointerDown(event: PointerEvent<HTMLElement>) {
      if ((event.target as Element).closest("button, select") !== null) return;
      origin.current = { x: event.screenX, y: event.screenY };
      event.currentTarget.setPointerCapture(event.pointerId);
    },
    onPointerMove: (event: PointerEvent) => report(event, false),
    onPointerUp: (event: PointerEvent) => report(event, true),
    onPointerCancel: (event: PointerEvent) => report(event, true),
  };
}

function Kind({ view }: { view: StripView }) {
  if (view.activity !== "idle" || view.kindLocked) {
    return <span className="mode">{view.kind === "case" ? "Case" : "Block"}</span>;
  }
  return (
    <span className="kind">
      <select
        name="record-as"
        aria-label="Record as"
        value={view.kind}
        onChange={(event) => send({ type: "set-kind", kind: event.target.value === "block" ? "block" : "case" })}
      >
        <option value="case">Case</option>
        <option value="block">Block</option>
      </select>
      <Icon name="down" />
    </span>
  );
}

const PICK_HINTS = {
  check: "Click the element to check",
  screenshot: "Click what the picture must show",
} as const;

function Picking({ purpose }: { purpose: keyof typeof PICK_HINTS }): ReactNode {
  return (
    <>
      <span className="mode" role="status">{PICK_HINTS[purpose]}</span>
      <button className="ghost" data-first onClick={() => send({ type: "cancel-pick" })}>
        Cancel
      </button>
    </>
  );
}

function Actions({ view }: { view: StripView }): ReactNode {
  const stop = (
    <button className="ghost" onClick={() => send({ type: "stop" })}>
      Stop
    </button>
  );
  switch (view.activity) {
    case "idle":
      return (
        <button className="primary" data-first onClick={() => send({ type: "record" })}>
          Record
        </button>
      );
    case "preparing":
      return (
        <>
          <span className="mode" role="status">
            Capture is off
          </span>
          <button className="ghost" data-first onClick={() => send({ type: "stop" })}>
            Cancel
          </button>
        </>
      );
    case "paused":
      return (
        <>
          <button className="primary" data-first onClick={() => send({ type: "resume" })}>
            Resume
          </button>
          {stop}
        </>
      );
    case "recording":
      return (
        <>
          {stop}
          <button className="ghost" onClick={() => send({ type: "screenshot" })}>
            <Icon name="camera" /> Take Screenshot
          </button>
          <button
            className="primary"
            data-first
            disabled={!view.canSaveStep}
            onClick={() => send({ type: "save-step" })}
          >
            Save Step
          </button>
        </>
      );
  }
}

function Strip({ view }: { view: StripView }) {
  const drag = useDrag();
  const upright = view.dock === "left" || view.dock === "right";
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === "Escape" && view.picking !== null) {
      event.preventDefault();
      return send({ type: "cancel-pick" });
    }
    const edge = event.altKey && event.shiftKey ? ARROW_EDGES[event.key] : undefined;
    if (edge !== undefined) send({ type: "dock", edge });
    else if (event.key === "Escape") send({ type: "escape" });
    else return;
    event.preventDefault();
  };
  return (
    <div className="strip" onKeyDown={onKeyDown}>
      <div className={upright ? "bar upright" : "bar"} role="toolbar" aria-label="Atomy recorder" {...drag}>
        {view.picking !== null ? (
          <Picking purpose={view.picking} />
        ) : view.attention === null ? (
          <>
            <Kind view={view} />
            <Actions view={view} />
            <div className="edge">
              <button
                className="ghost compact"
                aria-label="Expand recorder"
                aria-expanded="false"
                onClick={() => send({ type: "expand" })}
              >
                <Icon name="left" />
              </button>
            </div>
          </>
        ) : (
          <>
            <button className="primary" data-first aria-expanded="false" onClick={() => send({ type: "expand" })}>
              <Icon name="left" /> {view.attention}
            </button>
            {view.activity === "preparing" && (
              <button className="ghost" onClick={() => send({ type: "stop" })}>
                Cancel
              </button>
            )}
          </>
        )}
      </div>
      {view.notice !== null && (
        <p className="strip-notice" role="alert">
          {view.notice}
        </p>
      )}
    </div>
  );
}

function focusFirst(): void {
  const first = document.querySelector<HTMLElement>("[data-first]:not(:disabled)");
  (first ?? document.querySelector<HTMLElement>("button:not(:disabled)"))?.focus();
}

function StripSurface() {
  const view = useView("strip");
  const element = useReportedSize();
  return (
    <div ref={element} className="fit">
      {view !== null && <Strip view={view} />}
    </div>
  );
}

function ToastSurface() {
  const view = useView("toast");
  const element = useReportedSize();
  return (
    <div ref={element} className="fit" role="status">
      {view?.toast != null && <Toast toast={view.toast} />}
    </div>
  );
}

const showsToast = new URLSearchParams(location.hash.slice(1)).get("surface") === "toast";
createRoot(document.getElementById("root")!).render(showsToast ? <ToastSurface /> : <StripSurface />);
connect(focusFirst, () => void reportVisibleArea());
chrome.windows.onBoundsChanged.addListener(() => void reportVisibleArea());
