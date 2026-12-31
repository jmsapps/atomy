import type { BrowserChannel, BrowserInstallation, BrowserSettings as Settings } from "@atomy/core";
import { useEffect, useState, type ReactNode } from "react";

type Choice = Pick<Settings, "channel" | "viewport" | "replay">;

function support(installation: BrowserInstallation): string {
  if (!installation.available) return "Not installed on this computer.";
  const replay =
    installation.replayHeaded && installation.replayHeadless
      ? "both replay modes"
      : installation.replayHeaded
        ? "headed replay"
        : installation.replayHeadless
          ? "headless replay"
          : "";
  const modes = [installation.recording ? "recording" : "", replay].filter((mode) => mode !== "");
  return modes.length === 0 ? "Not verified on this computer." : `Supports ${modes.join(" and ")}.`;
}

export function BrowserSettings({ installations, settings, problem, windowOpen, busy, onRefresh, onSave }: {
  installations: readonly BrowserInstallation[];
  settings: Settings | null;
  problem: { readonly reason: string; readonly remedy: string } | null;
  windowOpen: boolean;
  busy: boolean;
  onRefresh(): void;
  onSave(choice: Choice): Promise<string | null>;
}): ReactNode {
  const [channel, setChannel] = useState<BrowserChannel>("chromium");
  const [width, setWidth] = useState("1280");
  const [height, setHeight] = useState("720");
  const [replay, setReplay] = useState<"headed" | "headless">("headed");
  const [outcome, setOutcome] = useState<{ saved: boolean; text: string } | null>(null);

  useEffect(() => {
    if (settings === null) return;
    setChannel(settings.channel);
    setWidth(String(settings.viewport.width));
    setHeight(String(settings.viewport.height));
    setReplay(settings.replay);
  }, [settings]);

  const chosen = installations.find((installation) => installation.channel === channel);
  const changed =
    settings !== null &&
    (settings.channel !== channel ||
      String(settings.viewport.width) !== width ||
      String(settings.viewport.height) !== height ||
      settings.replay !== replay);

  return (
    <section className="sheet pad stack" aria-labelledby="browser-heading">
      <h2 id="browser-heading">Browser</h2>
      <small>Applies across projects. Recording and setup always open a visible window.</small>
      {problem !== null && (
        <p className="notice bad" role="alert" id="browser-problem">
          {problem.reason} {problem.remedy}
        </p>
      )}
      <label>
        Browser
        <select
          id="browser-channel"
          value={channel}
          onChange={(event) => {
            setOutcome(null);
            setChannel(event.target.value as BrowserChannel);
          }}
        >
          {installations.map((installation) => (
            <option key={installation.channel} value={installation.channel}>
              {installation.label}
              {installation.available ? "" : " (not installed)"}
            </option>
          ))}
        </select>
        {chosen !== undefined && <small id="browser-support">{support(chosen)}</small>}
      </label>
      <div className="cols">
        <label>
          Viewport width
          <input name="viewport-width" type="text" inputMode="numeric" value={width} onChange={(event) => setWidth(event.target.value)} />
        </label>
        <label>
          Viewport height
          <input name="viewport-height" type="text" inputMode="numeric" value={height} onChange={(event) => setHeight(event.target.value)} />
        </label>
      </div>
      <label>
        Replay
        <select name="replay" value={replay} onChange={(event) => setReplay(event.target.value as "headed" | "headless")}>
          <option value="headed">Headed</option>
          <option value="headless">Headless</option>
        </select>
      </label>
      {outcome !== null && (
        <p className={outcome.saved ? "good-text" : "error"} role={outcome.saved ? "status" : "alert"}>{outcome.text}</p>
      )}
      <div className="split">
        <button type="button" className="ghost" disabled={busy} onClick={onRefresh}>Refresh browsers</button>
        <button
          type="button"
          disabled={busy || !changed}
          onClick={() => {
            void onSave({ channel, viewport: { width: Number(width), height: Number(height) }, replay }).then((refusal) =>
              setOutcome(
                refusal === null
                  ? { saved: true, text: windowOpen ? "Saved. Close the open browser window to start using it." : "Saved." }
                  : { saved: false, text: refusal },
              ),
            );
          }}
        >
          Save settings
        </button>
      </div>
    </section>
  );
}
