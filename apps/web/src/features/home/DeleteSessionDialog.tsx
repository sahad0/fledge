import { useState } from "react";
import type { SessionSummary } from "@fledge/core";

import { useClient } from "../../api/context.tsx";
import { errorMessage } from "../../api/errors.ts";
import { Button } from "../../components/ui/Button.tsx";
import { Dialog } from "../../components/ui/Dialog.tsx";

/** Confirms deleting one ended session, saying exactly what goes and what stays. */
export function DeleteSessionDialog({
  session,
  onClose,
  onDeleted,
}: {
  session: Pick<SessionSummary, "id" | "title" | "taskTitle"> | null;
  onClose: () => void;
  onDeleted: () => void;
}) {
  const client = useClient();
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const close = () => {
    setError(null);
    onClose();
  };

  const confirm = async () => {
    if (session === null) return;
    setDeleting(true);
    setError(null);
    try {
      await client.deleteSession(session.id);
      setDeleting(false);
      onDeleted();
    } catch (caught) {
      setError(caught);
      setDeleting(false);
    }
  };

  return (
    <Dialog
      open={session !== null}
      onClose={close}
      busy={deleting}
      title="Delete this session?"
      actions={
        <>
          <Button onClick={close} disabled={deleting}>
            Keep it
          </Button>
          <Button variant="danger" onClick={() => void confirm()} disabled={deleting}>
            {deleting ? "Deleting…" : "Delete session"}
          </Button>
        </>
      }
    >
      <p className="m-0">
        This removes the recorded log, the report and the notes for <span className="text-fg">{session?.taskTitle ?? session?.title}</span> from Fledge.
        The workspace folder and its code stay as they are. This cannot be undone.
      </p>
      {error !== null && (
        <p role="alert" className="mt-2 mb-0 border-l-2 border-fail pl-3 text-fg">
          {errorMessage(error)}
        </p>
      )}
    </Dialog>
  );
}
