import { useEffect, useRef, useState, type ReactNode } from "react";

export function WordingField({ id, value, suggested, stale, error, onChange }: {
  id: string;
  value: string;
  suggested: string;
  stale: boolean;
  error?: string | undefined;
  onChange(text: string): void;
}): ReactNode {
  const shown = value === "" ? suggested : value;
  const [edited, setEdited] = useState(shown);
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (document.activeElement !== field.current) setEdited(shown);
  }, [shown, stale]);

  return (
    <div className="stack wording">
      <label>
        Instruction
        <textarea
          ref={field}
          id="step-instruction"
          data-wording={id}
          rows={2}
          value={edited}
          aria-invalid={error !== undefined}
          aria-describedby={error === undefined ? undefined : "step-instruction-error"}
          onChange={(event) => {
            setEdited(event.target.value);
            if (!stale) onChange(event.target.value === suggested ? "" : event.target.value);
          }}
          onBlur={() => {
            if (edited.trim() === "") setEdited(shown);
          }}
        />
        {error !== undefined && <span className="error" id="step-instruction-error">{error}</span>}
      </label>
      {stale && (
        <div className="notice warn stack" role="status" id="stale-wording">
          <strong>This step changed after its wording was written.</strong>
          <p>
            Suggested wording
            <br />
            <span id="suggested-wording">{suggested}</span>
          </p>
          <button type="button" disabled={edited.trim() === ""} onClick={() => onChange(edited)}>
            Confirm wording
          </button>
          <div className="split">
            <button type="button" className="link" onClick={() => onChange(value)}>Keep wording</button>
            <button type="button" className="link" onClick={() => onChange("")}>Reset wording</button>
          </div>
        </div>
      )}
    </div>
  );
}
