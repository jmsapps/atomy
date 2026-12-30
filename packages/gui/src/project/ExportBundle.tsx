import type { BundleContents } from "@atomy/core";
import { useEffect, useState, type ReactNode } from "react";
import { contentsAddress, readContents } from "../manager/bundles.js";
import { download } from "../manager/download.js";

const counted = (count: number, one: string): string => `${count} ${count === 1 ? one : `${one}s`}`;

const listed = (names: readonly string[]): string =>
  new Intl.ListFormat("en").format(names.length > 6 ? [...names.slice(0, 6), `${names.length - 6} more`] : names);

export function ExportBundle({ onCancel }: { onCancel(): void }): ReactNode {
  const [contents, setContents] = useState<BundleContents | null>(null);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);

  const load = async (): Promise<void> => {
    const reply = await readContents();
    if ("fileName" in reply) setContents(reply);
    else setRefusal("error" in reply ? reply.error : reply.stale);
  };

  useEffect(() => void load(), []);

  const save = async (basis: string): Promise<void> => {
    setBusy(true);
    setSaved(false);
    const refused = await download(contentsAddress(basis));
    setRefusal(refused);
    setSaved(refused === null);
    if (refused !== null) await load();
    setBusy(false);
  };

  if (contents === null) {
    return <section className="sheet stack pad">{refusal === null ? <p role="status">Checking what will be included…</p> : <p className="notice bad" role="alert">{refusal}</p>}</section>;
  }

  const { cases, blocks, environments, sites, testData, excluded, problems } = contents;
  const empty = cases.length + blocks.length === 0;
  const names = [...blocks, ...cases].map((item) => item.name);

  return (
    <section className="sheet stack pad" aria-label="Bundle contents">
      <h2>{contents.fileName}</h2>
      <p id="bundle-count">{`${counted(cases.length, "saved case")} · ${counted(blocks.length, "block")}`}</p>
      {empty ? (
        <p>Save a case or block before exporting this project.</p>
      ) : (
        <p>{`Includes ${listed(names)}${testData.length === 0 ? "" : ", and the test data they use"}.`}</p>
      )}
      {environments.length > 0 && (
        <div className="stack" id="bundle-environments">
          <strong>{counted(environments.length, "environment")}</strong>
          <ul className="small">
            {environments.map(({ name, baseUrl, sites: others }) => <li key={name}>{[name, baseUrl, ...others].join(" · ")}</li>)}
          </ul>
        </div>
      )}
      {(sites.length > 0 || testData.length > 0) && (
        <details>
          <summary>Review sites and test data</summary>
          <div className="stack bundle-details">
            {sites.length > 0 && <p>{sites.join(" · ")}</p>}
            {testData.map((table) => (
              <div key={table.name}>
                <strong>{table.name}</strong>
                <ul>{table.rows.map((row, index) => <li key={index}>{row}</li>)}</ul>
              </div>
            ))}
          </div>
        </details>
      )}
      {excluded.length > 0 && (
        <ul className="notice warn" aria-label="Not included">{excluded.map((line) => <li key={line}>{line}</li>)}</ul>
      )}
      <small>Saved values, personal suites, settings, archived environments, run results and unfinished work stay here.</small>
      {problems.length > 0 && (
        <div className="notice bad" role="alert">
          <p>Fix this before exporting:</p>
          <ul>{problems.map((problem) => <li key={problem}>{problem}</li>)}</ul>
        </div>
      )}
      {refusal !== null && <p className="notice bad" role="alert">{refusal}</p>}
      {saved && <p role="status">The bundle was downloaded.</p>}
      <div className="split">
        <button type="button" className="ghost" onClick={onCancel}>Cancel</button>
        <button type="button" disabled={busy || empty || problems.length > 0} onClick={() => void save(contents.basis)}>
          Download bundle
        </button>
      </div>
    </section>
  );
}
