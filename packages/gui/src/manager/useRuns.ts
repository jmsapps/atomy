import type {
  CollectionPreviewEvent,
  CollectionSelection,
  CommandBody,
  LibraryCaseRow,
  RunStepMessage,
  RunSummaryMessage,
  MissingBinding,
} from "@atomy/core";
import { useEffect, useRef, useState } from "react";
import { refusalOf, useServerEvents, type Reply, type Server } from "./useServer.js";

export interface RunTarget {
  readonly caseUuid: string;
  readonly tcid: string;
  readonly name: string;
}

export interface CaseRun {
  readonly kind: "case";
  readonly target: RunTarget;
  readonly throughStepId: string | null;
  readonly summary: RunSummaryMessage | null;
  readonly steps: readonly RunStepMessage[];
  readonly progress: { readonly index: number; readonly total: number } | null;
  readonly past: boolean;
  readonly diagnostic: boolean;
  readonly revisionNumber: number | null;
  readonly missing: readonly MissingBinding[];
}

export interface BatchRun {
  readonly kind: "batch";
  readonly batchId: string | null;
  readonly environment: RunEnvironment | null;
}

export type RunView = CaseRun | BatchRun;

export interface ImportedReview {
  readonly target: RunTarget;
  readonly revisionId: string;
  readonly origin: string;
  readonly mappings: readonly { readonly field: string; readonly reference: string }[];
}

export interface CollectionReview {
  readonly selection: CollectionSelection;
  readonly preview: CollectionPreviewEvent;
}

export interface RunEnvironment {
  readonly id: string;
  readonly name: string;
  readonly baseUrl: string;
}

export interface LiveRun {
  readonly projectId: string | null;
  readonly environment: RunEnvironment | null;
  readonly target: RunTarget | null;
  readonly throughStepId: string | null;
}

export interface Runs {
  readonly view: RunView | null;
  readonly live: LiveRun | null;
  readonly running: boolean;
  readonly paused: string | null;
  readonly review: CollectionReview | null;
  readonly imported: ImportedReview | null;
  runCase(row: LibraryCaseRow): void;
  runThrough(target: RunTarget, stepId: string): void;
  runAgain(): void;
  approveImported(): void;
  closeImported(): void;
  runMany(selection: CollectionSelection): void;
  reviewMany(selection: CollectionSelection): void;
  approveDestinations(): void;
  launchReviewed(saveDrafts: boolean): void;
  continueReview(): void;
  closeReview(): void;
  resume(): void;
  cancel(): void;
  openRun(runId: string): void;
  openBatch(batchId: string): void;
  returnToBatch(batchId: string): void;
  showLive(): void;
}

function newRun(target: RunTarget, throughStepId: string | null): CaseRun {
  return {
    kind: "case",
    target,
    throughStepId,
    summary: null,
    steps: [],
    progress: null,
    past: false,
    diagnostic: throughStepId !== null,
    revisionNumber: null,
    missing: [],
  };
}

const REVIEW_PATH = "/case-package/run-review?";

function occurrenceOf(step: RunStepMessage): string {
  return step.occurrence ?? step.stepId;
}

function isClear(preview: CollectionPreviewEvent): boolean {
  return (
    preview.caseCount > 0 &&
    preview.problems.length === 0 &&
    preview.missing.length === 0 &&
    preview.approvals.length === 0 &&
    preview.members.every((member) => !member.hasDraft && member.blockers.length === 0)
  );
}

