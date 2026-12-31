import type { CommandBody, LibraryCaseRow, MissingBinding, ValueConnection } from "@atomy/core";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { EnvironmentBar } from "./environments/EnvironmentBar.js";
import { EnvironmentSetup } from "./environments/EnvironmentSetup.js";
import { EnvironmentsPage } from "./environments/EnvironmentsPage.js";
import { BaseUrl, selectedEnvironment } from "./environments/selection.js";
import { useEnvironmentGate } from "./environments/useEnvironmentGate.js";
import { CaseEditor, type EditorFocus } from "./editor/CaseEditor.js";
import type { Address } from "./manager/addresses.js";
import { useAddress } from "./manager/useAddress.js";
import { useCaseEditing } from "./manager/useCaseEditing.js";
import { useCaseReveal } from "./manager/useCaseReveal.js";
import { useNavigation, type Place } from "./manager/useNavigation.js";
import { useProject } from "./manager/useProject.js";
import { useRuns } from "./manager/useRuns.js";
import { refusalOf, useServer, useServerEvents } from "./manager/useServer.js";
import { BatchPage } from "./project/BatchPage.js";
import { BlocksPage } from "./project/BlocksPage.js";
import { BrowserSettings } from "./project/BrowserSettings.js";
import { CasesPage, type Refusal } from "./project/CasesPage.js";
import { ExportBundle } from "./project/ExportBundle.js";
import { ImportBundle } from "./project/ImportBundle.js";
import { LastRun } from "./project/LastRun.js";
import { ProjectDetails } from "./project/ProjectDetails.js";
import { ProjectShell, type Collection } from "./project/ProjectShell.js";
import { ProjectsPage } from "./project/ProjectsPage.js";
import { RevisionsPage } from "./project/RevisionsPage.js";
import { RunPage } from "./project/RunPage.js";
import { ImportedRunReview, RunReview } from "./project/RunReview.js";
import { BatchList, CaseRuns } from "./project/RunsPage.js";
import { SuitesPage } from "./project/SuitesPage.js";
import { ToolPage } from "./project/ToolPage.js";
import { Icon } from "./recorder/Icon.js";
import { DataPanel } from "./workspace/DataPanel.js";
import { ConnectValuesDialog, RunValuesPanel, ValuesNotice } from "./workspace/ConnectValues.js";
import { SavedValuesPage } from "./workspace/SavedValuesPage.js";
import { VaultNotice } from "./workspace/VaultNotice.js";
import { useWorkspace } from "./workspace/useWorkspace.js";

const BACK_TO: Record<Place, string> = {
  projects: "Back to projects",
  settings: "Back to settings",
  cases: "Back to cases",
  blocks: "Back to blocks",
  suites: "Back to suites",
  environments: "Back to environments",
  details: "Back to project details",
  values: "Back to saved values",
  data: "Back to datasets",
  runs: "Back to run history",
  import: "Back to the import",
  export: "Back to the export",
  history: "Back to run history",
  revisions: "Back to revisions",
  run: "Back to the result",
  batch: "Back to all results",
  editor: "Back to the case",
};

const COLLECTIONS: ReadonlySet<Place> = new Set(["cases", "blocks", "suites"]);

function isCollection(place: Place): place is Collection {
  return COLLECTIONS.has(place);
}

