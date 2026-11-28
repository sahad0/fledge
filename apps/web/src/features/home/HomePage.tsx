import { useClient } from "../../api/context.tsx";
import { Card, CardHeader } from "../../components/ui/Card.tsx";
import { ErrorState, LoadingState } from "../../components/ui/States.tsx";
import { TopBar } from "../../components/ui/TopBar.tsx";
import { useAsync } from "../../hooks/useAsync.ts";
import { FirstRun } from "./FirstRun.tsx";
import { NewSession } from "./NewSession.tsx";
import { SessionTable } from "./SessionTable.tsx";

export function HomePage() {
  const client = useClient();
  const { state, reload } = useAsync(() => client.listSessions(50), [client]);
  const sessions = state.data?.sessions ?? [];
  const firstRun = state.status === "success" && sessions.length === 0;

  return (
    <>
      <title>Sessions · Fledge</title>
      <TopBar />
      <main className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex max-w-[1040px] flex-col gap-5 px-6 py-7">
          <div>
            <h1 className="m-0 text-[22px] font-semibold tracking-[-0.01em]">{firstRun ? "Welcome to Fledge" : "Sessions"}</h1>
            <p className="mt-1 mb-0 text-[13.5px] text-muted">
              {firstRun
                ? "Work on a coding task with real AI agents. Fledge records the session and turns it into a report."
                : "Open a task folder to start a recorded session, or come back to one you started."}
            </p>
          </div>

          <NewSession emphasized={firstRun} />

          {firstRun ? (
            <FirstRun />
          ) : (
            <Card aria-labelledby="recent-heading">
              <CardHeader id="recent-heading" title="Recent sessions" />
              {state.status === "loading" && <LoadingState label="Loading sessions" lines={4} />}
              {state.status === "error" && <ErrorState error={state.error} title="Could not load your sessions" onRetry={() => reload()} />}
              {state.status === "success" && <SessionTable sessions={sessions} />}
            </Card>
          )}
        </div>
      </main>
    </>
  );
}
