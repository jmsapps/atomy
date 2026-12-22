import type { BrowserChannel, BrowserInstallation, BrowserSettings } from "@atomy/core";
import { useEffect, useState, type ReactNode } from "react";

export interface BrowserPanelProps {
  readonly installations: readonly BrowserInstallation[];
  readonly settings: BrowserSettings | null;
  readonly platform: string;
  readonly problem: { readonly reason: string; readonly remedy: string } | null;
  readonly busy: boolean;
  onRefresh(): void;
  onSelect(settings: {
    channel: BrowserChannel;
    viewport: { width: number; height: number };
    replay: "headed" | "headless";
  }): void;
}

function support(installation: BrowserInstallation): string {
  if (!installation.available) return "not installed";
  const modes = [
    installation.recording ? "recording" : "",
    installation.replayHeaded ? "replay headed" : "",
    installation.replayHeadless ? "replay headless" : "",
  ].filter((entry) => entry !== "");
  return modes.length === 0 ? "no verified mode" : modes.join(", ");
}

export function BrowserPanel(props: BrowserPanelProps): ReactNode {
  const [channel, setChannel] = useState<BrowserChannel>("chromium");
  const [width, setWidth] = useState("1280");
  const [height, setHeight] = useState("720");
  const [replay, setReplay] = useState<"headed" | "headless">("headed");

  const settings = props.settings;
  useEffect(() => {
    if (settings === null) return;
    setChannel(settings.channel);
    setWidth(String(settings.viewport.width));
    setHeight(String(settings.viewport.height));
    setReplay(settings.replay);
  }, [settings]);

  const changed =
    settings !== null &&
    (settings.channel !== channel ||
      String(settings.viewport.width) !== width ||
      String(settings.viewport.height) !== height ||
      settings.replay !== replay);

  return (
    <section className="panel" aria-labelledby="browser-heading" role="region" aria-label="Browser">
      <div className="panel-head">
        <h2 id="browser-heading">Browser</h2>
        <span className="muted" id="browser-platform">
          {props.platform}
        </span>
      </div>

      {props.problem !== null && (
        <p className="error" role="alert" id="browser-problem">
          {props.problem.reason} {props.problem.remedy}
        </p>
      )}

      <table className="grid" aria-label="Detected browsers">
        <thead>
          <tr>
            <th scope="col">Browser</th>
            <th scope="col">Where</th>
            <th scope="col">Verified for</th>
            <th scope="col">Build</th>
          </tr>
        </thead>
        <tbody>
          {props.installations.map((installation) => (
            <tr key={installation.channel}>
              <td>{installation.label}</td>
              <td className="muted">{installation.source}</td>
              <td className="muted">{support(installation)}</td>
              <td className="muted">{installation.build ?? "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <div className="field">
        <label htmlFor="browser-channel">Browser</label>
        <select
          id="browser-channel"
          value={channel}
          onChange={(event) => setChannel(event.target.value as BrowserChannel)}
        >
          {props.installations.map((installation) => (
            <option key={installation.channel} value={installation.channel}>
              {installation.label}
              {installation.available ? "" : " (not installed)"}
            </option>
          ))}
        </select>
      </div>

      <div className="field">
        <label htmlFor="browser-width">Viewport width</label>
        <input
          id="browser-width"
          type="text"
          inputMode="numeric"
          value={width}
          onChange={(event) => setWidth(event.target.value)}
        />
      </div>

      <div className="field">
        <label htmlFor="browser-height">Viewport height</label>
        <input
          id="browser-height"
          type="text"
          inputMode="numeric"
          value={height}
          onChange={(event) => setHeight(event.target.value)}
        />
      </div>

      <div className="field">
        <label htmlFor="browser-replay">Replay</label>
        <select
          id="browser-replay"
          value={replay}
          onChange={(event) => setReplay(event.target.value as "headed" | "headless")}
        >
          <option value="headed">Headed</option>
          <option value="headless">Headless</option>
        </select>
      </div>

      <p className="muted" id="browser-authoring">
        Recording and setup replay always use a headed window.
      </p>

      <div className="actions">
        <button
          id="use-browser"
          type="button"
          disabled={props.busy || !changed}
          onClick={() =>
            props.onSelect({
              channel,
              viewport: { width: Number(width), height: Number(height) },
              replay,
            })
          }
        >
          Use this browser
        </button>
        <button
          id="refresh-browsers"
          type="button"
          className="secondary"
          disabled={props.busy}
          onClick={props.onRefresh}
        >
          Refresh
        </button>
      </div>
    </section>
  );
}
