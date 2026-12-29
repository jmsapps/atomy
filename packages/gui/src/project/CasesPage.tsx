import type { CollectionsEvent, CollectionSelection, LibraryCaseRow, LibraryGroupRow, ValueNeed } from "@atomy/core";
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { neededCount } from "../workspace/ConnectValues.js";
import type { VaultView } from "../workspace/VaultNotice.js";
import { Icon } from "../recorder/Icon.js";
import { VerdictBadge } from "../ui/Badge.js";
import { Dialog } from "../ui/Dialog.js";
import { Menu } from "../ui/Menu.js";
import { SuiteDialog } from "./SuitesPage.js";

export interface CasesView {
  readonly query: string;
  readonly showArchived: boolean;
  readonly expanded: string | null;
  readonly collapsed: readonly string[];
  readonly revealed: { readonly caseUuid: string; readonly focus: boolean; readonly hiddenBy: string } | null;
  readonly scroll: number;
}

export const INITIAL_CASES_VIEW: CasesView = {
  query: "",
  showArchived: false,
  expanded: null,
  collapsed: [],
  revealed: null,
  scroll: 0,
};

export type Refusal = string | null;

export interface CasesPageProps {
  readonly cases: readonly LibraryCaseRow[];
  readonly groups: readonly LibraryGroupRow[];
  readonly suites: CollectionsEvent["suites"];
  readonly loaded: boolean;
  readonly needs: readonly ValueNeed[];
  readonly usingValues: readonly string[];
  readonly vault: VaultView["state"];
  readonly view: CasesView;
  readonly selected: readonly string[];
  readonly busy: boolean;
  readonly running: boolean;
  valuesNotice(caseUuid: string): ReactNode;
  lastRun(row: LibraryCaseRow): ReactNode;
  onView(change: Partial<CasesView>): void;
  onSelect(caseUuids: readonly string[]): void;
  onRun(row: LibraryCaseRow): void;
  onRunMany(selection: CollectionSelection): void;
  onReview(selection: CollectionSelection): void;
  onSaveSuite(name: string, caseUuids: readonly string[]): Promise<Refusal>;
  onEdit(caseUuid: string, stepId?: string): void;
  onRename(caseUuid: string, name: string): Promise<Refusal>;
  onMove(caseUuid: string, groupId: string | null): Promise<Refusal>;
  onMoveToNewGroup(caseUuid: string, name: string): Promise<Refusal>;
  onDuplicate(row: LibraryCaseRow, tcid: string): void;
  onArchive(row: LibraryCaseRow): void;
  onDelete(row: LibraryCaseRow): Promise<Refusal>;
  onRevisions(row: LibraryCaseRow): void;
  onHistory(row: LibraryCaseRow): void;
  onCreateGroup(name: string): Promise<Refusal>;
  onRenameGroup(groupId: string, name: string): Promise<Refusal>;
  onReorderGroups(groupIds: readonly string[]): void;
  onReorderCases(caseUuids: readonly string[]): void;
  onRemoveGroup(groupId: string, destination: string | null): Promise<Refusal>;
}

interface Shelf {
  readonly id: string | null;
  readonly name: string;
  readonly rows: readonly LibraryCaseRow[];
}

type Asking =
  | { readonly kind: "new-group" }
  | { readonly kind: "rename-group"; readonly group: LibraryGroupRow }
  | { readonly kind: "remove-group"; readonly group: LibraryGroupRow }
  | { readonly kind: "rename"; readonly row: LibraryCaseRow }
  | { readonly kind: "move"; readonly row: LibraryCaseRow }
  | { readonly kind: "delete"; readonly row: LibraryCaseRow }
  | { readonly kind: "suite" };

const UNGROUPED = "ungrouped";
const NEW_GROUP = "new";

export function matches(row: Pick<LibraryCaseRow, "tcid" | "name">, query: string): boolean {
  return `${row.tcid} ${row.name}`.toLowerCase().includes(query.trim().toLowerCase());
}

export function caseCount(count: number): string {
  return `${count} ${count === 1 ? "case" : "cases"}`;
}

function copyId(tcid: string, taken: ReadonlySet<string>): string {
  let candidate = `${tcid}-COPY`;
  for (let at = 2; taken.has(candidate); at += 1) candidate = `${tcid}-COPY-${at}`;
  return candidate;
}

