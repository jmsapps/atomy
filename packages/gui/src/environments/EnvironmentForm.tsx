import { InvalidEnvironment, readEnvironmentFields, type EnvironmentField, type EnvironmentFields } from "@atomy/core";
import { useId, useState, type ReactNode } from "react";
import type { Refusal } from "../project/CasesPage.js";

type NameAndAddress = Pick<EnvironmentFields, "name" | "baseUrl">;

const BLANK: NameAndAddress = { name: "", baseUrl: "" };

interface Problem {
  readonly field: EnvironmentField | null;
  readonly message: string;
}

function read(fields: NameAndAddress): NameAndAddress | Problem {
  try {
    const { name, baseUrl } = readEnvironmentFields({ ...fields, sites: [] });
    return { name, baseUrl };
  } catch (cause) {
    if (cause instanceof InvalidEnvironment) return { field: cause.field, message: cause.message };
    throw cause;
  }
}

export function EnvironmentForm({ initial = BLANK, action, onSave, onCancel }: {
  initial?: NameAndAddress;
  action: string;
  onSave(fields: NameAndAddress): Promise<Refusal>;
  onCancel(): void;
}): ReactNode {
  const [name, setName] = useState(initial.name);
  const [baseUrl, setBaseUrl] = useState(initial.baseUrl);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const problemId = useId();

  const submit = async (): Promise<void> => {
    const fields = read({ name, baseUrl });
    if ("message" in fields) return setProblem(fields);
    setSaving(true);
    const refusal = await onSave(fields);
    setSaving(false);
    setProblem(refusal === null ? null : { field: null, message: refusal });
  };

  const described = (field: EnvironmentField) =>
    problem?.field === field ? { "aria-invalid": true, "aria-describedby": problemId } : {};
  const problemFor = (field: EnvironmentField | null): ReactNode =>
    problem !== null && problem.field === field && (
      <span className="error" role="alert" id={problemId}>{problem.message}</span>
    );

  return (
    <form
      className="stack"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <label>
        Name
        <input
          name="environment-name"
          type="text"
          autoComplete="off"
          placeholder="LOCAL"
          value={name}
          onChange={(event) => setName(event.target.value)}
          {...described("name")}
        />
        {problemFor("name")}
      </label>
      <label>
        Base URL
        <input
          name="environment-url"
          type="text"
          autoComplete="off"
          spellCheck={false}
          placeholder="http://127.0.0.1:3000"
          value={baseUrl}
          onChange={(event) => setBaseUrl(event.target.value)}
          {...described("baseUrl")}
        />
        {problemFor("baseUrl")}
      </label>
      {problemFor(null)}
      <div className="split form-actions">
        <button type="button" className="ghost" onClick={onCancel}>Cancel</button>
        <button type="submit" disabled={saving}>{action}</button>
      </div>
    </form>
  );
}