export function useRuns(server: Server, options: {
  projectId: string | null;
  environment: RunEnvironment | null;
  showing: string;
  cases: readonly LibraryCaseRow[];
  onShow(place: "run" | "batch", instead?: "run" | "batch"): void;
  onRefused(): void;
}): Runs {
  const [view, setView] = useState<RunView | null>(null);
  const [live, setLive] = useState<LiveRun | null>(null);
  const [paused, setPaused] = useState<string | null>(null);
  const [review, setReview] = useState<CollectionReview | null>(null);
  const [imported, setImported] = useState<ImportedReview | null>(null);
  const preview = useRef<CollectionPreviewEvent | null>(null);
  const launched = useRef(false);
  const launchedBatch = useRef<string | null>(null);
  const latest = useRef(options);
  latest.current = options;
  const { send, sendQuietly, setError } = server;

  useEffect(() => setView(null), [options.projectId]);

  useEffect(() => {
    setReview(null);
    setImported(null);
  }, [options.projectId, options.environment?.id]);

  const targetOf = (summary: RunSummaryMessage): RunTarget => {
    const row = latest.current.cases.find((entry) => entry.uuid === summary.caseUuid);
    return {
      caseUuid: summary.caseUuid ?? "",
      tcid: row?.tcid ?? summary.tcid ?? "",
      name: row?.name ?? summary.tcid ?? "Run",
    };
  };

  const updateCase = (caseUuid: string, change: Partial<CaseRun>): void =>
    setView((held) =>
      held?.kind === "case" && held.target.caseUuid === caseUuid && !held.past ? { ...held, ...change } : held,
    );

  useServerEvents(server, (event) => {
    switch (event.type) {
      case "collection-preview":
        preview.current = event;
        return;
      case "credentials-missing":
        return updateCase(event.caseUuid, { missing: event.missing });
      case "run-progress":
        return setView((held) =>
          held?.kind !== "case" || held.target.caseUuid !== event.caseUuid || held.past
            ? held
            : {
                ...held,
                progress: { index: event.index, total: event.total },
                steps: [...held.steps.filter((step) => occurrenceOf(step) !== occurrenceOf(event.step)), event.step],
              },
        );
      case "run-paused":
        return setPaused(event.instruction);
      case "run-finished":
        setPaused(null);
        return updateCase(event.caseUuid, {
          summary: event.summary,
          steps: event.steps,
          diagnostic: event.diagnostic,
          progress: null,
        });
      case "batch-progress":
        if (!launched.current) return;
        if (launchedBatch.current === event.batchId) return;
        launchedBatch.current = event.batchId;
        latest.current.onShow("batch", "run");
        return setView({ kind: "batch", batchId: event.batchId, environment: live?.environment ?? null });
      case "batches": {
        const batch = event.batches.find((entry) => entry.batchId === launchedBatch.current);
        if (batch === undefined || batch.finishedAt === null) return;
        launchedBatch.current = null;
        const [only, ...others] = batch.rows;
        if (only?.runId != null && others.length === 0 && latest.current.showing === "batch") openRun(only.runId, true);
        return;
      }
      case "run-opened":
        return setView({
          kind: "case",
          target: targetOf(event.summary),
          throughStepId: null,
          summary: event.summary,
          steps: event.steps,
          progress: null,
          past: true,
          diagnostic: false,
          revisionNumber: event.revisionNumber ?? null,
          missing: [],
        });
      default:
        return;
    }
  });

  const openRun = (runId: string, replacingBatch = false): void =>
    void send({ type: "open-run", runId }).then((reply) => {
      if (reply.ok) latest.current.onShow("run", replacingBatch ? "batch" : undefined);
    });

  const track = async (body: CommandBody, started: Pick<LiveRun, "target" | "throughStepId">): Promise<void> => {
    setLive({ projectId: latest.current.projectId, environment: latest.current.environment, ...started });
    launched.current = true;
    setError("");
    const reply: Reply = await sendQuietly(body);
    launched.current = false;
    setLive(null);
    setPaused(null);
    if (!reply.ok) setError(refusalOf(reply) ?? "");
    if (!reply.ok) latest.current.onRefused();
  };

  const start = (target: RunTarget, throughStepId: string | null): void => {
    if (launched.current) return;
    setView(newRun(target, throughStepId));
    latest.current.onShow("run");
    void track(
      { type: "run-case", caseUuid: target.caseUuid, ...(throughStepId === null ? {} : { throughStepId }) },
      { target, throughStepId },
    );
  };

  const reviewImported = async (target: RunTarget): Promise<boolean> => {
    const response = await fetch(
      REVIEW_PATH + new URLSearchParams({ case: target.caseUuid }),
    );
    const found = (await response.json()) as {
      required?: boolean;
      revisionId: string;
      origin: string;
      error?: string;
      credentialSteps: { field: string; reference: string }[];
    };
    if (!response.ok) throw new Error(found.error ?? "This case could not be prepared to run.");
    if (found.required !== true) return false;
    setImported({ target, revisionId: found.revisionId, origin: found.origin, mappings: found.credentialSteps });
    return true;
  };

  const runOne = (target: RunTarget): void => {
    setError("");
    void reviewImported(target)
      .then((waiting) => {
        if (!waiting) start(target, null);
      })
      .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : String(cause)));
  };

  const read = async (selection: CollectionSelection): Promise<CollectionPreviewEvent | null> => {
    preview.current = null;
    const reply = await send({ type: "preview-collection", selection });
    return reply.ok ? preview.current : null;
  };

  const launch = (token: string): void => {
    if (launched.current) return;
    setReview(null);
    setView({ kind: "batch", batchId: null, environment: latest.current.environment });
    latest.current.onShow("batch");
    void track({ type: "launch-collection", token, runSavedDrafts: true }, { target: null, throughStepId: null });
  };

  const reviewMany = async (selection: CollectionSelection, launchWhenClear: boolean): Promise<void> => {
    const found = await read(selection);
    if (found === null) return setReview(null);
    if (launchWhenClear && isClear(found)) launch(found.token);
    else setReview({ selection, preview: found });
  };

  return {
    view,
    live,
    running: live !== null,
    paused,
    review,
    imported,
    runCase: (row) => {
      if (row.hasDraft) void reviewMany({ kind: "case", caseUuid: row.uuid }, true);
      else runOne({ caseUuid: row.uuid, tcid: row.tcid, name: row.name });
    },
    runThrough: start,
    runAgain: () => {
      if (view?.kind !== "case") return;
      if (view.throughStepId === null) runOne(view.target);
      else start(view.target, view.throughStepId);
    },
    approveImported: () => {
      if (imported === null) return;
      const { target, revisionId, origin } = imported;
      const query = new URLSearchParams({
        case: target.caseUuid,
        revision: revisionId,
        origin,
      });
      setImported(null);
      void fetch(REVIEW_PATH + query, { method: "POST" }).then((response) => {
        if (response.ok) start(target, null);
        else setError("The case or its destination changed. Run it again to review it.");
      });
    },
    closeImported: () => setImported(null),
    runMany: (selection) => void reviewMany(selection, true),
    reviewMany: (selection) => void reviewMany(selection, false),
    approveDestinations: () => {
      if (review === null) return;
      void send({ type: "approve-collection", token: review.preview.token }).then(() =>
        reviewMany(review.selection, false),
      );
    },
    launchReviewed: (saveDrafts) => {
      if (review === null) return;
      if (!saveDrafts) return launch(review.preview.token);
      void send({
        type: "launch-collection",
        token: review.preview.token,
        runSavedDrafts: true,
        saveDrafts: true,
      }).then((reply) => {
        if (reply.ok) void reviewMany(review.selection, true);
      });
    },
    continueReview: () => {
      if (review !== null) void reviewMany(review.selection, true);
    },
    closeReview: () => setReview(null),
    resume: () => {
      setPaused(null);
      void sendQuietly({ type: "resume-run" });
    },
    cancel: () => void sendQuietly({ type: "cancel-run" }),
    openRun: (runId) => openRun(runId),
    returnToBatch: (batchId) => setView({ kind: "batch", batchId, environment: null }),
    showLive: () => {
      if (live === null) return;
      const { target, throughStepId } = live;
      if (target === null || launchedBatch.current !== null) {
        setView({ kind: "batch", batchId: launchedBatch.current, environment: live.environment });
        return latest.current.onShow("batch");
      }
      setView((held) =>
        held?.kind === "case" && held.target.caseUuid === target.caseUuid && !held.past
          ? held
          : newRun(target, throughStepId),
      );
      latest.current.onShow("run");
    },
    openBatch: (batchId) => {
      setView({ kind: "batch", batchId, environment: null });
      latest.current.onShow("batch");
    },
  };
}
