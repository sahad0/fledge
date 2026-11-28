import { useState } from "react";
import type { LibraryTask } from "@fledge/core";
import { useNavigate } from "react-router";

import { useClient } from "../../api/context.tsx";
import { errorMessage } from "../../api/errors.ts";
import { Button } from "../../components/ui/Button.tsx";
import { EmptyState, ErrorState, InlineError, LoadingState } from "../../components/ui/States.tsx";
import { useAsync } from "../../hooks/useAsync.ts";
import { summaryOf, taskFacts } from "../../lib/workspace.ts";

/** The bundled practice tasks; Start copies one into a fresh git folder and opens a session there. */
export function PracticeTasks({ provider }: { provider: string | null }) {
  const client = useClient();
  const navigate = useNavigate();
  const { state, reload } = useAsync(() => client.listLibraryTasks(), [client]);
  const [starting, setStarting] = useState<string | null>(null);
  const [failed, setFailed] = useState<{ id: string; error: unknown } | null>(null);

  const start = async (entry: LibraryTask) => {
    setFailed(null);
    setStarting(entry.id);
    try {
      const { workspaceRoot } = await client.createPracticeWorkspace(entry.id);
      const session = await client.createSession({ workspaceRoot, provider });
      navigate(`/sessions/${encodeURIComponent(session.id)}`);
    } catch (error) {
      setFailed({ id: entry.id, error });
      setStarting(null);
    }
  };

  return (
    <section aria-labelledby="practice-heading" className="mt-10">
      <h2 id="practice-heading" className="m-0 border-b border-line pb-2 text-[13px] leading-5 font-semibold">
        Practice tasks
      </h2>
      {state.status === "loading" && <LoadingState label="Loading practice tasks" lines={3} className="px-0" />}
      {state.status === "error" && <ErrorState error={state.error} title="Could not load the practice tasks" onRetry={() => reload()} className="px-0" />}
      {state.status === "success" &&
        (state.data.tasks.length === 0 ? (
          <EmptyState title="No practice tasks found" className="border-b border-line px-0" />
        ) : (
          <ul className="m-0 list-none p-0">
            {state.data.tasks.map((entry) => {
              const facts = taskFacts(entry.task);
              const busy = starting === entry.id;
              return (
                <li key={entry.id} className="border-b border-line py-3">
                  <div className="flex items-start gap-4">
                    <div className="min-w-0 flex-1">
                      <p className="m-0 font-medium">{entry.task.title}</p>
                      <p className="m-0 text-fg-2">{summaryOf(entry.task)}</p>
                      {facts.length > 0 && <p className="m-0 font-mono text-[12px] text-fg-2">{facts.join(" · ")}</p>}
                    </div>
                    <Button
                      onClick={() => void start(entry)}
                      disabled={starting !== null}
                      aria-label={busy ? `Starting ${entry.task.title}` : `Start ${entry.task.title}`}
                    >
                      {busy ? "Starting…" : "Start"}
                    </Button>
                  </div>
                  {failed?.id === entry.id && <InlineError className="mt-2">{errorMessage(failed.error)}</InlineError>}
                </li>
              );
            })}
          </ul>
        ))}
    </section>
  );
}