function moveFocusByRow(event: KeyboardEvent<HTMLElement>): void {
  const control = (event.target as HTMLElement).closest<HTMLElement>("[data-column]");
  if (control === null || (event.key !== "ArrowDown" && event.key !== "ArrowUp")) return;
  const column = [...event.currentTarget.querySelectorAll<HTMLElement>(`[data-column="${control.dataset["column"]}"]`)];
  const next = column[column.indexOf(control) + (event.key === "ArrowDown" ? 1 : -1)];
  if (next === undefined) return;
  event.preventDefault();
  next.focus();
}

export function CasesPage(props: CasesPageProps): ReactNode {
  const { view, selected } = props;
  const [asking, setAsking] = useState<Asking | null>(null);
  const page = useRef<HTMLDivElement>(null);
  const stop = (): void => setAsking(null);

  const active = props.cases.filter((row) => !row.archived);
  const archived = props.cases.length - active.length;
  const listed = props.cases.filter((row) => (view.showArchived || !row.archived) && matches(row, view.query));
  const chosen = selected.flatMap((uuid) => active.find((row) => row.uuid === uuid) ?? []);
  const hidden = chosen.filter((row) => !listed.includes(row)).length;
  const known = new Set(props.groups.map((group) => group.id));
  const shelves: readonly Shelf[] = [
    ...props.groups.map((group) => ({
      id: group.id,
      name: group.name,
      rows: listed.filter((row) => row.groupId === group.id),
    })),
    {
      id: null,
      name: "Ungrouped",
      rows: listed.filter((row) => row.groupId === null || !known.has(row.groupId)),
    },
  ].filter((shelf) => shelf.rows.length > 0 || (shelf.id !== null && view.query === ""));

  useLayoutEffect(() => {
    if (view.scroll > 0) window.scrollTo(0, view.scroll);
  }, []);

  const settled = useRef(false);
  useEffect(() => {
    if (!settled.current) {
      settled.current = true;
      return;
    }
    const row =
      page.current?.querySelector(".case:has(> .expanded):focus-within") ??
      document.activeElement?.closest("#cases .case");
    const tall = row != null && row.clientHeight > window.innerHeight / 2;
    (tall ? row.querySelector(".row") : row)?.scrollIntoView({ block: "nearest" });
  }, [view.expanded, chosen.length > 0]);

  const revealed = view.revealed;
  useEffect(() => {
    if (revealed?.focus !== true) return;
    const row = page.current?.querySelector<HTMLElement>(`[data-case="${revealed.caseUuid}"]`);
    if (row == null) return;
    row.scrollIntoView({ block: "nearest" });
    row.querySelector<HTMLElement>('[data-column="run"]')?.focus({ preventScroll: true });
    props.onView({ revealed: { ...revealed, focus: false } });
  }, [revealed, props.cases]);

  if (props.loaded && props.cases.length === 0 && props.groups.length === 0) {
    return (
      <section className="sheet pad" id="cases-empty">
        <h3>No cases yet</h3>
        <small>Open the browser to record your first case.</small>
      </section>
    );
  }

  const checked: CollectionSelection = { kind: "checked", caseUuids: chosen.map((row) => row.uuid) };

  const shiftCase = (row: LibraryCaseRow, siblings: readonly LibraryCaseRow[], offset: -1 | 1): void => {
    const neighbour = siblings[siblings.indexOf(row) + offset];
    if (neighbour === undefined) return;
    const ids = props.cases
      .filter((entry) => entry.groupId === row.groupId && entry !== row)
      .map((entry) => entry.uuid);
    ids.splice(ids.indexOf(neighbour.uuid) + (offset === 1 ? 1 : 0), 0, row.uuid);
    props.onReorderCases(ids);
  };

  const caseRow = (row: LibraryCaseRow, siblings: readonly LibraryCaseRow[]): ReactNode => {
    const open = view.expanded === row.uuid;
    const ticked = selected.includes(row.uuid);
    return (
      <li
        key={row.uuid}
        data-case={row.uuid}
        className={`case${ticked ? " selected" : ""}${revealed?.caseUuid === row.uuid ? " revealed" : ""}`}
      >
        <div className="row">
          <input
            name="select-case"
            type="checkbox"
            data-column="select"
            aria-label={`Select ${row.tcid}`}
            checked={ticked}
            disabled={row.archived}
            onChange={() =>
              props.onSelect(ticked ? selected.filter((uuid) => uuid !== row.uuid) : [...selected, row.uuid])
            }
          />
          <span className="id">{row.tcid}</span>
          <strong className="grow">{row.name}</strong>
          <Readiness
            row={row}
            needs={props.needs.filter((need) => need.caseUuids.includes(row.uuid))}
            vault={props.usingValues.includes(row.uuid) ? props.vault : "ready"}
            expanded={open}
            onFix={(stepId) => props.onEdit(row.uuid, stepId)}
            onShow={() => props.onView({ expanded: open ? null : row.uuid })}
          />
          <span className="result">
            <VerdictBadge
              outcome={row.lastRun?.outcome ?? null}
              stale={row.lastRun?.stale === true}
              ranVersion={row.lastRun === null || row.lastRun.revisionNumber === row.activeNumber ? null : row.lastRun.revisionNumber}
              explanation={row.lastRun?.explanation ?? null}
            />
          </span>
          <button
            type="button"
            className="secondary compact"
            data-column="run"
            aria-label={`Run ${row.tcid}`}
            disabled={props.busy || props.running || row.archived || (row.activeNumber === null && !row.hasDraft)}
            onClick={() => props.onRun(row)}
          >
            <Icon name="run" />
            Run
          </button>
          <button
            type="button"
            className="ghost compact"
            data-column="details"
            id={`details-${row.uuid}`}
            aria-label={`Details for ${row.tcid}`}
            aria-expanded={open}
            onClick={() => props.onView({ expanded: open ? null : row.uuid })}
          >
            <Icon name={open ? "up" : "down"} />
          </button>
        </div>
        {open && (
          <div className="expanded">
            {!row.archived && props.valuesNotice(row.uuid)}
            <div className="case-actions">
              <button
                type="button"
                className="compact"
                aria-label={`Edit ${row.tcid}`}
                disabled={props.busy}
                onClick={() => props.onEdit(row.uuid)}
              >
                Edit
              </button>
              <button type="button" className="ghost compact" onClick={() => setAsking({ kind: "rename", row })}>
                Rename
              </button>
              <button type="button" className="ghost compact" onClick={() => setAsking({ kind: "move", row })}>
                Move to group
              </button>
              <button
                type="button"
                className="ghost compact"
                disabled={siblings[0] === row}
                onClick={() => shiftCase(row, siblings, -1)}
              >
                Move up
              </button>
              <button
                type="button"
                className="ghost compact"
                disabled={siblings.at(-1) === row}
                onClick={() => shiftCase(row, siblings, 1)}
              >
                Move down
              </button>
              <button
                type="button"
                className="ghost compact"
                disabled={props.busy || row.activeNumber === null}
                onClick={() => props.onDuplicate(row, copyId(row.tcid, new Set(props.cases.map((entry) => entry.tcid))))}
              >
                Duplicate
              </button>
              <button type="button" className="ghost compact" disabled={props.busy} onClick={() => props.onArchive(row)}>
                {row.archived ? "Unarchive" : "Archive"}
              </button>
              <button
                type="button"
                className="ghost compact danger"
                disabled={props.busy || props.running}
                onClick={() => setAsking({ kind: "delete", row })}
              >
                Delete
              </button>
              <span className="grow" />
              <button type="button" className="link" onClick={() => props.onRevisions(row)}>Revisions</button>
              <button type="button" className="link" onClick={() => props.onHistory(row)}>Run history</button>
            </div>
            {props.lastRun(row)}
          </div>
        )}
      </li>
    );
  };

  const shelfOf = (shelf: Shelf): ReactNode => {
    const key = shelf.id ?? UNGROUPED;
    const folded = view.collapsed.includes(key);
    const group = props.groups.find((entry) => entry.id === shelf.id);
    const at = props.groups.findIndex((entry) => entry.id === shelf.id);
    const shift = (offset: number): void => {
      const ids = props.groups.map((entry) => entry.id);
      ids.splice(at + offset, 0, ...ids.splice(at, 1));
      props.onReorderGroups(ids);
    };
    return (
      <section className="sheet group" key={key} aria-label={shelf.name}>
        <div className="group-head">
          <button
            type="button"
            className="ghost compact fold"
            aria-expanded={!folded}
            onClick={() =>
              props.onView({
                collapsed: folded ? view.collapsed.filter((id) => id !== key) : [...view.collapsed, key],
              })
            }
          >
            <Icon name={folded ? "right" : "down"} />
            {shelf.name}
            <small>{caseCount(shelf.rows.length)}</small>
          </button>
          <span className="grow" />
          {group !== undefined && (
            <Menu
              label="Edit group"
              name={`Edit group ${group.name}`}
              className="link"
              items={[
                { label: "Rename group", onSelect: () => setAsking({ kind: "rename-group", group }) },
                { label: "Move group up", disabled: at === 0, onSelect: () => shift(-1) },
                { label: "Move group down", disabled: at === props.groups.length - 1, onSelect: () => shift(1) },
                { label: "Remove group", danger: true, divided: true, onSelect: () => setAsking({ kind: "remove-group", group }) },
              ]}
            />
          )}
          <button
            type="button"
            className="link"
            aria-label={`Run group ${shelf.name}`}
            disabled={props.busy || props.running || !active.some((row) => row.groupId === shelf.id)}
            onClick={() => props.onRunMany({ kind: "group", groupId: shelf.id })}
          >
            Run group
          </button>
        </div>
        {!folded && shelf.rows.length === 0 && <p className="row small">No cases in this group.</p>}
        {!folded && shelf.rows.length > 0 && <ul className="rows">{shelf.rows.map((row) => caseRow(row, shelf.rows))}</ul>}
      </section>
    );
  };

  return (
    <div
      ref={page}
      className={`stack${chosen.length > 0 ? " with-bar" : ""}`}
      onKeyDown={moveFocusByRow}
      id="cases"
    >
      <div className="split toolbar">
        <input
          name="search-cases"
          type="search"
          className="search"
          aria-label="Search cases"
          placeholder="Search cases…"
          value={view.query}
          onChange={(event) => props.onView({ query: event.target.value, revealed: null })}
        />
        <div className="flex">
          <button type="button" className="ghost" onClick={() => setAsking({ kind: "new-group" })}>New group</button>
          <button
            type="button"
            className="secondary"
            disabled={props.busy || props.running || active.length === 0}
            onClick={() => props.onRunMany({ kind: "all" })}
          >
            <Icon name="run" />
            Run all
          </button>
        </div>
      </div>

      {revealed !== null && revealed.hiddenBy !== "" && (
        <p className="notice" role="status" id="filter-cleared">
          The search “{revealed.hiddenBy}” was cleared to show the case you saved.{" "}
          <button
            type="button"
            className="link"
            onClick={() => props.onView({ query: revealed.hiddenBy, revealed: null })}
          >
            Search “{revealed.hiddenBy}” again
          </button>
        </p>
      )}

      {shelves.map(shelfOf)}
      {shelves.length === 0 && props.loaded && (
        <section className="sheet pad" id="cases-no-match">
          <h3>No cases match</h3>
          <button type="button" className="link" onClick={() => props.onView({ query: "" })}>Clear the search</button>
        </section>
      )}
      {archived > 0 && (
        <button
          type="button"
          className="link archived"
          onClick={() => props.onView({ showArchived: !view.showArchived })}
        >
          {view.showArchived ? "Hide archived cases" : `Show ${archived} archived ${archived === 1 ? "case" : "cases"}`}
        </button>
      )}

      {chosen.length > 0 && (
        <div className="bar" role="region" aria-label="Selected cases">
          <strong className="grow" role="status">
            {chosen.length} selected{hidden > 0 && ` · ${hidden} hidden`}
          </strong>
          <button type="button" className="ghost" disabled={props.busy} onClick={() => props.onReview(checked)}>
            Review selection
          </button>
          <button
            type="button"
            className="secondary"
            disabled={props.busy || props.running}
            onClick={() => props.onRunMany(checked)}
          >
            Run selected
          </button>
          <button type="button" className="mint" onClick={() => setAsking({ kind: "suite" })}>Save as suite</button>
          <button type="button" className="ghost" onClick={() => props.onSelect([])}>Clear</button>
        </div>
      )}

      {asking?.kind === "suite" && (
        <SuiteDialog
          title="Save as suite"
          name=""
          cases={active}
          members={chosen.map((row) => row.uuid)}
          choosing={false}
          onClose={stop}
          onSave={(name, members) => props.onSaveSuite(name, members)}
        />
      )}
      {asking?.kind === "new-group" && (
        <NameDialog title="New group" label="Group name" name="" action="Create group" onClose={stop} onSave={props.onCreateGroup} />
      )}
      {asking?.kind === "rename-group" && (
        <NameDialog
          title="Rename group"
          label="Group name"
          name={asking.group.name}
          action="Rename"
          onClose={stop}
          onSave={(name) => props.onRenameGroup(asking.group.id, name)}
        />
      )}
      {asking?.kind === "rename" && (
        <NameDialog
          title={`Rename ${asking.row.tcid}`}
          label="Case name"
          name={asking.row.name}
          action="Rename"
          onClose={stop}
          onSave={(name) => props.onRename(asking.row.uuid, name)}
        />
      )}
      {asking?.kind === "delete" && (
        <DeleteDialog
          row={asking.row}
          suites={props.suites}
          onClose={stop}
          onDelete={() => props.onDelete(asking.row)}
        />
      )}
      {asking?.kind === "move" && (
        <GroupDialog
          title={`Move ${asking.row.tcid}`}
          label="Group"
          action="Move"
          groups={props.groups}
          groupId={asking.row.groupId}
          onClose={stop}
          onChoose={(groupId) => props.onMove(asking.row.uuid, groupId)}
          onCreate={(name) => props.onMoveToNewGroup(asking.row.uuid, name)}
        />
      )}
      {asking?.kind === "remove-group" && (
        <GroupDialog
          title={`Remove ${asking.group.name}?`}
          note={
            asking.group.cases === 0
              ? "This group has no cases."
              : `${caseCount(asking.group.cases)} will move. Nothing is deleted.`
          }
          label="Move them to"
          action="Remove group"
          groups={props.groups.filter((group) => group.id !== asking.group.id)}
          groupId={null}
          onClose={stop}
          onChoose={(destination) => props.onRemoveGroup(asking.group.id, destination)}
        />
      )}
    </div>
  );
}

