import { verdictWording } from "@atomy/core";
import type { ReactNode } from "react";

const TONES: Record<string, string> = { passed: "good", failed: "bad", blocked: "bad" };

export function VerdictBadge({ outcome, stale = false }: { outcome: string | null; stale?: boolean }): ReactNode {
  if (outcome === null) return <span className="badge">Not run</span>;
  const wording = verdictWording(outcome);
  const label = wording.charAt(0).toUpperCase() + wording.slice(1);
  return stale ? (
    <span className="badge" title={`${label} on an earlier revision. Run it again for a current result.`}>
      {label} · old
    </span>
  ) : (
    <span className={`badge ${TONES[outcome] ?? ""}`}>{label}</span>
  );
}
