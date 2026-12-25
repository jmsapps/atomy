import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import type { Collection, Tool } from "../project/ProjectShell.js";
import { lastFocused } from "../ui/focus.js";

export type Place = "projects" | "settings" | Collection | Tool | "history" | "revisions" | "run" | "batch" | "editor";

interface Departure {
  readonly scroll: number;
  readonly control: string | null;
}

export interface Navigation {
  readonly place: Place;
  readonly previous: Place;
  readonly main: RefObject<HTMLElement>;
  go(place: Place, options?: { from?: readonly Place[]; without?: Place }): void;
  back(): void;
}

function describe(control: Element): string {
  return control.id || (control.getAttribute("aria-label") ?? control.textContent ?? "").trim();
}

function controlIn(root: HTMLElement | null, wanted: string): HTMLElement | undefined {
  return [...(root?.querySelectorAll<HTMLElement>("button, a, input, select, [role=option]") ?? [])].find(
    (control) => describe(control) === wanted,
  );
}

export function useNavigation(): Navigation {
  const [trail, setTrail] = useState<readonly Place[]>(["projects"]);
  const main = useRef<HTMLElement>(null);
  const departures = useRef(new Map<Place, Departure>());
  const returning = useRef(false);
  const place = trail.at(-1) ?? "projects";
  const arrived = useRef<Place>(place);

  const depart = (): void => {
    const active = lastFocused();
    departures.current.set(place, {
      scroll: window.scrollY,
      control: active !== null && main.current?.contains(active) === true ? describe(active) : null,
    });
  };

  useLayoutEffect(() => {
    if (arrived.current === place) return;
    arrived.current = place;
    const departure = returning.current ? departures.current.get(place) : undefined;
    returning.current = false;
    window.scrollTo(0, departure?.scroll ?? 0);
    const control = departure?.control == null ? undefined : controlIn(main.current, departure.control);
    if (control !== undefined) control.focus({ preventScroll: true });
    else if (main.current?.contains(document.activeElement) !== true) main.current?.focus({ preventScroll: true });
  }, [place]);

  return {
    place,
    previous: trail.at(-2) ?? "projects",
    main,
    go: (next, options = {}) => {
      depart();
      returning.current = false;
      setTrail((held) => [
        ...(options.from ?? held).filter((entry) => entry !== next && entry !== options.without),
        next,
      ]);
    },
    back: () => {
      returning.current = true;
      setTrail((held) => (held.length > 1 ? held.slice(0, -1) : held));
    },
  };
}
