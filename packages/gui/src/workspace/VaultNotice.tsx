import type { VaultState } from "@atomy/core";
import type { ReactNode } from "react";

export interface VaultView {
  readonly state: VaultState;
  readonly reason: string | null;
}

const TITLES: Record<Exclude<VaultState, "ready">, string> = {
  locked: "Your keychain is locked",
  unavailable: "Saved values can’t be reached",
  unsupported: "Saved values aren’t available on this computer",
};

export function VaultNotice({ vault, busy, onUnlock, onCheckAgain }: {
  vault: VaultView;
  busy: boolean;
  onUnlock(): void;
  onCheckAgain(): void;
}): ReactNode {
  if (vault.state === "ready") return null;
  return (
    <div className="vault-notice" role="status" aria-label={TITLES[vault.state]}>
      <strong>{TITLES[vault.state]}</strong>
      <p>{vault.reason}</p>
      {vault.state === "locked" && (
        <button type="button" disabled={busy} onClick={onUnlock}>
          {busy ? "Waiting for macOS…" : "Unlock"}
        </button>
      )}
      {vault.state === "unavailable" && (
        <button type="button" disabled={busy} onClick={onCheckAgain}>
          {busy ? "Checking…" : "Check again"}
        </button>
      )}
    </div>
  );
}
