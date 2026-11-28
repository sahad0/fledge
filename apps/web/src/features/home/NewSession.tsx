import { useId, useState, type FormEvent } from "react";
import { FolderOpen } from "lucide-react";
import { useNavigate } from "react-router";

import type { WorkspacePreview } from "../../api/client.ts";
import { useClient } from "../../api/context.tsx";
import { errorMessage } from "../../api/errors.ts";
import { Button } from "../../components/ui/Button.tsx";
import { Card, CardHeader } from "../../components/ui/Card.tsx";
import { InlineError } from "../../components/ui/States.tsx";
import { cx } from "../../lib/cx.ts";
import { AgentSelect } from "./AgentSelect.tsx";
import { TaskPreview } from "./TaskPreview.tsx";

type Busy = "checking" | "starting" | null;

/** Paste a folder path, see the task it holds, then start a recorded session. */
export function NewSession({ emphasized }: { emphasized: boolean }) {
  const client = useClient();
  const navigate = useNavigate();
  const inputId = useId();
  const hintId = useId();
  const [path, setPath] = useState("");
  const [provider, setProvider] = useState<string | null>("claude");
  const [preview, setPreview] = useState<WorkspacePreview | null>(null);
  const [busy, setBusy] = useState<Busy>(null);
  const [error, setError] = useState<unknown>(null);

  // People often paste a quoted path from a file manager.
  const folder = path.trim().replace(/^"(.*)"$/, "$1");
  // Without a preview route the form goes straight to starting.
  const needsCheck = client.canInspectWorkspace && preview === null;

  const check = async () => {
    setBusy("checking");
    try {
      setPreview(await client.inspectWorkspace(folder));
    } catch (caught) {
      setError(caught);
    } finally {
      setBusy(null);
    }
  };

  const start = async () => {
    setBusy("starting");
    try {
      const session = await client.createSession({ workspaceRoot: folder, provider });
      navigate(`/sessions/${encodeURIComponent(session.id)}`);
    } catch (caught) {
      setError(caught);
      setBusy(null);
    }
  };

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (folder === "" || busy !== null) return;
    setError(null);
    void (needsCheck ? check() : start());
  };

  const label = busy === "checking" ? "Checking…" : busy === "starting" ? "Starting…" : needsCheck ? "Check folder" : "Start session";

  return (
    <Card aria-labelledby="new-heading" className={cx(emphasized && "border-accent/40")}>
      <CardHeader id="new-heading" title="New session" />
      <form onSubmit={onSubmit} className="flex flex-col gap-3 p-4" noValidate>
        <div className="flex flex-col gap-1.5">
          <label htmlFor={inputId} className="text-[13px] font-semibold">
            Workspace folder
          </label>
          <div className="flex gap-2">
            <div className="relative min-w-0 flex-1">
              <FolderOpen size={15} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-muted" aria-hidden="true" />
              <input
                id={inputId}
                value={path}
                onChange={(event) => {
                  setPath(event.target.value);
                  setError(null);
                  setPreview(null);
                }}
                placeholder="C:\Users\you\code\payments-api"
                spellCheck={false}
                autoComplete="off"
                aria-describedby={hintId}
                aria-invalid={error !== null}
                className="h-[38px] w-full rounded-[9px] border border-line bg-surface pr-3 pl-9 font-mono text-[13px] placeholder:text-faint focus-visible:border-accent"
              />
            </div>
            <AgentSelect value={provider} onChange={setProvider} />
            <Button type="submit" variant="primary" disabled={folder === "" || busy !== null} className="h-[38px]">
              {label}
            </Button>
          </div>
          <p id={hintId} className="m-0 text-[12.5px] text-muted">
            The full path of a folder inside a git repository.
            {!client.canInspectWorkspace && " Fledge reads its task file, fledge.task.json, when the session starts."}
            {client.mode === "mock" && " Sample data: paths containing missing, not-git, bad-task or no-task show those cases."}
          </p>
        </div>

        {error !== null && <InlineError>{errorMessage(error)}</InlineError>}

        {preview !== null && (
          <TaskPreview task={preview.task} onCancel={() => setPreview(null)} starting={busy === "starting"} />
        )}
      </form>
    </Card>
  );
}
