import { useSyncExternalStore } from "react";
import { getState, subscribe, variationsFromSearch, type FixtureState } from "./store.js";

export function useFixtureState(): FixtureState {
  const state = useSyncExternalStore(subscribe, getState, getState);
  const requested = variationsFromSearch(
    typeof window === "undefined" ? "" : window.location.search,
  );
  return Object.keys(requested).length === 0
    ? state
    : { ...state, variations: { ...state.variations, ...requested } };
}
