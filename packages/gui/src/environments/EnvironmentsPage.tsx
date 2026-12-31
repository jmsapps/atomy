import type { CommandBody, EnvironmentRowMessage, ProjectRow, RunSummaryMessage } from "@atomy/core";
import { useEffect, useState, type ReactNode } from "react";
import { useServerEvents, type Server } from "../manager/useServer.js";
import type { Refusal } from "../project/CasesPage.js";
import { RunRows } from "../project/RunsPage.js";
import { Dialog } from "../ui/Dialog.js";
import { EnvironmentForm } from "./EnvironmentForm.js";
import { OtherSites } from "./OtherSites.js";

type Asking =
  | { readonly kind: "add" }
  | { readonly kind: "edit" | "remove" | "results"; readonly environment: EnvironmentRowMessage };

const runCount = (runs: number): string => `${runs} ${runs === 1 ? "run" : "runs"}`;

export function EnvironmentsPage({ project, server, attempt, onOpenRun }: {
  project: ProjectRow;
  server: Server;
  attempt(body: CommandBody): Promise<Refusal>;
  onOpenRun(runId: string): void;
}): ReactNode {
  const [asking, setAsking] = useState<Asking | null>(null);
  const [refusal, setRefusal] = useState<Refusal>(null);
  const close = (): void => setAsking(null);
  const closeWhenDone = async (body: CommandBody): Promise<Refusal> => {
    const refused = await attempt(body);
    if (refused === null) close();
    return refused;
  };
  const { environments } = project;

  return (
    <div className="stack">
      {refusal !== null && <p className="notice bad" role="alert">{refusal}</p>}
      {environments.length === 0 ? (
        <section className="sheet pad">
          <h3>No environments yet</h3>
          <small>An environment is where your tests run, such as LOCAL or SIT. The same cases run in each one.</small>
        </section>
      ) : (
        <ul className="sheet rows" aria-label="Environments">
          {environments.map((environment) => (
            <li className="row environment-row" key={environment.id}>
              <span className="grow">
                <strong>{environment.name}</strong>
                <small>{environment.baseUrl}</small>
              </span>
              {environment.id === project.environmentId && <span className="badge good">Selected</span>}
              {environment.archived && <span className="badge">Archived</span>}
              {!environment.reviewed && !environment.archived && <span className="badge warn">Check before first use</span>}
              {environment.runs > 0 && (
                <button
                  type="button"
                  className="link"
                  aria-label={`Show ${runCount(environment.runs)} in ${environment.name}`}
                  onClick={() => setAsking({ kind: "results", environment })}
                >
                  {runCount(environment.runs)}
                </button>
              )}
              {environment.archived ? (
                <button
                  type="button"
                  className="ghost compact"
                  aria-label={`Restore ${environment.name}`}
                  onClick={() =>
                    void attempt({ type: "archive-environment", environmentId: environment.id, archived: false }).then(setRefusal)
                  }
                >
                  Restore
                </button>
              ) : (
                <button
                  type="button"
                  className="ghost compact"
                  aria-label={`Edit ${environment.name}`}
                  onClick={() => setAsking({ kind: "edit", environment })}
                >
                  Edit
                </button>
              )}
              <button
                type="button"
                className="ghost compact"
                aria-label={`Remove ${environment.name}`}
                onClick={() => setAsking({ kind: "remove", environment })}
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
      <div>
        <button type="button" onClick={() => setAsking({ kind: "add" })}>Add environment</button>
      </div>
      {environments.length > 0 && <OtherSites environments={environments} attempt={attempt} />}

      {asking?.kind === "add" && (
        <Dialog title="Add environment" onClose={close}>
          <EnvironmentForm action="Add environment" onCancel={close} onSave={(fields) => closeWhenDone({ type: "create-environment", sites: [], ...fields })} />
        </Dialog>
      )}
      {asking?.kind === "edit" && (
        <Dialog title={`Edit ${asking.environment.name}`} onClose={close}>
          <EnvironmentForm
            initial={asking.environment}
            action="Save"
            onCancel={close}
            onSave={(fields) => closeWhenDone({ type: "update-environment", environmentId: asking.environment.id, sites: asking.environment.sites, ...fields })}
          />
        </Dialog>
      )}
      {asking?.kind === "remove" && (
        <RemoveEnvironment environment={asking.environment} onClose={close} onRemove={closeWhenDone} />
      )}
      {asking?.kind === "results" && (
        <EnvironmentResults environment={asking.environment} server={server} onClose={close} onOpenRun={onOpenRun} />
      )}
    </div>
  );
}

function RemoveEnvironment({ environment, onClose, onRemove }: {
  environment: EnvironmentRowMessage;
  onClose(): void;
  onRemove(body: CommandBody): Promise<Refusal>;
}): ReactNode {
  const { id, name, runs, archived } = environment;
  const [permanent, setPermanent] = useState(false);
  const [refusal, setRefusal] = useState<Refusal>(null);
  const body: CommandBody = permanent
    ? { type: "delete-environment", environmentId: id }
    : { type: "archive-environment", environmentId: id, archived: true };

  return (
    <Dialog title={`Remove ${name}?`} onClose={onClose}>
      <form
        className="stack"
        onSubmit={(event) => {
          event.preventDefault();
          void onRemove(body).then(setRefusal);
        }}
      >
        <p>
          {archived
            ? `${name} is already archived. Its results stay readable and you can restore it.`
            : `${name} leaves the environment list. Its results stay readable and you can restore it later.`}
        </p>
        <label className="check">
          <input type="checkbox" name="permanently-delete" checked={permanent} onChange={(event) => setPermanent(event.target.checked)} />
          Permanently delete
        </label>
        {permanent && (
          <p className="notice bad" role="alert">
            {`This deletes ${name}${runs > 0 ? `, its ${runCount(runs)} with screenshots,` : ""} and its saved value connections. You can’t undo it. Cases, other environments, saved values and downloaded files stay.`}
          </p>
        )}
        {refusal !== null && <p className="error" role="alert">{refusal}</p>}
        <div className="split form-actions">
          <button type="button" className="ghost" data-autofocus onClick={onClose}>Cancel</button>
          <button type="submit" className={permanent ? "destructive" : ""} disabled={archived && !permanent}>
            {permanent ? "Delete permanently" : "Archive"}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

function EnvironmentResults({ environment, server, onClose, onOpenRun }: {
  environment: EnvironmentRowMessage;
  server: Server;
  onClose(): void;
  onOpenRun(runId: string): void;
}): ReactNode {
  const [runs, setRuns] = useState<readonly RunSummaryMessage[] | null>(null);
  useServerEvents(server, (event) => {
    if (event.type === "runs-found" && event.environmentId === environment.id) setRuns(event.runs);
  });
  useEffect(() => {
    void server.sendQuietly({ type: "find-runs", environmentId: environment.id });
  }, [environment.id]);

  return (
    <Dialog title={`Runs in ${environment.name}`} size="wide" onClose={onClose}>
      {runs === null ? <p role="status">Loading…</p> : <RunRows runs={runs} busy={false} named onOpen={onOpenRun} />}
      <div className="split form-actions">
        <button type="button" className="ghost" onClick={onClose}>Close</button>
        <span />
      </div>
    </Dialog>
  );
}