function Readiness({ row, needs, vault, expanded, onFix, onShow }: {
  row: LibraryCaseRow;
  needs: readonly ValueNeed[];
  vault: VaultView["state"];
  expanded: boolean;
  onFix(stepId?: string): void;
  onShow(): void;
}): ReactNode {
  if (row.archived) return <span className="status">Archived</span>;
  if (row.activeNumber === null) return <span className="status">Draft</span>;
  const version = `v${row.activeNumber}`;
  const problem =
    row.issue !== undefined
      ? { label: "Needs attention", why: row.issue.message, stepId: row.issue.stepId }
      : row.destination !== undefined
        ? {
            label: "Needs destination",
            why: `This case does not open a page of its own.${
              row.destination.proposed === null ? "" : ` It last ran against ${row.destination.proposed}.`
            }`,
          }
        : null;
  if (problem !== null) {
    return (
      <span className="status">
        <button
          type="button"
          className="link danger"
          title={problem.why}
          aria-label={`${problem.label}: ${row.tcid}. ${problem.why}`}
          onClick={() => onFix("stepId" in problem ? problem.stepId : undefined)}
        >
          {problem.label}
        </button>
      </span>
    );
  }
  const waiting =
    needs.length > 0 ? neededCount(needs) : vault === "ready" ? null : vault === "locked" ? "Values locked" : "Values unavailable";
  if (waiting !== null) {
    return (
      <span className="status">
        <button
          type="button"
          className="link warn-text"
          aria-label={`${waiting}: ${row.tcid}`}
          aria-expanded={expanded}
          onClick={onShow}
        >
          {waiting}
        </button>
        {` · ${version}`}
        {row.hasDraft && <small>Unsaved edits</small>}
      </span>
    );
  }
  return (
    <span className="status">
      Ready · {version}
      {row.hasDraft && <small>Unsaved edits</small>}
    </span>
  );
}

