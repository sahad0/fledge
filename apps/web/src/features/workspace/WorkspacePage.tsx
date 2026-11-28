import { Link, Navigate, useParams } from "react-router";

import { useClient } from "../../api/context.tsx";
import { ErrorState, LoadingState } from "../../components/ui/States.tsx";
import { TopBar } from "../../components/ui/TopBar.tsx";
import { useAsync } from "../../hooks/useAsync.ts";
import { Workspace } from "./Workspace.tsx";

/** /sessions/:id — the live workspace. An ended session goes to its report instead. */
export default function WorkspacePage() {
  const { id = "" } = useParams();
  const client = useClient();
  const { state, reload } = useAsync(() => client.getSession(id), [client, id]);

  if (state.status === "success") {
    if (state.data.status === "ended") return <Navigate to={`/sessions/${encodeURIComponent(id)}/report`} replace />;
    return <Workspace key={state.data.id} session={state.data} />;
  }
  return (
    <>
      <TopBar />
      <main className="grid flex-1 place-items-center">
        {state.status === "error" ? (
          <div>
            <ErrorState error={state.error} title="Could not open this session" onRetry={() => reload()} />
            <p className="m-0 text-center text-[13px]">
              <Link to="/" className="font-semibold text-accent-ink underline">
                Back to all sessions
              </Link>
            </p>
          </div>
        ) : (
          <LoadingState label="Opening the workspace" lines={4} className="w-[420px]" />
        )}
      </main>
    </>
  );
}
