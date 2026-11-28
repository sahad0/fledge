import { useClient } from "../../api/context.tsx";
import { EmptyState, ErrorState, LoadingState } from "../../components/ui/States.tsx";
import { TopBar } from "../../components/ui/TopBar.tsx";
import { useAsync } from "../../hooks/useAsync.ts";
import { NewSession } from "./NewSession.tsx";
import { SessionTable } from "./SessionTable.tsx";

export function HomePage() {
  const client = useClient();
  const { state, reload } = useAsync(() => client.listSessions(50), [client]);

  return (
    <>
      <title>Sessions · Fledge</title>
      <TopBar />
      <main className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-[760px] px-4 pt-10 pb-16">
          <h1 className="m-0 text-[20px] leading-7 font-semibold">Sessions</h1>
          <NewSession />
          <section aria-labelledby="recent-heading" className="mt-10">
            <h2 id="recent-heading" className="sr-only">
              Recent sessions
            </h2>
            {state.status === "loading" && <LoadingState label="Loading sessions" lines={4} className="px-0" />}
            {state.status === "error" && <ErrorState error={state.error} title="Could not load your sessions" onRetry={() => reload()} className="px-0" />}
            {state.status === "success" &&
              (state.data.sessions.length === 0 ? (
                <EmptyState title="No sessions yet" className="border-t border-line px-0">
                  Start one above with a folder inside a git repository. A fledge.task.json there sets the brief, tests and time limit.
                </EmptyState>
              ) : (
                <SessionTable sessions={state.data.sessions} />
              ))}
          </section>
        </div>
      </main>
    </>
  );
}