function NameDialog({ title, label, name, action, onClose, onSave }: {
  title: string;
  label: string;
  name: string;
  action: string;
  onClose(): void;
  onSave(name: string): Promise<Refusal>;
}): ReactNode {
  const [value, setValue] = useState(name);
  const [error, setError] = useState<Refusal>(null);
  return (
    <Dialog title={title} onClose={onClose}>
      <form
        className="stack"
        onSubmit={(event) => {
          event.preventDefault();
          if (value.trim() === "") return;
          void onSave(value.trim()).then((refusal) => (refusal === null ? onClose() : setError(refusal)));
        }}
      >
        <label>
          {label}
          <input name="new-name" type="text" autoComplete="off" value={value} onChange={(event) => setValue(event.target.value)} />
        </label>
        {error !== null && <p className="error" role="alert">{error}</p>}
        <div className="split">
          <button type="button" className="ghost" onClick={onClose}>Cancel</button>
          <button type="submit" disabled={value.trim() === "" || value.trim() === name}>{action}</button>
        </div>
      </form>
    </Dialog>
  );
}

function DeleteDialog({ row, suites, onClose, onDelete }: {
  row: LibraryCaseRow;
  suites: CollectionsEvent["suites"];
  onClose(): void;
  onDelete(): Promise<Refusal>;
}): ReactNode {
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<Refusal>(null);
  const holding = suites.filter((suite) => suite.entries.some((entry) => entry.caseUuid === row.uuid));
  const emptied = holding.filter((suite) => suite.entries.every((entry) => entry.caseUuid === row.uuid));
  const kept = holding.filter((suite) => !emptied.includes(suite));
  const names = (listed: CollectionsEvent["suites"]): string => listed.map((suite) => `“${suite.name}”`).join(", ");
  return (
    <Dialog title={`Delete ${row.tcid}?`} onClose={onClose}>
      <div className="stack">
        <p>
          “{row.name}”, its revisions, run history and run screenshots will be deleted. This can’t be undone.
        </p>
        {kept.length > 0 && <p>It will be removed from {names(kept)}.</p>}
        {emptied.length > 0 && (
          <p>
            {names(emptied)} {emptied.length === 1 ? "has" : "have"} no other cases, so{" "}
            {emptied.length === 1 ? "that suite" : "those suites"} will be deleted too.
          </p>
        )}
        {error !== null && <p className="error" role="alert">{error}</p>}
        <div className="split">
          <button type="button" className="ghost" data-autofocus onClick={onClose}>Cancel</button>
          <button
            type="button"
            className="destructive"
            disabled={deleting}
            onClick={() => {
              setDeleting(true);
              void onDelete().then((refusal) => {
                setDeleting(false);
                if (refusal === null) onClose();
                else setError(refusal);
              });
            }}
          >
            Delete case
          </button>
        </div>
      </div>
    </Dialog>
  );
}

