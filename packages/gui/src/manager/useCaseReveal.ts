import type { LibraryCaseRow } from "@atomy/core";
import { useEffect, useRef, useState } from "react";
import { INITIAL_CASES_VIEW, matches, type CasesView } from "../project/CasesPage.js";

export interface CaseReveal {
  readonly view: CasesView;
  change(change: Partial<CasesView>): void;
  reveal(caseUuid: string): void;
}

export function useCaseReveal(projectId: string | null, cases: readonly LibraryCaseRow[], loaded: boolean): CaseReveal {
  const [view, setView] = useState(INITIAL_CASES_VIEW);
  const [wanted, setWanted] = useState<string | null>(null);
  const known = useRef<ReadonlySet<string> | null>(null);

  const change = (next: Partial<CasesView>): void => setView((held) => ({ ...held, ...next }));

  const show = (row: LibraryCaseRow, focus: boolean): void =>
    setView((held) => {
      const earlier = held.revealed?.caseUuid === row.uuid ? held.revealed.hiddenBy : "";
      const excluded = held.query.trim() !== "" && !matches(row, held.query);
      return {
        ...held,
        query: excluded ? "" : held.query,
        collapsed: held.collapsed.filter((id) => id !== (row.groupId ?? "ungrouped")),
        showArchived: held.showArchived || row.archived,
        revealed: { caseUuid: row.uuid, focus, hiddenBy: excluded ? held.query : earlier },
      };
    });

  useEffect(() => {
    known.current = null;
    setView(INITIAL_CASES_VIEW);
  }, [projectId]);

  useEffect(() => {
    if (!loaded) return;
    const added = known.current === null ? [] : cases.filter((row) => known.current?.has(row.uuid) === false);
    known.current = new Set(cases.map((row) => row.uuid));
    const [only] = added;
    if (only !== undefined && added.length === 1 && only.uuid !== wanted) {
      show(only, false);
    }
  }, [cases, loaded]);

  useEffect(() => {
    const row = cases.find((entry) => entry.uuid === wanted);
    if (row === undefined) return;
    setWanted(null);
    show(row, true);
  }, [wanted, cases]);

  return { view, change, reveal: setWanted };
}
