import { useId, useState } from "react";

import { useClient } from "../../api/context.tsx";
import { errorMessage } from "../../api/errors.ts";
import { Button } from "../../components/ui/Button.tsx";
import { Dialog } from "../../components/ui/Dialog.tsx";
import { plural } from "../../lib/format.ts";

/** The word typed to confirm; the client sends the contract's own confirmation text. */
const WORD = "delete";

/** "Your data": where it lives, and one way to erase every session, behind a typed confirmation. */
export function YourData({ sessionCount, onDeleted }: { sessionCount: number | null; onDeleted: () => void }) {
  const client = useClient();
  const inputId = useId();
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [result, setResult] = useState<number | null>(null);
  const confirmed = typed.trim().toLowerCase() === WORD;

  const close = () => {
    setOpen(false);
    setTyped("");
    setError(null);
  };

  const confirm = async () => {
    if (!confirmed || deleting) return;
    setDeleting(true);
    setError(null);
    try {
      const { deletedSessions } = await client.deleteAllSessions();
      setResult(deletedSessions);
      setDeleting(false);
      close();
      onDeleted();
    } catch (caught) {
      setError(caught);
      setDeleting(false);
    }
  };

  return (
    <section aria-labelledby="data-heading" className="mt-12 border-t border-line pt-4">
      <h2 id="data-heading" className="m-0 text-[13px] leading-5 font-semibold">
        Your data
      </h2>
      <p className="mt-1 mb-0 max-w-[620px] text-fg-2">
        Everything Fledge records stays on this computer
        {sessionCount === null ? "." : `: ${plural(sessionCount, "session")} with their logs, reports and notes.`} Nothing leaves it unless you export
        a report file yourself, or join a live interview and agree to share that one session.
      </p>
      <div className="mt-3 flex items-center gap-3">
        <button type="button" className="text-fg-2 underline hover:text-fg disabled:opacity-50" onClick={() => setOpen(true)} disabled={sessionCount === 0}>
          Delete all sessions…
        </button>
        {result !== null && (
          <span role="status" className="text-fg-2">
            Deleted {plural(result, "session")}.
          </span>
        )}
      </div>
      <Dialog
        open={open}
        onClose={close}
        busy={deleting}
        title="Delete all sessions?"
        actions={
          <>
            <Button onClick={close} disabled={deleting}>
              Keep them
            </Button>
            <Button variant="danger" onClick={() => void confirm()} disabled={!confirmed || deleting}>
              {deleting ? "Deleting…" : "Delete all sessions"}
            </Button>
          </>
        }
      >
        <p className="m-0">
          This removes every session's recorded log, report and notes, including a session that is still recording. Workspace folders, their code and
          practice folders stay. This cannot be undone.
        </p>
        <label htmlFor={inputId} className="mt-3 mb-1 block text-fg">
          Type {WORD} to confirm
        </label>
        <input
          id={inputId}
          value={typed}
          onChange={(event) => setTyped(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") void confirm();
          }}
          autoComplete="off"
          spellCheck={false}
          className="h-8 w-full rounded border border-line-2 bg-base px-3 font-mono text-[13px] text-fg focus-visible:border-fg-3"
        />
        {error !== null && (
          <p role="alert" className="mt-2 mb-0 border-l-2 border-fail pl-3 text-fg">
            {errorMessage(error)}
          </p>
        )}
      </Dialog>
    </section>
  );
}
