import type { LibraryCaseRow, RunDetailsEvent, RunSummaryMessage } from "@atomy/core";
import { useEffect, useState, type ReactNode } from "react";
import { useServerEvents, type Server } from "../manager/useServer.js";
import { VerdictBadge } from "../ui/Badge.js";
import { RunStepsTable } from "../workspace/RunResultPanel.js";

export function LastRun({ server, row }: { server: Server; row: LibraryCaseRow }): ReactNode {
  const { lastRun } = row;
  const runIds = lastRun?.runIds ?? [];
  const [details, setDetails] = useState<Readonly<Record<string, RunDetailsEvent>>>({});
  const [unavailable, setUnavailable] = useState<readonly string[]>([]);

  useServerEvents(server, (event) => {
    if (event.type !== "run-details" || !runIds.includes(event.summary.runId)) return;
    setDetails((held) => ({ ...held, [event.summary.runId]: event }));
  });

  useEffect(() => {
    if (!server.connected) return;
    let current = true;
    for (const runId of runIds) {
      void server.sendQuietly({ type: "read-run", runId }).then((reply) => {
        if (current && !reply.ok) setUnavailable((held) => [...held, runId]);
      });
    }
    return () => {
      current = false;
    };
  }, [server.connected]);

  if (lastRun === null) return <small className="last-run-empty">No runs yet.</small>;

  const facts = [
    ...(lastRun.revisionNumber === null ? [] : [`v${lastRun.revisionNumber}`]),
    new Date(lastRun.startedAt).toLocaleString(),
  ];
  const single = runIds.length === 1;

  return (
    <section className="sheet last-run" aria-label={`Last run for ${row.tcid}`}>
      <div className="last-run-head">
        <div className="flex">
          <h3>Last run</h3>
          <VerdictBadge outcome={lastRun.outcome} />
          <small>{facts.join(" · ")}</small>
        </div>
        {single && <Reason summary={lastRun} />}
      </div>
      {runIds.map((runId) => {
        const found = details[runId];
        if (found === undefined) {
          return (
            <p className="last-run-head" role="status" key={runId}>
              {unavailable.includes(runId) ? "The details of this run are no longer available." : "Loading…"}
            </p>
          );
        }
        const { summary, steps } = found;
        const label = single ? `Last run steps for ${row.tcid}` : `Last run steps for ${row.tcid}, row ${summary.datasetRowId}`;
        return (
          <div className="last-run-row" key={runId}>
            {!single && (
              <div className="last-run-head">
                <div className="flex">
                  <strong>Row {summary.datasetRowId}</strong>
                  <VerdictBadge outcome={summary.outcome} />
                </div>
                <Reason summary={summary} />
              </div>
            )}
            {steps.length > 0 && <RunStepsTable runId={runId} steps={steps} label={label} />}
          </div>
        );
      })}
    </section>
  );
}

function Reason({ summary }: { summary: RunSummaryMessage }): ReactNode {
  const reason = summary.explanation ?? summary.reason ?? "";
  if (reason === "") return null;
  return <p className={`multiline${summary.outcome === "failed" ? " error" : ""}`}>{reason}</p>;
}
