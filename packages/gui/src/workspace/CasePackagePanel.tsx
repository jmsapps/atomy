import { useRef, useState } from "react";
import { ImportReview, type Decisions, type ImportView } from "./ImportReview.js";

export function CasePackagePanel({ token, caseUuid, dirty, onImported }: {
  token: string;
  caseUuid: string | null;
  dirty: boolean;
  onImported(): void;
}) {
  const [review, setReview] = useState<ImportView | null>(null);
  const [decisions, setDecisions] = useState<Decisions>({});
  const latest = useRef(0);
  const [exportReview, setExportReview] = useState<{ source: string; revisionId: string; uuid: string } | null>(null);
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

  function post(path: string, id: string, body: object) {
    return fetch(url(path, { id }), { method: "POST", body: JSON.stringify(body) }).then(checked);
  }

  function decide(next: Decisions) {
    if (review === null) return;
    setDecisions(next);
    const sequence = ++latest.current;
    void perform(async () => {
      const response = await post("review", review.id, { decisions: next });
      const view = await response.json() as ImportView;
      if (sequence === latest.current) setReview(view);
    });
  }

  function confirm() {
    if (review === null) return;
    void perform(async () => {
      const response = await post("commit", review.id, { decisions, basis: review.basis });
      const { landed } = await response.json() as { landed: { id: string; outcome: string }[] };
      setNotice(landed.length === 0
        ? "Case package reviewed. Nothing changed."
        : "Case package imported: " + landed.map((entry) => entry.id + " " + entry.outcome).join(", ") + ".");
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
          latest.current += 1;
          setDecisions({});
          setReview(await response.json() as ImportView);
        });
      }} />
    </div>
    {review && <ImportReview key={review.id} view={review} decisions={decisions} busy={busy}
      onDecide={decide}
      onConfirm={confirm}
      onCancel={() => setReview(null)}
      onSupply={(file) => void perform(async () => {
        const response = await checked(await fetch(url("supply", { id: review.id }), { method: "POST", body: file }));
        setReview(await response.json() as ImportView);
      })} />}
    {error && <p role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
  </section>;
}
