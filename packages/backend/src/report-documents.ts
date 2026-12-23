import {
  definitionToDraft,
  manualRows,
  verdictWording,
  type BlockResolver,
  type CaseDefinition,
  type DatasetDefinition,
} from "@atomy/core";
import type { StoredRun } from "./workspace-store.js";

export interface CaseContext {
  readonly tcid: string;
  readonly revisionNumber: number | null;
  readonly revisionId: string;
  readonly profile: string;
  readonly environmentLabel: string;
  readonly datasetLabel: string | null;
}

function escapeCell(value: string): string {
  return value.replace(/\|/g, "\\|").replace(/\n/g, "<br>");
}

function framingSentence(caption: string, required: readonly string[]): string {
  if (required.length === 0) return `Capture ${caption} in one frame.`;
  const names = required.join(" and ");
  return `Capture ${caption} in one frame, with ${names} fully visible together.`;
}

/**
 * DOC-02: the manual instructions for one case, from exactly the revision the runner
 * would use. Observed outcomes live in Results.md, never here.
 */
export function renderInstructions(
  definition: CaseDefinition,
  context: CaseContext,
  sources: { readonly resolveBlock?: BlockResolver; readonly dataset?: DatasetDefinition | null } = {},
): string {
  const draft = definitionToDraft(definition);
  const lines: string[] = [];

  lines.push(`# ${definition.id} — ${definition.name}`, "");
  lines.push(`- Case ID: ${definition.id}`);
  if (definition.reqId !== undefined) lines.push(`- Req ID: ${definition.reqId}`);
  lines.push(
    `- Revision: ${context.revisionNumber === null ? "unsaved" : `v${context.revisionNumber}`} (${context.revisionId})`,
  );
  lines.push(`- Profile: ${context.profile}`);
  lines.push(`- Environment: ${context.environmentLabel}`);
  if (context.datasetLabel !== null) lines.push(`- Dataset: ${context.datasetLabel}`);
  if (definition.description !== undefined) lines.push("", definition.description);

  if (definition.preconditions !== undefined && definition.preconditions.length > 0) {
    lines.push("", "## Preconditions", "");
    for (const precondition of definition.preconditions) lines.push(`- ${precondition}`);
  }

  const checkpoints = draft.sections
    .flatMap((section) => section.steps)
    .filter((step) => step.kind === "screenshot");

  for (const data of manualRows(definition, sources.resolveBlock, sources.dataset)) {
    lines.push("", data.rowId === null ? "## Instructions" : `## Instructions — row ${data.rowId}`, "");
    lines.push("| # | Section | Instruction | Expected result | Evidence |");
    lines.push("|---|---|---|---|---|");
    for (const row of data.steps) {
      const instruction = row.enabled ? row.instruction : `${row.instruction} (disabled)`;
      lines.push(
        `| ${row.number} | ${escapeCell(row.section)} | ${escapeCell(instruction)} | ${escapeCell(row.expected.join("\n"))} | ${escapeCell(row.evidence.join(", "))} |`,
      );
    }
  }

  if (checkpoints.length > 0) {
    lines.push("", "## Screenshot checkpoints", "");
    for (const checkpoint of checkpoints) {
      const caption = checkpoint.caption ?? "the current view";
      const required = (checkpoint.checkpoint?.required ?? []).map(
        (target) => target.name ?? target.label ?? "an element",
      );
      lines.push(`- **${checkpoint.id}** — ${framingSentence(caption, required)}`);
    }
  }

  return `${lines.join("\n")}\n`;
}

export interface EvidenceLink {
  readonly occurrence: string;
  readonly stepId: string;
  /** Relative to the case folder, or null when no image exists. */
  readonly path: string | null;
  readonly reason: string | null;
}

/** REPORT-01: everything recorded about one run of one case. */
export function renderResults(
  definition: CaseDefinition,
  run: StoredRun | null,
  context: CaseContext,
  evidence: readonly EvidenceLink[] = [],
): string {
  const lines: string[] = [];
  lines.push(`# ${definition.id} — results`, "");

  if (run === null) {
    lines.push(`- Case ID: ${definition.id}`);
    lines.push(`- Outcome: Not executed`);
    lines.push(`- Reason: this case was selected for the report but was not run`);
    lines.push("", "See `Instructions.md` for what this case asks for.", "");
    return `${lines.join("\n")}\n`;
  }

  lines.push(`- Run ID: ${run.runId}`);
  lines.push(`- Case ID: ${run.tcid}`);
  lines.push(`- Case UUID: ${run.caseUuid}`);
  lines.push(
    `- Revision: ${context.revisionNumber === null ? "unknown" : `v${context.revisionNumber}`} (${run.revisionId})`,
  );
  lines.push(`- Profile: ${context.profile}`);
  lines.push(`- Environment: ${run.environmentLabel}`);
  lines.push(`- Destination: ${run.baseUrl}`);
  lines.push(`- Started: ${run.startedAt}`);
  lines.push(`- Duration: ${run.durationMs} ms`);
  lines.push(`- Outcome: ${verdictWording(run.outcome)}`);
  if (run.reason !== null && run.reason !== "") lines.push(`- Reason: ${run.reason}`);
  if (run.stale) lines.push(`- Note: the case has changed since this run`);

  // A run recorded before these fields existed simply has nothing to say here.
  if (run.datasetRowId != null) lines.push(`- Dataset row: ${run.datasetRowId}`);
  if (run.profile != null) lines.push(`- Profile fingerprint: ${run.profile}`);
  for (const pin of run.blockPins ?? []) lines.push(`- Block occurrence: ${pin}`);

  lines.push("", "## Steps", "");
  lines.push("| Block | Occurrence | Instruction | Expected | Observed | Result | Duration | Evidence |");
  lines.push("|---|---|---|---|---|---|---|---|");

  const byOccurrence = new Map(evidence.map((entry) => [entry.occurrence, entry]));
  for (const step of run.steps) {
    const link = byOccurrence.get(step.occurrence);
    const cell =
      link === undefined
        ? ""
        : link.path !== null
          ? `[image](${link.path})`
          : `no image: ${link.reason ?? "not captured"}`;
    // REPORT-03: a reading and the reason behind it are different facts. A framing
    // warning names the landmarks that went missing, which the ratio alone does not.
    // A reason that only restates expected against observed adds nothing.
    const restatement =
      step.expected === undefined || step.observed === undefined
        ? undefined
        : `expected ${step.expected}, observed ${step.observed}`;
    const observed = [
      step.observed,
      step.reason === restatement ? undefined : step.reason,
    ]
      .filter((part) => part !== undefined && part !== "")
      .join(" — ");
    const result = step.errorCategory === undefined ? step.status : `${step.status} (${step.errorCategory})`;
    // DATA-04: the chain between the section and the leaf is the block boundary.
    const chain = step.occurrence.split("#")[0]!.split("/").slice(2, -1).join(" → ");
    lines.push(
      `| ${escapeCell(chain === "" ? "—" : chain)} | ${escapeCell(step.occurrence)} | ${escapeCell(step.instruction)} | ${escapeCell(step.expected ?? "")} | ${escapeCell(observed)} | ${result} | ${step.durationMs} ms | ${cell} |`,
    );
  }

  const missing = evidence.filter((entry) => entry.path === null);
  if (missing.length > 0) {
    lines.push("", "## Missing evidence", "");
    for (const entry of missing) {
      lines.push(`- **${entry.stepId}** — ${entry.reason ?? "no image was captured"}`);
    }
  }

  return `${lines.join("\n")}\n`;
}
