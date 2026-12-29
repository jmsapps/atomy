import { isSensitive, siteOf, type ConnectionAnswer, type ValueRequest } from "@atomy/core";
import { useId, useState, type ReactNode } from "react";

const NEW_VALUE = "new";

const NAMES = new Intl.ListFormat("en", { style: "long", type: "conjunction" });

export function listed(names: readonly string[]): string {
  return NAMES.format([...new Set(names)]);
}

interface Destination {
  readonly site: string;
  readonly blocks: readonly string[];
  readonly usedBy: readonly string[];
  readonly requests: readonly ValueRequest[];
}

function byDestination(requests: readonly ValueRequest[]): readonly Destination[] {
  const found = new Map<string, Destination>();
  for (const request of requests) {
    const { site, blocks, usedBy } = request;
    const key = JSON.stringify([site, blocks, usedBy]);
    found.set(key, { site, blocks, usedBy, requests: [...(found.get(key)?.requests ?? []), request] });
  }
  return [...found.values()];
}

export function readAnswers(form: HTMLFormElement, requests: readonly ValueRequest[]): readonly ConnectionAnswer[] {
  const entered = new FormData(form);
  const read = (name: string): string => String(entered.get(name) ?? "");
  return requests.flatMap(({ key, choices }): readonly ConnectionAnswer[] => {
    const choice = choices.length === 0 ? NEW_VALUE : read(`choice ${key}`);
    if (choice === "") return [];
    if (choice !== NEW_VALUE) return [{ key, source: { kind: "existing", valueId: choice } }];
    const value = read(`value ${key}`);
    return value === "" ? [] : [{ key, source: { kind: "new", localName: read(`name ${key}`).trim(), value } }];
  });
}

export function ConnectValuesFields({ requests, required, disabled }: {
  requests: readonly ValueRequest[];
  required: boolean;
  disabled: boolean;
}): ReactNode {
  return byDestination(requests).map(({ site, blocks, usedBy, requests: fields }) => (
    <section className="destination" key={JSON.stringify([site, blocks, usedBy])}>
      <div className="destination-head">
        <strong>{[...(blocks.length === 0 ? [] : [listed(blocks)]), site].join(" · ")}</strong>
        <small>Used by {listed(usedBy)}</small>
      </div>
      {fields.map((request) => (
        <RequestFields key={request.key} request={request} required={required} disabled={disabled} />
      ))}
    </section>
  ));
}

function RequestFields({ request, required, disabled }: {
  request: ValueRequest;
  required: boolean;
  disabled: boolean;
}): ReactNode {
  const { key, field, role, site, choices } = request;
  const legend = useId();
  const [picked, setPicked] = useState("");
  const chosen = choices.find(({ valueId }) => valueId === picked);
  const createsValue = choices.length === 0 || picked === NEW_VALUE;
  return (
    <div className="value-request" role="group" aria-labelledby={legend}>
      <strong id={legend}>{field}</strong>
      {choices.length > 0 && (
        <label>
          Saved value
          <select
            name={`choice ${key}`}
            aria-label={`Saved value for ${field}`}
            value={createsValue ? NEW_VALUE : (chosen?.valueId ?? "")}
            required={required}
            disabled={disabled}
            onChange={(event) => setPicked(event.target.value)}
          >
            <option value="">Choose…</option>
            {choices.map(({ valueId, localName, savedFor }) => (
              <option key={valueId} value={valueId}>
                {savedFor === null ? `Use ${localName}` : `Use ${localName} · ${siteOf(savedFor)}`}
              </option>
            ))}
            <option value={NEW_VALUE}>Create saved value</option>
          </select>
        </label>
      )}
      {chosen !== undefined && chosen.savedFor !== null && (
        <p className="notice warn">
          {chosen.localName} was saved for {siteOf(chosen.savedFor)}. Confirming lets Atomy fill it on {site} too.
        </p>
      )}
      {createsValue && (
        <>
          <label>
            Local name
            <input
              name={`name ${key}`}
              type="text"
              aria-label={`Local name for ${field}`}
              autoComplete="off"
              defaultValue={field}
              required
              disabled={disabled}
            />
          </label>
          <label>
            New value
            <input
              name={`value ${key}`}
              type={isSensitive(role) ? "password" : "text"}
              aria-label={`New value for ${field}`}
              autoComplete="off"
              spellCheck={false}
              data-lpignore="true"
              required={required}
              disabled={disabled}
            />
          </label>
        </>
      )}
    </div>
  );
}
