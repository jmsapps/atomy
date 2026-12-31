import { useEffect, useRef } from "react";
import { addressAt, pathOf, type Address } from "./addresses.js";

export function useAddress(
  shown: Address,
  wanted: Address | null,
  seek: (address: Address) => void,
  mayLeave: () => Promise<boolean>,
): void {
  const path = pathOf(shown);
  const restoring = useRef(wanted !== null);
  const latest = useRef({ path, seek, mayLeave });
  latest.current = { path, seek, mayLeave };

  useEffect(() => {
    if (wanted !== null || path === null) return;
    if (path !== location.pathname) {
      const change = restoring.current ? "replaceState" : "pushState";
      window.history[change](null, "", path + location.search);
    }
    restoring.current = false;
  }, [path, wanted]);

  useEffect(() => {
    const follow = async (): Promise<void> => {
      if (await latest.current.mayLeave()) {
        restoring.current = true;
        latest.current.seek(addressAt(location.pathname));
      } else if (latest.current.path !== null) {
        window.history.pushState(null, "", latest.current.path + location.search);
      }
    };
    const listener = (): void => void follow();
    window.addEventListener("popstate", listener);
    return () => window.removeEventListener("popstate", listener);
  }, []);
}
