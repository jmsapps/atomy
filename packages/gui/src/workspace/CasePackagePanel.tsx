import { useState } from "react";

interface Review {
  id: string;
  tcid: string;
  incoming: string;
  local: string | null;
  collision: boolean;
  replace: boolean;
  reused: boolean;
  changes: { field: string; before: string | null; after: string | null }[];
  moves: { name: string; before: number; after: number }[];
  /** PKG-02: the pinned blocks that travelled with this case. */
  blocks: { id: string; name: string; revisionId: string; known: boolean }[];
  /** OPS-03: the versions this package was written at and what reading it needed. */
  migration: string[];
}

export function CasePackagePanel({ token, caseUuid, dirty, onImported }: {
  token: string;
  caseUuid: string | null;
  dirty: boolean;
  onImported(): void;
}) {
  const [review, setReview] = useState<Review | null>(null);
  const [exportReview, setExportReview] = useState<{ source: string; revisionId: string; uuid: string } | null>(null);
  const [copyTcid, setCopyTcid] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  function url(path: string, values: Record<string, string> = {}) {
    return "/case-package/" + path + "?" + new URLSearchParams({ token, ...values });
  }

  async function perform(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    setNotice("");
    try { await action(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setBusy(false); }
  }

  async function checked(response: Response) {
    if (!response.ok) {
      const body = await response.json() as { error?: string };
      throw new Error(body.error ?? "The package operation failed.");
    }
    return response;
  }

  function decide(decision: string) {
    const current = review;
    if (current === null) return;
    void perform(async () => {
      const response = await checked(await fetch(url("commit", {
        id: current.id, decision, tcid: copyTcid,
      }), { method: "POST" }));
      const { receipt } = await response.json() as { receipt: string };
      setNotice("Case package " + receipt + ".");
      setReview(null);
      onImported();
    });
  }

  return <section className="panel" aria-labelledby="case-package-title">
    <h2 id="case-package-title">Case packages</h2>
    <p>Packages contain the saved case and credential references. Run results stay in Reports.</p>
    <button type="button" disabled={busy || caseUuid === null} onClick={() => {
      if (caseUuid === null) return;
      void perform(async () => {
        const response = await checked(await fetch(url("export", { case: caseUuid })));
        const data = await response.json() as { source: string; revisionId: string };
        setExportReview({ ...data, uuid: caseUuid });
      });
    }}>Review case export</button>
    {exportReview && <div>
      {dirty && <p>Unsaved edits are excluded. Save the case first to include them.</p>}
      <p>Review the saved YAML for private values before downloading. Edit and save the case to remove any private text.</p>
      <pre style={{ overflow: "auto", maxHeight: "24rem" }}>{exportReview.source}</pre>
      <button type="button" disabled={busy} onClick={() => void perform(async () => {
        const response = await checked(await fetch(url("export", {
          case: exportReview.uuid, revision: exportReview.revisionId, reviewed: "yes",
        })));
        const objectUrl = URL.createObjectURL(await response.blob());
        const link = document.createElement("a");
        link.href = objectUrl;
        link.download = "atomy-case.zip";
        link.click();
        window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
        setExportReview(null);
      })}>Download reviewed ZIP</button>
      <button type="button" onClick={() => setExportReview(null)}>Cancel export</button>
    </div>}
    <div className="field">
      <label htmlFor="case-package-file">Import case ZIP</label>
      <input id="case-package-file" type="file" accept=".zip,application/zip" disabled={busy} onChange={(event) => {
        const file = event.currentTarget.files?.[0];
        event.currentTarget.value = "";
        if (!file) return;
        setReview(null);
        void perform(async () => {
          const response = await checked(await fetch(url("preview"), { method: "POST", body: file }));
          const next = await response.json() as Review;
          setReview(next);
          setCopyTcid(next.tcid + "-COPY");
        });
      }} />
    </div>
    {review && <div>
      <h3>Review {review.tcid}</h3>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: "1rem" }}>
        <div><h4>Local revision</h4><pre style={{ overflow: "auto" }}>{review.local ?? "No local case with this ID."}</pre></div>
        <div><h4>Incoming revision</h4><pre style={{ overflow: "auto" }}>{review.incoming}</pre></div>
      </div>
      <ul aria-label="Versions and migration" id="package-migration">
        {review.migration.map((line, index) => <li key={index}>{line}</li>)}
      </ul>
      {review.changes.length > 0 && <table className="grid" aria-label="Changed fields">
        <thead><tr><th>Field</th><th>Local</th><th>Incoming</th></tr></thead>
        <tbody>{review.changes.map((change) => <tr key={change.field}>
          <th scope="row">{change.field}</th>
          <td>{change.before ?? "Absent"}</td>
          <td>{change.after ?? "Absent"}</td>
        </tr>)}</tbody>
      </table>}
      {review.moves.length > 0 && <ul aria-label="Section moves">
        {review.moves.map((move, index) => <li key={index}>
          {move.name} moved from position {move.before} to {move.after}
        </li>)}
      </ul>}
      {review.blocks.length > 0 && <ul aria-label="Blocks this case pins" id="package-blocks">
        {review.blocks.map((block) => <li key={block.revisionId}>
          {block.id} — {block.name} — {block.known
            ? "already in this workspace"
            : "will be added without changing any case already here"}
        </li>)}
      </ul>}
      {review.reused && <p>This revision is already in the library.</p>}
      <div className="actions">
        {review.collision
          ? <button type="button" disabled={busy} onClick={() => decide("keep")}>Keep existing</button>
          : <button type="button" disabled={busy} onClick={() => decide("add")}>Add case</button>}
        {review.replace && !review.reused &&
          <button type="button" disabled={busy} onClick={() => decide("replace")}>Replace active revision</button>}
        <label htmlFor="package-copy-id">Copy case ID</label>
        <input id="package-copy-id" value={copyTcid} onChange={(event) => setCopyTcid(event.target.value)} />
        <button type="button" disabled={busy || !copyTcid.trim()} onClick={() => decide("copy")}>Import as copy</button>
        <button type="button" disabled={busy} onClick={() => setReview(null)}>Cancel import</button>
      </div>
    </div>}
    {error && <p role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
  </section>;
}
