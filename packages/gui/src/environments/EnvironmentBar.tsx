import type { ProjectRow } from "@atomy/core";
import type { ReactNode } from "react";
import { Icon } from "../recorder/Icon.js";
import { Menu } from "../ui/Menu.js";
import { activeEnvironments, selectedEnvironment } from "./selection.js";

export function EnvironmentBar({ project, locked, connected, canOpenBrowser, onSelect, onManage, onOpenBrowser }: {
  project: ProjectRow;
  locked: boolean;
  connected: boolean;
  canOpenBrowser: boolean;
  onSelect(environmentId: string): void;
  onManage(): void;
  onOpenBrowser(): void;
}): ReactNode {
  const selected = selectedEnvironment(project);
  const active = activeEnvironments(project);
  const unchosen = active.length === 0 ? "Add an environment to open the browser or run cases." : "Choose an environment to open the browser or run cases.";

  return (
    <div className="split environment-bar">
      <div className="flex grow">
        <span className="field-label" aria-hidden="true">Environment</span>
        <Menu
          align="left"
          className="secondary"
          label={<span className="environment-name">{selected?.name ?? "Choose…"}</span>}
          name={`Environment: ${selected?.name ?? "none selected"}`}
          disabled={locked || !connected}
          items={[
            ...active.map(({ id, name, baseUrl }) => ({
              label: name,
              hint: id === selected?.id ? "Selected" : baseUrl,
              onSelect: () => onSelect(id),
            })),
            { label: "Manage environments", divided: active.length > 0, onSelect: onManage },
          ]}
        />
        <span className="environment-url" id="environment-url" title={selected?.baseUrl}>
          {selected?.baseUrl ?? unchosen}
          {locked && <small>Finish or cancel the recording to switch.</small>}
        </span>
      </div>
      <button type="button" id="open-browser" disabled={!canOpenBrowser} onClick={onOpenBrowser}>
        <Icon name="browser" />
        Open browser
      </button>
    </div>
  );
}
