import { Link, Navigate, useParams } from "react-router";

import { useClient } from "../../api/context.tsx";
import { ErrorState, LoadingState } from "../../components/ui/States.tsx";
import { TopBar } from "../../components/ui/TopBar.tsx";
import { useAsync } from "../../hooks/useAsync.ts";
import { useRoom } from "../room/RoomContext.tsx";
import { Workspace } from "./Workspace.tsx";

/**
 * /sessions/:id — the live workspace. An ended session goes to its report instead, or to the
 * interview page while its room is still waiting for the certificate.
 */
export default function WorkspacePage() {
  const { id = "" } = useParams();
  const client = useClient();
  const { state, reload } = useAsync(() => client.getSession(id), [client, id]);
  const room = useRoom().view;

  if (state.status === "success") {
    if (state.data.status === "ended") {
      const ending = room?.session?.id === id && room.phase === "ending";
      return <Navigate to={ending ? "/interview" : `/sessions/${encodeURIComponent(id)}/report`} replace />;
    }
    return <Workspace key={state.data.id} session={state.data} />;
  }
  return (
    <>
      <TopBar />
      <main className="mx-auto w-full max-w-[760px] px-4 py-8">
        {state.status === "error" ? (
          <>
            <ErrorState error={state.error} title="Could not open this session" onRetry={() => reload()} className="px-0" />
            <Link to="/" className="text-fg-2 underline hover:text-fg">
              All sessions
            </Link>
          </>
        ) : (
          <LoadingState label="Opening the workspace" lines={4} className="px-0" />
        )}
      </main>
    </>
  );
}
