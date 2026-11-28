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
      title="Finish the session?"
      actions={
        <>
          <Button onClick={onClose} disabled={busy}>
            Keep working
          </Button>
          <Button variant="primary" onClick={() => void confirm()} disabled={busy}>
            {busy ? "Finishing…" : "Finish and score"}
          </Button>
        </>
      }
    >
      <p className="m-0">Recording stops, terminals close and the session is scored. Nothing can be added afterwards.</p>
      {unsaved > 0 && (
        <p className="mt-2 mb-0 border-l-2 border-warn pl-3 text-fg">
          {unsaved === 1 ? "One file has unsaved edits." : `${unsaved} files have unsaved edits.`} Save first or they are not part of the session.
        </p>
      )}
      {error !== null && (
        <p className="mt-2 mb-0 border-l-2 border-fail pl-3 text-fg" role="alert">
          {errorMessage(error)}
        </p>
      )}
    </Dialog>
  );
}
