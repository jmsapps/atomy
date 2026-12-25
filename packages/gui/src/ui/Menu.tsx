import { useEffect, useRef, useState, type ReactNode } from "react";
import { Icon } from "../recorder/Icon.js";

export interface MenuItem {
  readonly label: string;
  readonly hint?: string | undefined;
  readonly disabled?: boolean;
  readonly danger?: boolean;
  readonly divided?: boolean;
  onSelect(): void;
}

export function Menu({ label, name, items, className = "ghost", align = "right", disabled = false }: {
  label: ReactNode;
  name?: string;
  items: readonly MenuItem[];
  className?: string;
  align?: "left" | "right";
  disabled?: boolean;
}): ReactNode {
  const [open, setOpen] = useState(false);
  const [placement, setPlacement] = useState({ above: false, room: 400 });
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  const entries = (): HTMLButtonElement[] =>
    [...(root.current?.querySelectorAll<HTMLButtonElement>("[role=menuitem]:enabled") ?? [])];

  useEffect(() => {
    if (!open) return;
    entries()[0]?.focus();
    const dismiss = (event: PointerEvent): void => {
      if (root.current?.contains(event.target as Node) !== true) setOpen(false);
    };
    document.addEventListener("pointerdown", dismiss);
    return () => document.removeEventListener("pointerdown", dismiss);
  }, [open]);

  const close = (): void => {
    setOpen(false);
    trigger.current?.focus();
  };

  return (
    <div
      className="menu"
      ref={root}
      onKeyDown={(event) => {
        if (!open) return;
        event.stopPropagation();
        if (event.key === "Escape") return close();
        if (event.key === "Tab") return setOpen(false);
        if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
        event.preventDefault();
        const all = entries();
        const at = all.indexOf(document.activeElement as HTMLButtonElement);
        all[(at + (event.key === "ArrowDown" ? 1 : -1) + all.length) % all.length]?.focus();
      }}
    >
      <button
        ref={trigger}
        type="button"
        className={className}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={name}
        disabled={disabled}
        onClick={(event) => {
          const { top, bottom } = event.currentTarget.getBoundingClientRect();
          const below = window.innerHeight - bottom;
          const above = below < items.length * 38 + 24 && top > below;
          setPlacement({ above, room: (above ? top : below) - 16 });
          setOpen(!open);
        }}
      >
        {label} <Icon name="down" />
      </button>
      {open && (
        <div className={`menu-list ${align}${placement.above ? " above" : ""}`} style={{ maxHeight: placement.room }} role="menu">
          {items.map((item) => (
            <button
              key={item.label}
              type="button"
              role="menuitem"
              className={`${item.danger === true ? "danger" : ""}${item.divided === true ? " divided" : ""}`}
              disabled={item.disabled === true}
              aria-label={item.label}
              onClick={() => {
                close();
                item.onSelect();
              }}
            >
              {item.label}
              {item.hint !== undefined && <small>{item.hint}</small>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
