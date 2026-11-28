import { useId, useState, type FormEvent } from "react";
import { useNavigate } from "react-router";

import { useClient } from "../../api/context.tsx";
import { errorMessage } from "../../api/errors.ts";
import { Button } from "../../components/ui/Button.tsx";
import { InlineError } from "../../components/ui/States.tsx";
import { AgentSelect } from "./AgentSelect.tsx";

const field = "h-8 rounded border border-line-2 bg-panel text-[13px] text-fg focus-visible:border-fg-3";

/** One row: a folder path, the agent, Start. Errors from the server show right under it. */
export function NewSession() {
  const client = useClient();
  const navigate = useNavigate();
  const inputId = useId();
  const errorId = useId();
  const [path, setPath] = useState("");
  const [provider, setProvider] = useState<string | null>("claude");
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<unknown>(null);

  // People often paste a quoted path from a file manager.
  const folder = path.trim().replace(/^"(.*)"$/, "$1");

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (folder === "" || starting) return;
    setError(null);
    setStarting(true);
    try {
      const session = await client.createSession({ workspaceRoot: folder, provider });
      navigate(`/sessions/${encodeURIComponent(session.id)}`);
    } catch (caught) {
      setError(caught);
      setStarting(false);
    }
  };

  return (
    <form onSubmit={(event) => void onSubmit(event)} className="mt-6" noValidate aria-label="Start a session">
      <label htmlFor={inputId} className="mb-1 block text-fg-2">
        Workspace folder
      </label>
      <div className="flex gap-2">
        <input
          id={inputId}
          value={path}
          onChange={(event) => {
            setPath(event.target.value);
            setError(null);
          }}
          placeholder="C:\code\payments-api"
          spellCheck={false}
          autoComplete="off"
          aria-invalid={error !== null}
          aria-describedby={error !== null ? errorId : undefined}
          className={`${field} min-w-0 flex-1 px-3 font-mono placeholder:text-fg-3`}
        />
        <AgentSelect value={provider} onChange={setProvider} className={`${field} w-[148px] shrink-0 px-2`} />
        <Button type="submit" variant="primary" disabled={folder === "" || starting} className="h-8">
          {starting ? "Starting…" : "Start"}
        </Button>
      </div>
      {error !== null && (
        <InlineError className="mt-3">
          <span id={errorId}>{errorMessage(error)}</span>
        </InlineError>
      )}
      {client.mode === "mock" && (
        <p className="mt-2 mb-0 text-[12px] text-fg-3">Sample data: folder names containing missing, not-git or bad-task show those errors.</p>
      )}
    </form>
  );
}
