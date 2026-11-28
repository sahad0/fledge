import { useState } from "react";

import { errorMessage } from "../../api/errors.ts";
import { Button } from "../../components/ui/Button.tsx";
import { Dialog } from "../../components/ui/Dialog.tsx";

export function FinishDialog({ open, onClose, onConfirm, unsaved }: { open: boolean; onClose: () => void; onConfirm: () => Promise<void>; unsaved: number }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const confirm = async () => {
    setBusy(true);
    setError(null);
    try {
      await onConfirm();
    } catch (caught) {
      setError(caught);
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      busy={busy}
      title="Finish this session?"
      actions={
        <>
          <Button onClick={onClose} disabled={busy}>
            Keep working
          </Button>
          <Button variant="primary" onClick={() => void confirm()} disabled={busy}>
            {busy ? "Finishing…" : "Finish and see the report"}
          </Button>
        </>
      }
    >
      <p className="m-0">Recording stops, open terminals are closed, and the session is scored. You cannot add to it afterwards.</p>
      {unsaved > 0 && (
        <p className="mt-2 mb-0 font-semibold text-warn-ink">
          {unsaved === 1 ? "One file has unsaved edits. They" : `${unsaved} files have unsaved edits. They`} will not be part of the
          session unless you save first.
        </p>
      )}
      {error !== null && <p className="mt-2 mb-0 text-fail-ink" role="alert">{errorMessage(error)}</p>}
    </Dialog>
  );
}
