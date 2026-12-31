import { useState, type ReactNode } from "react";
import { Dialog } from "../ui/Dialog.js";
import type { Refusal } from "./CasesPage.js";

export function NameDialog({ title, label, name, action, onClose, onSave }: {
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