export function EditorApp(): ReactNode {
  const server = useServer();
  const project = useProject(server);
  const workspace = useWorkspace();
  const { place, previous, main, wanted, seek, go, back } = useNavigation();
  const projectId = project.current?.id ?? null;
  const editing = useCaseEditing(server, workspace, projectId, back);
  const cases = useCaseReveal(projectId, project.cases, project.loaded);
  const [selected, setSelected] = useState<readonly string[]>([]);
  const [block, setBlock] = useState<string | null>(null);
  const [subject, setSubject] = useState<string | null>(null);
  const [focus, setFocus] = useState<EditorFocus | null>(null);
  const [offered, setOffered] = useState<{ uuid: string; name: string } | null>(null);
  const [connecting, setConnecting] = useState<string | null>(null);
  const [shownOutcome, setShownOutcome] = useState("");
  const lastBatch = useRef<string | null>(null);

  const { send, sendQuietly, setError, connected, busy } = server;
  const attempt = async (body: CommandBody): Promise<Refusal> => refusalOf(await sendQuietly(body));

  const navigate = async (next: Place, options?: Parameters<typeof go>[1]): Promise<void> => {
    if (place === "editor" && !(await editing.keepDraft())) return;
    setError("");
    go(next, options);
  };

  const goBack = async (): Promise<void> => {
    if (place === "editor" && !(await editing.keepDraft())) return;
    setError("");
    if (previous === "batch" && lastBatch.current !== null) runs.returnToBatch(lastBatch.current);
    back();
  };

  const environment = selectedEnvironment(project.current);
  const runs = useRuns(server, {
    projectId,
    environment,
    showing: place,
    cases: project.cases,
    onShow: (next, instead) => void navigate(next, instead === undefined ? undefined : { without: instead }),
    onRefused: () => void server.sendQuietly({ type: "list-credentials" }),
  });
  const gate = useEnvironmentGate(project.current, attempt);
  const { whenReady } = gate;
  const { view: run } = runs;
  const batchId = run?.kind === "batch" ? run.batchId : null;

  useEffect(() => {
    if (batchId === null || batchId === lastBatch.current) return;
    lastBatch.current = batchId;
    setShownOutcome("");
  }, [batchId]);

  useEffect(() => {
    setSelected([]);
    setBlock(null);
    setSubject(null);
    setOffered(null);
    setConnecting(null);
  }, [projectId]);

  const showCase = async (caseUuid: string): Promise<void> => {
    setOffered(null);
    if (!(await editing.keepDraft())) return;
    cases.reveal(caseUuid);
    go("cases", { from: ["projects"] });
  };

  useServerEvents(server, (event) => {
    if (event.type !== "show-case") return;
    if (editing.shared !== null && workspace.draft.dirty) setOffered({ uuid: event.caseUuid, name: event.name });
    else void showCase(event.caseUuid);
  });

  useEffect(() => {
    if (!connected) return;
    const address = new URL(location.href);
    const linked = address.searchParams.get("case");
    if (linked === null) return;
    address.searchParams.delete("case");
    window.history.replaceState(null, "", address);
    void showCase(linked);
  }, [connected]);

  const openEditor = async (caseUuid: string, at?: EditorFocus): Promise<void> => {
    if (!(await editing.open(caseUuid))) return;
    setFocus(at ?? null);
    await navigate("editor");
  };

  const enterProject = async (body: CommandBody): Promise<Refusal> => {
    const refusal = await attempt(body);
    if (refusal === null) go("cases", { from: ["projects"] });
    return refusal;
  };

  const vaultNotice = (
    <VaultNotice
      vault={project.vault}
      busy={busy}
      onUnlock={() => void send({ type: "unlock-vault" })}
      onCheckAgain={() => void send({ type: "list-credentials" })}
    />
  );

  const connection = {
    environmentName: environment?.name ?? "",
    entries: project.entries,
    values: project.values,
    vault: project.vault,
    vaultNotice,
    busy,
    onConnect: (values: readonly ValueConnection[]) => attempt({ type: "connect-values", values }),
  };

  const missingValues = (missing: readonly MissingBinding[], onRun: () => void, onCancel: () => void): ReactNode => (
    <RunValuesPanel {...connection} needs={missing} onRun={onRun} onCancel={onCancel} />
  );

  const needsOf = (caseUuid: string): readonly MissingBinding[] =>
    project.needs.filter((need) => need.caseUuids.includes(caseUuid));

  const valuesNotice = (caseUuid: string): ReactNode => (
    <ValuesNotice
      needs={needsOf(caseUuid)}
      usesValues={project.usingValues.includes(caseUuid)}
      vaultNotice={project.vault.state === "ready" ? null : vaultNotice}
      busy={busy}
      onConnect={() => setConnecting(caseUuid)}
    />
  );

  const closeConnecting = (caseUuid: string, connected: boolean): void => {
    setConnecting(null);
    window.requestAnimationFrame(() => {
      const holdsFocus = document.activeElement !== document.body && document.activeElement !== null;
      if (!connected && holdsFocus) return;
      const next =
        document.getElementById(`details-${caseUuid}`) ??
        document.querySelector<HTMLElement>("#case-editor [role='option'][aria-selected='true']") ??
        document.querySelector<HTMLElement>("#case-editor [role='option']");
      next?.focus({ preventScroll: true });
    });
  };

  const showing = (): Address => {
    if (place === "settings") return { page: "settings", projectId: previous === "projects" ? null : projectId, id: null };
    if (place === "projects") return { page: "projects", projectId: null, id: null };
    if (place === "editor" && editing.openCase === null) {
      return { page: "block", projectId, id: editing.shared?.block.uuid ?? null };
    }
    const ids: Partial<Record<Place, string | null>> = {
      editor: editing.openCase?.uuid ?? null,
      history: subject,
      revisions: subject,
      run: run?.kind === "case" ? (run.summary?.runId ?? null) : null,
      batch: batchId,
    };
    return { page: place, projectId, id: ids[place] ?? null };
  };

  useAddress(showing(), wanted, seek, async () => {
    if (place === "editor") {
      if (editing.shared !== null && workspace.draft.dirty) {
        setError("Save or discard your changes to this block before leaving it.");
        return false;
      }
      if (!(await editing.keepDraft())) return false;
      if (editing.shared !== null) editing.closeBlock();
    }
    setError("");
    return true;
  });

  const showItem = async (page: Address["page"], id: string): Promise<boolean> => {
    const underCases = { from: ["projects", "cases"] } as const;
    const listed = project.cases.some((row) => row.uuid === id);
    switch (page) {
      case "editor":
        if (!listed || !(await editing.open(id))) return false;
        setFocus(null);
        go("editor", underCases);
        return true;
      case "block": {
        const summary = project.blocks.find((entry) => entry.uuid === id);
        if (summary === undefined) return false;
        editing.editBlock(summary, null);
        go("editor", { from: ["projects", "blocks"] });
        return true;
      }
      case "history":
      case "revisions":
        if (!listed) return false;
        setSubject(id);
        if (page === "revisions") void send({ type: "list-history", caseUuid: id });
        go(page, underCases);
        return true;
      case "run":
        if ((run?.kind !== "case" || run.summary?.runId !== id) && !(await sendQuietly({ type: "open-run", runId: id })).ok) {
          return false;
        }
        go("run", underCases);
        return true;
      case "batch":
        if (!project.batches.some((batch) => batch.batchId === id)) return false;
        runs.returnToBatch(id);
        go("batch", underCases);
        return true;
      default:
        return false;
    }
  };

  const showAddress = async ({ page, id }: Address): Promise<void> => {
    if (id !== null) {
      if (await showItem(page, id)) return;
      setError("That page is no longer in this project.");
      go("cases", { from: ["projects"] });
    } else if (page !== "block") {
      go(page, { from: isCollection(page) ? ["projects"] : ["projects", "cases"] });
    }
  };

  const switchingFor = useRef<Address | null>(null);
  const showingFor = useRef<Address | null>(null);

  useEffect(() => {
    if (wanted === null || !connected || project.projects === null) return;
    if (wanted.projectId === null) {
      go(wanted.page === "settings" ? "settings" : "projects", { from: wanted.page === "settings" ? ["projects"] : [] });
      return;
    }
    if (wanted.projectId !== projectId) {
      if (switchingFor.current === wanted) return;
      switchingFor.current = wanted;
      void attempt({ type: "switch-project", projectId: wanted.projectId }).then((refusal) => {
        if (refusal === null) return;
        setError(refusal);
        go("projects", { from: [] });
      });
      return;
    }
    if (!project.complete || showingFor.current === wanted) return;
    showingFor.current = wanted;
    void showAddress(wanted);
  }, [wanted, connected, project.projects, projectId, project.complete]);

  const { current } = project;
  const subjectRow = project.cases.find((row) => row.uuid === subject);
  const about = (row: LibraryCaseRow, next: "history" | "revisions"): void => {
    setSubject(row.uuid);
    if (next === "revisions") void send({ type: "list-history", caseUuid: row.uuid });
    void navigate(next);
  };
  const recorderMode = editing.recorder?.mode;
  const environmentLocked = recorderMode !== undefined && recorderMode !== "idle";
  const environmentNamed = (id: string): string =>
    project.current?.environments.find((entry) => entry.id === id)?.name ?? "another environment";
  const interruptedEdits = project.recordings.flatMap((recording) => {
    const row = project.cases.find((entry) => entry.uuid === recording.caseUuid);
    return row === undefined ? [] : [{ ...recording, row }];
  });

  const casesPage = (): ReactNode => (
    <>
      {interruptedEdits.map(({ sessionId, environmentId, row }) => (
        <div className="notice warn split interrupted" role="status" key={sessionId}>
          <span>
            A recording for {row.tcid} was interrupted.
            {environmentId !== environment?.id && ` Switch to ${environmentNamed(environmentId)} to review it.`}
          </span>
          <span className="flex">
            <button
              type="button"
              className="ghost compact"
              disabled={busy}
              onClick={() => void send({ type: "discard-recording", sessionId })}
            >
              Discard
            </button>
            <button
              type="button"
              className="compact"
              disabled={busy || environmentId !== environment?.id}
              onClick={() => void openEditor(row.uuid).then(() => editing.recoverEdit(sessionId))}
            >
              Review
            </button>
          </span>
        </div>
      ))}
      <CasesPage
        cases={project.cases}
        groups={project.groups}
        suites={project.suites}
        loaded={project.loaded}
        needs={project.needs}
        usingValues={project.usingValues}
        vault={project.vault.state}
        valuesNotice={valuesNotice}
        lastRun={(row) => <LastRun key={(row.lastRun?.runIds ?? []).join()} server={server} row={row} />}
        view={cases.view}
        selected={selected}
        busy={busy}
        running={runs.running}
        onView={cases.change}
        onSelect={setSelected}
        onRun={(row) => whenReady(() => runs.runCase(row))}
        onRunMany={(selection) => whenReady(() => runs.runMany(selection))}
        onReview={(selection) => whenReady(() => runs.reviewMany(selection))}
        onSaveSuite={(name, caseUuids) => attempt({ type: "save-selection-suite", name, caseUuids })}
        onEdit={(caseUuid, stepId) => void openEditor(caseUuid, stepId === undefined ? undefined : { stepId })}
        onRename={(caseUuid, name) => attempt({ type: "rename-case", caseUuid, name })}
        onMove={(caseUuid, groupId) => attempt({ type: "move-case", caseUuid, groupId })}
        onMoveToNewGroup={(caseUuid, name) => attempt({ type: "move-case-to-new-group", caseUuid, name })}
        onDuplicate={(row, tcid) =>
          void send({ type: "duplicate-case", caseUuid: row.uuid, tcid, name: `${row.name} (copy)` })
        }
        onArchive={(row) => {
          setSelected((held) => held.filter((uuid) => uuid !== row.uuid));
          void send({ type: "archive-case", caseUuid: row.uuid, archived: !row.archived });
        }}
        onDelete={async (row) => {
          const refusal = await attempt({ type: "delete-case", caseUuid: row.uuid });
          if (refusal === null) {
            setSelected((held) => held.filter((uuid) => uuid !== row.uuid));
            editing.forget(row.uuid);
          }
          return refusal;
        }}
        onRevisions={(row) => about(row, "revisions")}
        onHistory={(row) => about(row, "history")}
        onCreateGroup={(name) => attempt({ type: "create-group", name })}
        onRenameGroup={(groupId, name) => attempt({ type: "rename-group", groupId, name })}
        onReorderGroups={(groupIds) => void send({ type: "reorder-groups", groupIds })}
        onReorderCases={(caseUuids) => void send({ type: "reorder-cases", caseUuids })}
        onRemoveGroup={(groupId, destinationGroupId) =>
          attempt({ type: "remove-group", groupId, destinationGroupId })
        }
      />
    </>
  );

  const collectionPage = (collection: Collection): ReactNode => {
    if (collection === "cases") return casesPage();
    if (collection === "suites") {
      return (
        <SuitesPage
          suites={project.suites}
          cases={project.cases}
          busy={busy}
          running={runs.running}
          onRun={(suite) =>
            whenReady(() =>
              runs.runMany({
                kind: "suite",
                suiteUuid: suite.uuid,
                entries: suite.entries.map(({ caseUuid, revisionId, follow }) =>
                  follow === true ? { caseUuid } : { caseUuid, revisionId },
                ),
              }),
            )
          }
          onSave={(suite, name, caseUuids) =>
            attempt({
              type: "save-selection-suite",
              name,
              caseUuids,
              suiteUuid: suite.uuid,
              expectedRevisionId: suite.revisionId,
            })
          }
        />
      );
    }
    return (
      <BlocksPage
        blocks={project.blocks}
        usage={project.usage}
        upgrade={project.upgrade}
        expanded={block}
        busy={busy}
        onExpand={(blockUuid) => {
          setBlock(blockUuid);
          if (blockUuid !== null) void sendQuietly({ type: "block-usage", blockUuid });
        }}
        onEdit={(summary) => {
          editing.editBlock(summary, null);
          void navigate("editor");
        }}
        onUpgrade={(summary, caseUuids) =>
          void send({
            type: "upgrade-block",
            blockUuid: summary.uuid,
            toRevisionId: summary.activeRevisionId,
            caseUuids,
          })
        }
        onRename={(blockUuid, name) => attempt({ type: "rename-block", blockUuid, name })}
        onDelete={(blockUuid) => attempt({ type: "delete-block", blockUuid })}
      />
    );
  };

  const tool = (page: Omit<Parameters<typeof ToolPage>[0], "back" | "onBack">): ReactNode => (
    <ToolPage back={BACK_TO[previous]} onBack={() => void goBack()} {...page} />
  );

  const screen = (): ReactNode => {
    if (place === "settings") {
      return tool({
        title: "Settings",
        children: (
          <BrowserSettings
            installations={project.browsers?.installations ?? []}
            settings={project.browsers?.settings ?? null}
            problem={project.browsers?.problem ?? null}
            windowOpen={project.windowOpen}
            busy={busy}
            onRefresh={() => void send({ type: "refresh-browsers" })}
            onSave={(choice) => attempt({ type: "select-browser", ...choice })}
          />
        ),
      });
    }
    if (place === "projects" && wanted !== null) return <p className="container" role="status">Opening…</p>;
    if (place === "projects" || current === null) {
      return (
        <ProjectsPage
          projects={project.projects}
          busy={busy || !connected}
          onCreate={(name) => enterProject({ type: "create-project", name })}
          onOpen={(id) =>
            void enterProject({ type: "switch-project", projectId: id }).then((refusal) => setError(refusal ?? ""))
          }
        />
      );
    }
    if (isCollection(place)) {
      return (
        <ProjectShell
          project={current}
          current={place}
          recording={recorderMode === "recording" ? "Recording" : recorderMode === "paused" ? "Paused" : null}
          environment={
            <EnvironmentBar
              project={current}
              locked={environmentLocked}
              connected={connected}
              canOpenBrowser={connected && !busy && !runs.running}
              onSelect={(environmentId) => void send({ type: "select-environment", environmentId })}
              onManage={() => void navigate("environments")}
              onOpenBrowser={() => whenReady(() => void send({ type: "open-browser" }))}
            />
          }
          onBack={() => void goBack()}
          onTool={(next) => void navigate(next)}
          onTab={(tab) => go(tab, { from: ["projects"] })}
          onDelete={async () => {
            const refusal = await attempt({ type: "delete-project", projectId: current.id });
            if (refusal === null) go("projects", { from: [] });
            setError(refusal ?? "");
          }}
        >
          {runs.live !== null && (
            <div className="notice split" role="status" id="run-underway">
              <span>
                {runs.live.projectId !== projectId
                  ? "A run in another project is still going."
                  : `${runs.live.target?.tcid ?? "A run"} is ${runs.paused === null ? "still running" : "paused"} in ${runs.live.environment?.name ?? "this project"}.`}
              </span>
              <span className="flex">
                {runs.live.projectId === projectId && (
                  <button type="button" className="ghost compact" onClick={runs.showLive}>Show run</button>
                )}
                <button type="button" className="secondary compact" onClick={runs.cancel}>Cancel run</button>
              </span>
            </div>
          )}
          {collectionPage(place)}
        </ProjectShell>
      );
    }
    switch (place) {
      case "environments":
        return tool({
          title: "Environments",
          subtitle: current.name,
          children: <EnvironmentsPage key={current.id} project={current} server={server} attempt={attempt} onOpenRun={runs.openRun} />,
        });
      case "details":
        return tool({
          title: "Project details",
          children: (
            <ProjectDetails
              key={current.id}
              project={current}
              onSave={async ({ name, description }) =>
                (name === current.name ? null : await attempt({ type: "rename-project", projectId: current.id, name })) ??
                (description === current.description
                  ? null
                  : await attempt({ type: "describe-project", projectId: current.id, description }))
              }
            />
          ),
        });
      case "values":
        return tool({
          children: (
            <SavedValuesPage
              projectName={current.name}
              environmentName={environment?.name ?? null}
              entries={project.entries}
              values={project.values}
              ready={project.vault.state === "ready"}
              authenticates={project.authenticates}
              notice={vaultNotice}
              revealed={project.revealed}
              onHide={project.hideRevealed}
              send={sendQuietly}
            />
          ),
        });
      case "data":
        return tool({
          title: "Datasets",
          narrow: false,
          children: (
            <DataPanel
              datasets={project.datasets}
              binding={previous === "editor" ? workspace.draft.dataset : undefined}
              canBind={previous === "editor"}
              onSearch={(query) => void sendQuietly({ type: "list-datasets", query })}
              onBind={({ uuid, activeRevisionId, id, name }, rows) => {
                workspace.bindDataset({ uuid, revisionId: activeRevisionId, id, name, rows });
                back();
              }}
              onUnbind={() => {
                workspace.bindDataset(null);
                back();
              }}
            />
          ),
        });
      case "runs":
        return tool({
          title: "Run history",
          subtitle: environment?.name,
          children: (
            <BatchList
              batches={project.batches.filter((batch) => new Set(batch.rows.map((row) => row.caseUuid)).size > 1)}
              onOpen={runs.openBatch}
            />
          ),
        });
      case "import":
        return tool({
          title: "Import project bundle",
          children: <ImportBundle onCancel={() => void goBack()} onImported={() => void sendQuietly({ type: "list-cases" })} />,
        });
      case "export":
        return tool({ title: "Export project bundle", children: <ExportBundle onCancel={() => void goBack()} /> });
      case "history":
        return subjectRow === undefined
          ? null
          : tool({
              title: "Run history",
              subtitle: [subjectRow.tcid, subjectRow.name, ...(environment === null ? [] : [environment.name])].join(" · "),
              children: (
                <CaseRuns
                  key={environment?.id}
                  row={subjectRow}
                  runs={project.runs}
                  busy={busy}
                  onFind={({ outcome, from }) =>
                    void sendQuietly({
                      type: "find-runs",
                      caseUuid: subjectRow.uuid,
                      ...(outcome === "" ? {} : { outcome }),
                      ...(from === "" ? {} : { from }),
                    })
                  }
                  onOpen={runs.openRun}
                />
              ),
            });
      case "revisions":
        return subjectRow === undefined
          ? null
          : tool({
              title: "Revisions",
              subtitle: `${subjectRow.tcid} · ${subjectRow.name}`,
              children: (
                <RevisionsPage
                  history={project.revisions?.caseUuid === subject ? project.revisions.history : []}
                  busy={busy}
                  onRestore={(revisionId) => {
                    editing.forget(subjectRow.uuid);
                    void send({ type: "restore-revision", caseUuid: subjectRow.uuid, revisionId }).then(() =>
                      sendQuietly({ type: "list-history", caseUuid: subjectRow.uuid }),
                    );
                  }}
                />
              ),
            });
      case "batch": {
        if (run === null) return null;
        const openBatchId = run.kind === "batch" ? run.batchId : lastBatch.current;
        const batch = project.batches.find((entry) => entry.batchId === openBatchId) ?? null;
        const live = project.progress !== null && project.progress.batchId === openBatchId;
        return (
          <BatchPage
            key={openBatchId}
            batch={batch}
            environment={run.kind === "batch" ? run.environment : null}
            running={runs.running}
            progress={live ? project.progress : null}
            shown={shownOutcome}
            back={BACK_TO[previous]}
            onBack={() => void goBack()}
            onShow={setShownOutcome}
            onOpenRun={runs.openRun}
            onCancel={runs.cancel}
          />
        );
      }
      case "run":
        return run?.kind !== "case" ? null : (
          <RunPage
            run={run}
            environment={runs.live?.environment ?? null}
            running={runs.running}
            paused={runs.paused}
            busy={busy}
            back={BACK_TO[previous]}
            vaultNotice={project.vault.state === "ready" ? null : vaultNotice}
            missingValues={missingValues(run.missing, runs.runAgain, () => void goBack())}
            onBack={() => void goBack()}
            onCancel={runs.cancel}
            onResume={runs.resume}
            onAgain={runs.runAgain}
            onEditStep={(stepId, occurrence) => void openEditor(run.target.caseUuid, { stepId, occurrence })}
          />
        );
      case "editor": {
        const row = project.cases.find((entry) => entry.uuid === editing.openCase?.uuid);
        return (
          <CaseEditor
            key={editing.shared?.block.uuid ?? editing.openCase?.uuid ?? "case"}
            server={server}
            editing={{ ...editing, recordAt: (at) => whenReady(() => editing.recordAt(at)) }}
            blocks={project.blocks}
            values={project.entries}
            groupName={project.groups.find((group) => group.id === row?.groupId)?.name ?? "Ungrouped"}
            back={BACK_TO[previous]}
            running={runs.running}
            valuesNotice={editing.openCase === null ? null : valuesNotice(editing.openCase.uuid)}
            focus={focus}
            onFocused={() => setFocus(null)}
            onBack={() => void goBack()}
            onChooseData={() => void navigate("data")}
            onRunThrough={(stepId) => {
              const { openCase } = editing;
              if (openCase === null) return;
              const target = { caseUuid: openCase.uuid, tcid: openCase.tcid, name: workspace.draft.title };
              whenReady(() => runs.runThrough(target, stepId));
            }}
          />
        );
      }
    }
  };

  return (
    <>
      <header className="app-header">
        <img className="brand" src="/atomy-logo.svg" alt="Atomy" />
        <span className="grow" />
        {server.state !== "open" && (
          <span className="badge warn" role="status" id="connection-state">
            {server.state === "connecting" ? "Connecting…" : "Disconnected. Restart Atomy, then reload this page."}
          </span>
        )}
        {place !== "settings" && (
          <button type="button" className="ghost" onClick={() => void navigate("settings")}>
            <img src="/settings.svg" alt="" width="19" height="19" />
            Settings
          </button>
        )}
      </header>
      {(server.error !== "" || offered !== null) && (
        <div className="strips">
          {server.error !== "" && (
            <div className="notice bad split" role="alert" id="editor-error">
              <span>{server.error}</span>
              <button type="button" className="ghost compact" aria-label="Dismiss" onClick={() => setError("")}>
                <Icon name="close" />
              </button>
            </div>
          )}
          {offered !== null && (
            <div className="notice warn split" role="status" id="offered-case">
              <span>{offered.name} was saved. Showing it discards your unsaved changes to this block.</span>
              <span className="flex">
                <button type="button" className="ghost compact" onClick={() => setOffered(null)}>Stay here</button>
                <button
                  type="button"
                  className="compact"
                  onClick={() => {
                    editing.closeBlock();
                    void showCase(offered.uuid);
                  }}
                >
                  Show the case
                </button>
              </span>
            </div>
          )}
        </div>
      )}
      <BaseUrl.Provider value={environment?.baseUrl ?? null}>
        <main ref={main} tabIndex={-1}>{screen()}</main>
      </BaseUrl.Provider>
      {gate.asking && current !== null && <EnvironmentSetup project={current} onAsk={gate.ask} onClose={gate.close} />}
      {connecting !== null && (
        <ConnectValuesDialog
          {...connection}
          needs={needsOf(connecting)}
          onDone={() => closeConnecting(connecting, true)}
          onClose={() => closeConnecting(connecting, false)}
        />
      )}
      {runs.review !== null && (
        <RunReview
          review={runs.review}
          busy={busy}
          running={runs.running}
          missingValues={missingValues(runs.review.preview.missing, runs.continueReview, runs.closeReview)}
          onApprove={runs.approveDestinations}
          onLaunch={runs.launchReviewed}
          onClose={runs.closeReview}
        />
      )}
      {runs.imported !== null && (
        <ImportedRunReview review={runs.imported} onApprove={runs.approveImported} onClose={runs.closeImported} />
      )}
    </>
  );
}
