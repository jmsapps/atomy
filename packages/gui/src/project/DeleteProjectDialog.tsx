import { useState, type ReactNode } from "react";
import { Dialog } from "../ui/Dialog.js";

const CONFIRMATION = "delete";

export function DeleteProjectDialog({ name, onClose, onDelete }: {
  name: string;
  onClose(): void;
  onDelete(): Promise<void>;
}): ReactNode {
  const [typed, setTyped] = useState("");
  const [deleting, setDeleting] = useState(false);
  const confirmed = typed.trim().toLowerCase() === CONFIRMATION;

  return (
    <Dialog title="Delete project?" onClose={onClose}>
      <form
        className="stack"
        onSubmit={(event) => {
          event.preventDefault();
          if (!confirmed || deleting) return;
          setDeleting(true);
          void onDelete().then(onClose);
        }}
      >
        <p>
          “{name}” and everything in it will be deleted, including its cases, blocks, suites, run history, screenshots,
          environments and saved values. This can’t be undone.
        </p>
        <label>
          Type “{CONFIRMATION}” to confirm
          <input
            name="confirm-delete"
            type="text"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            value={typed}
            onChange={(event) => setTyped(event.target.value)}
          />
        </label>
        <div className="split">
          <button type="button" className="ghost" onClick={onClose}>Cancel</button>
          <button type="submit" className="destructive" disabled={!confirmed || deleting}>Delete project</button>
        </div>
      </form>
    </Dialog>
  );
}
