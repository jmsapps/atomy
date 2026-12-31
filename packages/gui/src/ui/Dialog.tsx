import { useEffect, useId, useRef, type ReactNode } from "react";
import { lastFocused } from "./focus.js";

const FOCUSABLE = "a[href], button:enabled, input:enabled, select:enabled, textarea:enabled, summary";

export function Dialog({ title, size = "normal", onClose, children }: {
  title: string;
  size?: "normal" | "wide" | "picture";
  onClose(): void;
  children: ReactNode;
}): ReactNode {
  const heading = useId();
  const box = useRef<HTMLElement>(null);

  useEffect(() => {
    const opener = lastFocused();
    const first =
      box.current?.querySelector<HTMLElement>("[data-autofocus]") ??
      box.current?.querySelector<HTMLElement>("input:enabled, select:enabled, textarea:enabled") ??
      box.current;
    first?.focus();
    return () => {
      if (opener?.isConnected === true) opener.focus();
    };
  }, []);

  return (
    <div className="shade">
      <section
        ref={box}
        className={`sheet dialog ${size}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={heading}
        tabIndex={-1}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.stopPropagation();
            onClose();
          }
          if (event.key !== "Tab") return;
          const stops = [...event.currentTarget.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
            (node) => node.getClientRects().length > 0,
          );
          const edge = event.shiftKey ? stops[0] : stops.at(-1);
          if (document.activeElement !== edge && document.activeElement !== event.currentTarget) return;
          event.preventDefault();
          (event.shiftKey ? stops.at(-1) : stops[0])?.focus();
        }}
      >
        <h2 id={heading}>{title}</h2>
        {children}
      </section>
    </div>
  );
}
