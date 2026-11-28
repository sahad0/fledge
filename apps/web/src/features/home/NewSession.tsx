import { useEffect, useId, useState, type FormEvent } from "react";
import type { InspectWorkspaceResponse } from "@fledge/core";
import { useNavigate } from "react-router";

import { useClient } from "../../api/context.tsx";
import { ApiError, errorMessage } from "../../api/errors.ts";
import { Button } from "../../components/ui/Button.tsx";
import { InlineError } from "../../components/ui/States.tsx";
import { cleanFolder, looksAbsolute, summaryOf, taskFacts } from "../../lib/workspace.ts";
import { AgentSelect } from "./AgentSelect.tsx";

const field = "h-8 rounded border border-line-2 bg-panel text-[13px] text-fg focus-visible:border-fg-3";
/** Wait for typing to pause before asking the server about the folder. */
const SETTLE_MS = 350;

type Preview =
  | { readonly status: "idle" }
  | { readonly status: "checking"; readonly path: string }
  | { readonly status: "done"; readonly path: string; readonly result: InspectWorkspaceResponse }
  | { readonly status: "error"; readonly path: string };

function FolderPreview({ result }: { result: InspectWorkspaceResponse }) {
  const task = result.task;
  const branch = result.branch === null ? "detached HEAD" : `branch ${result.branch}`;
  if (task === null) {
    return (
      <div className="mt-3 border-l-2 border-line-2 pl-3">
        <p className="m-0 font-medium">No task file in this folder</p>
        <p className="m-0 text-fg-2">The session will record your work without a brief, tests or a time limit.</p>
        <p className="m-0 font-mono text-[12px] text-fg-2">{branch}</p>
      </div>
    );
  }
  const facts = [branch, ...taskFacts(task)];
  return (
    <div className="mt-3 border-l-2 border-line-2 pl-3">
      <p className="m-0 font-medium">{task.title}</p>
      <p className="m-0 max-w-[620px] text-fg-2">{summaryOf(task)}</p>
      <p className="m-0 font-mono text-[12px] text-fg-2">{facts.join(" · ")}</p>
    </div>
  );
}

/** One row: a folder path, the agent, Start. What the folder holds shows under it before Start. */
export function NewSession({ provider, onProviderChange }: { provider: string | null; onProviderChange: (value: string | null) => void }) {
  const client = useClient();
  const navigate = useNavigate();
  const inputId = useId();
  const errorId = useId();
  const [path, setPath] = useState("");
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [preview, setPreview] = useState<Preview>({ status: "idle" });

  const folder = cleanFolder(path);
  const checkable = looksAbsolute(folder);

  // Asks the server what is in the folder once typing pauses; a newer path cancels the older ask.
  useEffect(() => {
    if (!checkable) {
      setPreview({ status: "idle" });
      return;
    }
    let current = true;
    setPreview({ status: "checking", path: folder });
    const timer = setTimeout(() => {
      client.inspectWorkspace(folder).then(
        (result) => current && setPreview({ status: "done", path: folder, result }),
        () => current && setPreview({ status: "error", path: folder }),
      );
    }, SETTLE_MS);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [client, folder, checkable]);

  const shown = preview.status !== "idle" && preview.path === folder ? preview : null;
  const problem = shown?.status === "done" ? shown.result.problem : null;
  const shownError = error ?? (problem === null ? null : new ApiError(problem.code, problem.message, 400));

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (folder === "" || starting || problem !== null) return;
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
          aria-invalid={shownError !== null}
          aria-describedby={shownError !== null ? errorId : undefined}
          className={`${field} min-w-0 flex-1 px-3 font-mono placeholder:text-fg-3`}
        />
        <AgentSelect value={provider} onChange={onProviderChange} className={`${field} w-[148px] shrink-0 px-2`} />
        <Button type="submit" variant="primary" disabled={folder === "" || starting || problem !== null} className="h-8">
          {starting ? "Starting…" : "Start"}
        </Button>
      </div>
      <div aria-live="polite">
        {shownError !== null ? (
          <InlineError className="mt-3">
            <span id={errorId}>{errorMessage(shownError)}</span>
          </InlineError>
        ) : shown?.status === "checking" ? (
          <p role="status" className="mt-3 mb-0 text-fg-3">
            Checking the folder…
          </p>
        ) : shown?.status === "error" ? (
          <p className="mt-3 mb-0 text-fg-2">Could not check this folder. You can still start; any problem will show then.</p>
        ) : shown?.status === "done" ? (
          <FolderPreview result={shown.result} />
        ) : null}
      </div>
      {client.mode === "mock" && (
        <p className="mt-2 mb-0 text-[12px] text-fg-3">Sample data: folder names containing missing, not-git, bad-task or no-task show those states.</p>
      )}
    </form>
  );
}
