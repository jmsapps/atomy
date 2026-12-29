import type {
  BatchesEvent,
  BatchProgressEvent,
  BlockSummary,
  BlockUpgradedEvent,
  BlockUsageEntry,
  BrowserInstallation,
  BrowserSettings,
  CollectionsEvent,
  CredentialEntry,
  DatasetSummary,
  LibraryCaseRow,
  LibraryGroupRow,
  ProjectRow,
  RecoverableRecording,
  RevisionSummary,
  RunSummaryMessage,
  ValueNeed,
} from "@atomy/core";
import { useCallback, useEffect, useState } from "react";
import type { VaultView } from "../workspace/VaultNotice.js";
import { useServerEvents, type Server } from "./useServer.js";

export interface ExportResult {
  readonly folder: string;
  readonly workbook: string;
  readonly cases: readonly { tcid: string; folder: string; images: number }[];
}

interface Browsers {
  readonly installations: readonly BrowserInstallation[];
  readonly settings: BrowserSettings;
  readonly problem: { readonly reason: string; readonly remedy: string } | null;
}

interface ProjectContents {
  readonly projectId: string | null;
  readonly complete: boolean;
  readonly cases: readonly LibraryCaseRow[];
  readonly groups: readonly LibraryGroupRow[];
  readonly loaded: boolean;
  readonly suites: CollectionsEvent["suites"];
  readonly batches: BatchesEvent["batches"];
  readonly blocks: readonly BlockSummary[];
  readonly usage: Readonly<Record<string, readonly BlockUsageEntry[]>>;
  readonly upgrade: BlockUpgradedEvent | null;
  readonly datasets: readonly DatasetSummary[];
  readonly revisions: { readonly caseUuid: string; readonly history: readonly RevisionSummary[] } | null;
  readonly runs: readonly RunSummaryMessage[];
  readonly recordings: readonly RecoverableRecording[];
  readonly needs: readonly ValueNeed[];
  readonly usingValues: readonly string[];
}

const EMPTY: ProjectContents = {
  projectId: null,
  complete: false,
  cases: [],
  groups: [],
  loaded: false,
  suites: [],
  batches: [],
  blocks: [],
  usage: {},
  upgrade: null,
  datasets: [],
  revisions: null,
  runs: [],
  recordings: [],
  needs: [],
  usingValues: [],
};

export interface ProjectState extends ProjectContents {
  readonly projects: readonly ProjectRow[] | null;
  readonly current: ProjectRow | null;
  readonly progress: BatchProgressEvent | null;
  readonly values: readonly CredentialEntry[];
  readonly vault: VaultView;
  readonly authenticates: boolean;
  readonly revealed: { readonly valueId: string; readonly value: string } | null;
  readonly browsers: Browsers | null;
  readonly windowOpen: boolean;
  readonly exporting: { readonly done: number; readonly total: number; readonly tcid: string } | null;
  readonly exported: ExportResult | null;
  hideRevealed(): void;
  clearExport(): void;
}

export function useProject(server: Server): ProjectState {
  const [projects, setProjects] = useState<readonly ProjectRow[] | null>(null);
  const [contents, setContents] = useState<ProjectContents>(EMPTY);
  const [progress, setProgress] = useState<BatchProgressEvent | null>(null);
  const [values, setValues] = useState<readonly CredentialEntry[]>([]);
  const [vault, setVault] = useState<VaultView>({ state: "ready", reason: null });
  const [authenticates, setAuthenticates] = useState(true);
  const [revealed, setRevealed] = useState<ProjectState["revealed"]>(null);
  const [browsers, setBrowsers] = useState<Browsers | null>(null);
  const [windowOpen, setWindowOpen] = useState(false);
  const [exporting, setExporting] = useState<ProjectState["exporting"]>(null);
  const [exported, setExported] = useState<ExportResult | null>(null);

  const keep = (change: Partial<ProjectContents>): void =>
    setContents((held) => ({ ...held, ...change }));

  const current = projects?.find((project) => project.current) ?? null;
  const projectId = current?.id ?? null;

  useServerEvents(server, (event) => {
    switch (event.type) {
      case "projects":
        return setProjects(event.projects);
      case "library":
        keep({ cases: event.cases, groups: event.groups ?? [], loaded: true });
        void Promise.all([
          server.sendQuietly({ type: "list-collections" }),
          server.sendQuietly({ type: "list-batches" }),
          server.sendQuietly({ type: "list-blocks" }),
        ]).then(() =>
          setContents((held) => (held.loaded && held.projectId === projectId ? { ...held, complete: true } : held)),
        );
        return;
      case "collections":
        return keep({ suites: event.suites });
      case "batches":
        return keep({ batches: event.batches });
      case "batch-progress":
        setProgress(event);
        if (event.completed === 0) void server.sendQuietly({ type: "list-batches" });
        return;
      case "collection-finished":
        return setProgress(null);
      case "blocks":
        return keep({ blocks: event.blocks });
      case "block-usage":
        return setContents((held) => ({
          ...held,
          usage: { ...held.usage, [event.blockUuid]: event.entries },
        }));
      case "block-upgraded":
        return keep({ upgrade: event });
      case "datasets":
        return keep({ datasets: event.datasets });
      case "revisions":
        return keep({ revisions: { caseUuid: event.caseUuid, history: event.history } });
      case "runs-found":
        return keep({ runs: event.runs });
      case "recordings":
        return keep({ recordings: event.recordings });
      case "value-readiness":
        return keep({ needs: event.needs, usingValues: event.using });
      case "credentials":
        setValues(event.entries);
        setVault(event.vault);
        return setAuthenticates(event.authenticates);
      case "credential-revealed":
        return setRevealed({ valueId: event.valueId, value: event.value });
      case "browsers":
        return setBrowsers(event);
      case "status":
        return setWindowOpen(event.target === "open");
      case "export-progress":
        return setExporting(event);
      case "export-finished":
        setExporting(null);
        return setExported(event);
      default:
        return;
    }
  });

  const hideRevealed = useCallback(() => setRevealed(null), []);
  const clearExport = useCallback(() => setExported(null), []);
  const { connected, sendQuietly } = server;

  useEffect(() => {
    if (connected) void sendQuietly({ type: "list-projects" });
  }, [connected, sendQuietly]);

  useEffect(() => {
    setContents({ ...EMPTY, projectId });
    setProgress(null);
    setExported(null);
    if (!connected || projectId === null) return;
    void sendQuietly({ type: "list-cases" });
    void sendQuietly({ type: "list-datasets" });
    void sendQuietly({ type: "list-credentials" });
  }, [connected, projectId, sendQuietly]);

  return {
    ...contents,
    complete: contents.complete && contents.projectId === projectId,
    projects,
    current,
    progress,
    values,
    vault,
    authenticates,
    revealed,
    browsers,
    windowOpen,
    exporting,
    exported,
    hideRevealed,
    clearExport,
  };
}
