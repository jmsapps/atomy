import type { CollectionPreviewEvent, CollectionSelection, CollectionsEvent, LibraryCaseRow } from "@atomy/core";
import { useState, type ReactNode } from "react";

export function CollectionPanel(props: {
  readonly data: CollectionsEvent | null;
  readonly visible: readonly LibraryCaseRow[];
  readonly preview: CollectionPreviewEvent | null;
  readonly busy: boolean;
  readonly suitesOnly?: boolean;
  onPreview(selection: CollectionSelection): void;
  onLaunch(token: string, runSavedDrafts: boolean, saveDrafts?: boolean): void;
  onSave(name: string, caseUuids: readonly string[], suiteUuid?: string, expectedRevisionId?: string): Promise<boolean>;
  onCancel(): void;
  onClearPreview(): void;
  onApprove(token: string): void;
}): ReactNode {
  const [selected, setSelected] = useState<readonly string[]>([]);
  const [name, setName] = useState("");
  const [editing, setEditing] = useState<{ uuid: string; revisionId: string } | null>(null);
  const cases = props.data?.cases ?? [];
  const active = selected.filter((id) => cases.some((item) => item.uuid === id && !item.archived));
  const visible = new Set(props.visible.map((item) => item.uuid));
  const hidden = active.filter((id) => !visible.has(id)).length;
  const groups = [...new Map(cases.filter((item) => !item.archived).map((item) => [item.groupId, item.groupName])).entries()];
  const toggle = (id: string): void => {
    props.onClearPreview();
    setSelected((previous) => previous.includes(id) ? previous.filter((item) => item !== id) : [...previous, id]);
  };
  const preview = (selection: CollectionSelection): void => props.onPreview(selection);
  return <section className="panel" aria-labelledby="collection-heading">
    <div className="panel-head"><h2 id="collection-heading">{props.suitesOnly ? "Suites" : "Run cases"}</h2></div>
    <p>{active.length} selected{hidden > 0 ? `, ${hidden} hidden by the filter` : ""}</p>
    <div className="actions">
      <button type="button" disabled={props.busy || active.length === 0} onClick={() => preview({ kind: "checked", caseUuids: active })}>Review selected</button>
      <button type="button" disabled={active.length === 0} onClick={() => { setSelected([]); props.onClearPreview(); }}>Clear selection</button>
      <button type="button" disabled={props.busy || cases.every((item) => item.archived)} onClick={() => preview({ kind: "all" })}>Review all</button>
      {groups.map(([id, label]) => <button key={id ?? "ungrouped"} type="button" disabled={props.busy} onClick={() => preview({ kind: "group", groupId: id })}>{`Review group ${label}`}</button>)}
    </div>
    {props.visible.filter((item) => !item.archived).map((item) => <div key={item.uuid}>
      <label><input type="checkbox" checked={selected.includes(item.uuid)} onChange={() => toggle(item.uuid)} />{` Select ${item.tcid}`}</label>{" "}
      <button type="button" disabled={props.busy} onClick={() => preview({ kind: "case", caseUuid: item.uuid })}>{`Review ${item.tcid}`}</button>
    </div>)}
    <div className="field"><label htmlFor="suite-name">Suite name</label><input id="suite-name" value={name} onChange={(event) => setName(event.target.value)} /></div>
    <button type="button" disabled={props.busy || active.length === 0 || name.trim() === ""} onClick={async () => {
      if (await props.onSave(name, active, editing?.uuid, editing?.revisionId)) setEditing(null);
    }}>{editing === null ? "Save as suite" : "Save suite changes"}</button>
    {editing !== null && <button type="button" disabled={props.busy} onClick={() => setEditing(null)}>Cancel suite edit</button>}
    {editing !== null && cases.length > 0 && (props.data?.suites ?? []).some((suite) => suite.uuid === editing.uuid && suite.revisionId !== editing.revisionId) &&
      <button type="button" disabled={props.busy} onClick={() => {
        const latest = props.data?.suites.find((suite) => suite.uuid === editing.uuid);
        if (latest !== undefined) setEditing({ uuid: latest.uuid, revisionId: latest.revisionId });
      }}>Review current suite revision and keep my edits</button>}
    {!props.suitesOnly && <h3>Suites</h3>}
    {(props.data?.suites ?? []).map((suite) => <div key={suite.uuid}>
      {`${suite.name} · ${suite.entries.length} cases `}
      <button type="button" disabled={props.busy} onClick={() => preview({ kind: "suite", suiteUuid: suite.uuid, entries: [] })}>{`Review suite ${suite.name}`}</button>{" "}
      <button type="button" disabled={props.busy} onClick={() => { props.onClearPreview(); setSelected([...new Set(suite.entries.map((entry) => entry.caseUuid))]); setName(suite.name); setEditing({ uuid: suite.uuid, revisionId: suite.revisionId }); }}>{`Edit suite ${suite.name}`}</button>
    </div>)}
    {props.preview !== null && <div aria-label="Run review">
      <h3>Review run</h3>
      <p>{`${props.preview.caseCount} cases · ${props.preview.rowCount} rows`}</p>
      {props.preview.problems.map((problem) => <p role="alert" key={problem}>{problem}</p>)}
      {props.preview.members.map((member) => <div key={member.caseUuid}>
        <p>{`${member.groupName} · ${member.tcid} · ${member.rows} rows${member.hasDraft ? " · unpublished changes" : ""}`}</p>
        {member.blockers.map((blocker) => <p className="error" key={blocker}>{blocker}</p>)}
      </div>)}
      {props.preview.approvals.length > 0 && <div>
        {props.preview.approvals.map((approval) => <p key={approval.origin}>{`${approval.origin} · imported cases ${approval.tcids.join(", ")}`}</p>)}
        <button type="button" disabled={props.busy} onClick={() => props.onApprove(props.preview!.token)}>Approve these destinations</button>
      </div>}
      <button type="button" disabled={props.busy || props.preview.problems.length > 0 || props.preview.caseCount === 0} onClick={() => props.onLaunch(props.preview!.token, true)}>
        {props.preview.members.some((item) => item.hasDraft) ? "Run saved revisions" : "Run reviewed selection"}
      </button>
      {props.preview.members.some((item) => item.hasDraft) && <button type="button" disabled={props.busy || props.preview.problems.length > 0} onClick={() => props.onLaunch(props.preview!.token, true, true)}>Save and review for run</button>}
      {props.busy && <button type="button" onClick={props.onCancel}>Cancel run</button>}
    </div>}
  </section>;
}
