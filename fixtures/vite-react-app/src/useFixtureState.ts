import { useSyncExternalStore } from "react";
import { getState, subscribe, type FixtureState } from "./store.js";

export function useFixtureState(): FixtureState {
  return useSyncExternalStore(subscribe, getState, getState);
}
