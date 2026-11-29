import { useState } from "react";
import type { SessionSummary } from "@fledge/core";

import { useClient } from "../../api/context.tsx";
import { EmptyState, ErrorState, LoadingState } from "../../components/ui/States.tsx";
import { TopBar } from "../../components/ui/TopBar.tsx";
import { useAsync } from "../../hooks/useAsync.ts";
import { JoinInterview } from "../room/JoinInterview.tsx";
import { DeleteSessionDialog } from "./DeleteSessionDialog.tsx";
import { NewSession } from "./NewSession.tsx";
import { OpenSharedReport } from "./OpenSharedReport.tsx";
import { PracticeTasks } from "./PracticeTasks.tsx";
import { SessionTable } from "./SessionTable.tsx";
import { YourData } from "./YourData.tsx";

export function HomePage() {
  const client = useClient();
  const { state, reload } = useAsync(() => client.listSessions(50), [client]);
  const [provider, setProvider] = useState<string | null>("claude");
  const [deleting, setDeleting] = useState<SessionSummary | null>(null);

  return (
    <>
      <title>Sessions · Fledge</title>
      <TopBar />
      <main className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-[760px] px-4 pt-10 pb-16">
          <div className="flex items-start justify-between gap-4">
            <h1 className="m-0 text-[20px] leading-7 font-semibold">Sessions</h1>
            <OpenSharedReport />
          </div>
          <NewSession provider={provider} onProviderChange={setProvider} />
          <JoinInterview mock={client.mode === "mock"} />
          <PracticeTasks provider={provider} />
          <section aria-labelledby="recent-heading" className="mt-10">
            <h2 id="recent-heading" className="m-0 text-[13px] leading-5 font-semibold">
              Recent sessions
            </h2>
            {state.status === "loading" && <LoadingState label="Loading sessions" lines={4} className="px-0" />}
            {state.status === "error" && <ErrorState error={state.error} title="Could not load your sessions" onRetry={() => reload()} className="px-0" />}
            {state.status === "success" &&
              (state.data.sessions.length === 0 ? (
                <EmptyState title="No sessions yet" className="mt-2 border-t border-line px-0">
                  Start one above with a folder inside a git repository, or pick a practice task.
                </EmptyState>
              ) : (
                <SessionTable sessions={state.data.sessions} onDelete={setDeleting} />
              ))}
          </section>
          <YourData sessionCount={state.status === "success" ? state.data.sessions.length : null} onDeleted={() => reload({ quiet: true })} />
          <DeleteSessionDialog
            session={deleting}
            onClose={() => setDeleting(null)}
            onDeleted={() => {
              setDeleting(null);
              reload({ quiet: true });
            }}
          />
        </div>
      </main>
    </>
  );
}
