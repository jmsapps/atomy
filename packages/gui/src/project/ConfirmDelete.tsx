import { useState, type ReactNode } from "react";
import { Dialog } from "../ui/Dialog.js";
import type { Refusal } from "./CasesPage.js";

export function ConfirmDelete({ title, action, children, onClose, onDelete }: {
  title: string;
  action: string;
  children: ReactNode;
  onClose(): void;
  onDelete(): Promise<Refusal>;
}): ReactNode {
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<Refusal>(null);
  return (
    <Dialog title={title} onClose={onClose}>
      <div className="stack">
        {children}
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
            {action}
          </button>
        </div>
      </div>
    </Dialog>
  );
}