function GroupDialog({ title, note, label, action, groups, groupId, onClose, onChoose, onCreate }: {
  title: string;
  note?: string;
  label: string;
  action: string;
  groups: readonly LibraryGroupRow[];
  groupId: string | null;
  onClose(): void;
  onChoose(groupId: string | null): Promise<Refusal>;
  onCreate?(name: string): Promise<Refusal>;
}): ReactNode {
  const [value, setValue] = useState(groupId ?? "");
  const [newName, setNewName] = useState("");
  const [error, setError] = useState<Refusal>(null);
  const creating = onCreate !== undefined && value === NEW_GROUP;
  const submit = (): Promise<Refusal> =>
    creating ? onCreate(newName.trim()) : onChoose(value === "" ? null : value);
  return (
    <Dialog title={title} onClose={onClose}>
      <form
        className="stack"
        onSubmit={(event) => {
          event.preventDefault();
          void submit().then((refusal) => (refusal === null ? onClose() : setError(refusal)));
        }}
      >
        {note !== undefined && <p>{note}</p>}
        <label>
          {label}
          <select name="group" value={value} onChange={(event) => setValue(event.target.value)}>
            {groups.map((group) => <option key={group.id} value={group.id}>{group.name}</option>)}
            <option value="">Ungrouped</option>
            {onCreate !== undefined && <option value={NEW_GROUP}>New group</option>}
          </select>
        </label>
        {creating && (
          <label>
            New group
            <input
              name="new-group"
              type="text"
              autoComplete="off"
              autoFocus
              value={newName}
              onChange={(event) => setNewName(event.target.value)}
            />
          </label>
        )}
        {error !== null && <p className="error" role="alert">{error}</p>}
        <div className="split">
          <button type="button" className="ghost" onClick={onClose}>Cancel</button>
          <button type="submit" disabled={creating && newName.trim() === ""}>{action}</button>
        </div>
      </form>
    </Dialog>
  );
}
