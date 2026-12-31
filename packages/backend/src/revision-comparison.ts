import { classifyIncoming, type IncomingBundle, type IncomingComparison, type LocalEntity } from "@atomy/core";
import type { CaseRow, WorkspaceStore } from "./workspace-store.js";

export function compareIncoming(
  store: WorkspaceStore,
  workspaceId: string,
  bundle: IncomingBundle,
  unarchived: ReadonlySet<string> = new Set(),
): IncomingComparison {
  const local = (row: CaseRow | null): LocalEntity | null =>
    row === null
      ? null
      : {
          uuid: row.uuid,
          id: row.tcid,
          kind: row.kind,
          archived: row.archived && !unarchived.has(row.uuid),
          activeRevisionId: row.activeRevisionId,
          foreign: store.workspaceOf(row.uuid) !== workspaceId,
        };
  return classifyIncoming(bundle, {
    ...store.localRevisions(),
    entity: (uuid) => local(store.getCase(uuid)),
    entityByBusinessId: (id) => local(store.findByTcid(workspaceId, id)),
  });
}
