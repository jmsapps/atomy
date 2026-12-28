import type { ReactNode } from "react";

export function ReportFolder({ folder, busy, onOpen }: {
  folder: string;
  busy: boolean;
  onOpen(folder: string): void;
}): ReactNode {
  return (
    <div className="flex report-folder">
      <p role="status">Report folder: <code id="export-folder">{folder}</code></p>
      <button type="button" className="secondary" disabled={busy} onClick={() => onOpen(folder)}>
        Open folder
      </button>
    </div>
  );
}
