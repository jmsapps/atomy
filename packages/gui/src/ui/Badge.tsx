import { verdictWording } from "@atomy/core";
import { useId, useState, type ReactNode } from "react";
import { Icon } from "../recorder/Icon.js";

const TONES: Record<string, string> = { passed: "good", failed: "bad", blocked: "bad" };

export function VerdictBadge({ outcome, stale = false, ranVersion = null, explanation = null }: {
  outcome: string | null;
  stale?: boolean;
  ranVersion?: number | null;
  explanation?: string | null;
}): ReactNode {
  if (outcome === null) return <span className="badge">Not run</span>;
  const wording = verdictWording(outcome);
  const label = wording.charAt(0).toUpperCase() + wording.slice(1);
  const staleNote = `${label} on an earlier revision. Run it again for a current result.`;
  const tone = stale ? "" : (TONES[outcome] ?? "");
  const text = !stale ? label : ranVersion === null ? `${label} · old` : `${label} · v${ranVersion}`;
  if (explanation !== null) {
    return <ExplainedBadge tone={tone} text={text} explanation={stale ? `${explanation}\n${staleNote}` : explanation} />;
  }
  return <span className={`badge ${tone}`} title={stale ? staleNote : undefined}>{text}</span>;
}

const TIP_ROOM = 150;

function ExplainedBadge({ tone, text, explanation }: {
  tone: string;
  text: string;
  explanation: string;
}): ReactNode {
  const [open, setOpen] = useState(false);
  const [above, setAbove] = useState(false);
  const tip = useId();
  const show = (badge: HTMLElement): void => {
    const { top, bottom } = badge.getBoundingClientRect();
    const below = window.innerHeight - bottom;
    setAbove(below < TIP_ROOM && top > below);
    setOpen(true);
  };
  return (
    <span
      className="explained"
      onMouseEnter={(event) => show(event.currentTarget)}
      onMouseLeave={() => setOpen(false)}
      onFocus={(event) => show(event.currentTarget)}
      onBlur={() => setOpen(false)}
      onKeyDown={(event) => event.key === "Escape" && setOpen(false)}
    >
      <button
        type="button"
        className={`badge ${tone}`}
        aria-describedby={open ? tip : undefined}
        onClick={(event) => show(event.currentTarget)}
      >
        {text}
        <Icon name="info" />
      </button>
      {open && (
        <span className={`tip${above ? " above" : ""}`} role="tooltip" id={tip}>
          <span className="tip-text">{explanation}</span>
        </span>
      )}
    </span>
  );
}
