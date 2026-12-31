import type { CommandBody, ProjectRow } from "@atomy/core";
import { useEffect, useState } from "react";
import type { Refusal } from "../project/CasesPage.js";
import { selectedEnvironment } from "./selection.js";

interface Waiting {
  readonly projectId: string;
  readonly answered: boolean;
  resume(): void;
}

export interface EnvironmentGate {
  readonly asking: boolean;
  whenReady(action: () => void): void;
  ask(body: CommandBody): Promise<Refusal>;
  close(): void;
}

export function useEnvironmentGate(project: ProjectRow | null, attempt: (body: CommandBody) => Promise<Refusal>): EnvironmentGate {
  const [waiting, setWaiting] = useState<Waiting | null>(null);
  const ready = selectedEnvironment(project)?.reviewed === true;

  useEffect(() => {
    if (waiting === null) return;
    if (waiting.projectId !== project?.id) return setWaiting(null);
    if (!waiting.answered || !ready) return;
    setWaiting(null);
    waiting.resume();
  }, [waiting, ready, project?.id]);

  return {
    asking: waiting !== null,
    whenReady: (action) => {
      if (ready) action();
      else if (project !== null) setWaiting({ projectId: project.id, answered: false, resume: action });
    },
    ask: async (body) => {
      const refusal = await attempt(body);
      if (refusal === null) setWaiting((held) => (held === null ? null : { ...held, answered: true }));
      return refusal;
    },
    close: () => setWaiting(null),
  };
}
