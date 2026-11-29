import { useState, type ReactNode } from "react";
import type { RoomView } from "@fledge/core";
import { ChevronLeft } from "lucide-react";
import { Link, Navigate, useNavigate } from "react-router";

import type { FledgeClient } from "../../api/client.ts";
import { errorMessage } from "../../api/errors.ts";
import { Button } from "../../components/ui/Button.tsx";
import { InlineError, LoadingState } from "../../components/ui/States.tsx";
import { TopBar } from "../../components/ui/TopBar.tsx";
import { useNow } from "../../hooks/useNow.ts";
import { endFacts } from "../../lib/room.ts";
import { ConsentSheet } from "./ConsentSheet.tsx";
import { useRoom } from "./RoomContext.tsx";
import { RoomProblems } from "./RoomProblems.tsx";

/** A dark, narrow page for the moments around the interview: connecting, waiting, ending, ended. */
function Moment({
  title,
  children,
  actions,
  view,
  now,
  errorsSince,
}: {
  title: string;
  children?: ReactNode;
  actions?: ReactNode;
  view: RoomView;
  now: number;
  errorsSince?: string | undefined;
}) {
  return (
    <main className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto w-full max-w-[600px] px-4 pt-16 pb-16">
        <p className="m-0 font-mono text-[12px] text-fg-3">
          Live interview{view.company !== null ? ` · ${view.company.name}` : ""}
          {view.service !== null ? ` · ${view.service.origin}` : ""}
        </p>
        <h1 className="mt-2 mb-0 text-[20px] leading-7 font-semibold [overflow-wrap:anywhere]">{title}</h1>
        <div className="mt-3 text-[14px] leading-[22px] text-fg-2 [&_p]:m-0 [&_p+p]:mt-2">{children}</div>
        {actions && <div className="mt-6 flex flex-wrap gap-2">{actions}</div>}
        <RoomProblems view={view} now={now} since={errorsSince} className="mt-6" />
      </div>
    </main>
  );
}

function useAction() {
  const { act } = useRoom();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const run = async (name: string, call: (client: FledgeClient) => Promise<RoomView>) => {
    setBusy(name);
    setError(null);
    try {
      return await act(call);
    } catch (caught) {
      setError(caught);
      return null;
    } finally {
      setBusy(null);
    }
  };
  return { busy, error, run, clearError: () => setError(null) };
}

/** The screens for one room phase. Exported for tests; the page wires it to the live room. */
export function RoomScreen({
  view,
  now,
  busy,
  error,
  onLeave,
  onDismiss,
  onConsent,
  onDecline,
}: {
  view: RoomView;
  now: number;
  busy: string | null;
  error: unknown;
  onLeave: () => void;
  onDismiss: () => Promise<RoomView | null>;
  onConsent: (hash: string) => void;
  onDecline: () => void;
}) {
  const errorLine = error !== null && <InlineError className="mt-4">{errorMessage(error)}</InlineError>;
  const company = view.company?.name ?? "the company";

  switch (view.phase) {
    case "idle":
      return (
        <Moment title="You are not in an interview" view={view} now={now} actions={<HomeLink />}>
          <p>Join one from the sessions page with the code the interviewer gave you.</p>
        </Moment>
      );
    case "joining":
    case "connecting":
      return (
        <Moment
          title="Joining…"
          view={view}
          now={now}
          actions={
            <Button onClick={onLeave} disabled={busy !== null}>
              {busy === "leave" ? "Leaving…" : "Cancel"}
            </Button>
          }
        >
          <p role="status">Connecting to {view.service?.origin ?? "the interview service"}. Nothing from your sessions is shared.</p>
          {errorLine}
        </Moment>
      );
    case "waiting":
      return (
        <Moment
          title={`Waiting for ${company} to let you in`}
          view={view}
          now={now}
          actions={
            <Button onClick={onLeave} disabled={busy !== null}>
              {busy === "leave" ? "Leaving…" : "Leave the waiting room"}
            </Button>
          }
        >
          <p>The interviewer sees that you are waiting, under the name {view.displayName ?? "you gave"}.</p>
          <p>Nothing from your sessions has been shared. When they let you in, you will see who is in the room and what they ask to see, and you decide then.</p>
          {errorLine}
        </Moment>
      );
    case "consent":
      return (
        <ConsentSheet
          view={view}
          now={now}
          busy={busy}
          error={error}
          onConsent={onConsent}
          onDecline={onDecline}
          onLeave={onLeave}
        />
      );
    case "starting":
      return (
        <Moment title="Starting the interview" view={view} now={now}>
          <p role="status">Making a new folder and a new session for the interview. Sharing starts when they are ready.</p>
        </Moment>
      );
    case "live":
    case "paused":
      return view.session === null ? (
        <Moment title="Starting the interview" view={view} now={now} />
      ) : (
        <Navigate to={`/sessions/${encodeURIComponent(view.session.id)}`} replace />
      );
    case "ending":
      return <Ending view={view} now={now} busy={busy} onDismiss={onDismiss} error={errorLine} />;
    case "ended":
      return <Ended view={view} now={now} busy={busy} onDismiss={onDismiss} error={errorLine} />;
  }
}

function HomeLink() {
  return (
    <Link to="/" className="inline-flex h-7 items-center rounded border border-line-2 px-3 font-medium text-fg no-underline hover:bg-raised">
      Back to sessions
    </Link>
  );
}

function Ending({ view, now, busy, onDismiss, error }: { view: RoomView; now: number; busy: string | null; onDismiss: () => Promise<RoomView | null>; error: ReactNode }) {
  const witness = view.witness;
  const last = witness?.lastSeq ?? null;
  const sent = witness?.sentThroughSeq ?? null;
  const signed = witness?.receiptsThroughSeq ?? null;
  const ended = view.ended;
  return (
    <Moment
      title={ended?.message ?? "The interview is ending"}
      view={view}
      now={now}
      actions={
        <Button onClick={() => void onDismiss()} disabled={busy !== null}>
          {busy === "dismiss" ? "Stopping…" : "Stop waiting"}
        </Button>
      }
    >
      <p role="status">Fledge recorded the end, finished the session and is sending the rest of the log. Then the service signs a certificate.</p>
      {last !== null && (
        <dl className="mt-4 mb-0 grid max-w-[360px] grid-cols-[auto_1fr] gap-x-6 font-mono text-[12px] text-fg-2">
          <dt>recorded</dt>
          <dd className="m-0 text-fg">events 0 to {last}</dd>
          <dt>sent</dt>
          <dd className="m-0 text-fg">{sent === null ? "none yet" : `to ${sent}`}</dd>
          <dt>signed for</dt>
          <dd className="m-0 text-fg">{signed === null ? "none yet" : `to ${signed}`}</dd>
          <dt>certificate</dt>
          <dd className="m-0 text-fg">{witness?.certificate === null ? "waiting" : "received"}</dd>
        </dl>
      )}
      <p className="mt-4">Stop waiting if it does not come. Your session and its report stay on this machine; without a certificate the report counts as self-recorded.</p>
      {error}
    </Moment>
  );
}

function Ended({ view, now, busy, onDismiss, error }: { view: RoomView; now: number; busy: string | null; onDismiss: () => Promise<RoomView | null>; error: ReactNode }) {
  const facts = endFacts(view);
  const session = view.session;
  const stopped = view.ended?.reason === "stopped";
  const navigate = useNavigate();
  return (
    <Moment
      title={facts.title}
      view={view}
      now={now}
      errorsSince={view.ended?.at}
      actions={
        <>
          {session !== null && stopped && (
            <Link
              to={`/sessions/${encodeURIComponent(session.id)}`}
              className="inline-flex h-7 items-center rounded border border-line-2 px-3 font-medium text-fg no-underline hover:bg-raised"
            >
              Back to the session
            </Link>
          )}
          {session !== null && (
            <Link
              to={`/sessions/${encodeURIComponent(session.id)}/report`}
              className="inline-flex h-7 items-center rounded border border-fg bg-fg px-3 font-semibold text-[#121212] no-underline hover:bg-white"
            >
              Open the report
            </Link>
          )}
          <Button
            onClick={async () => {
              if ((await onDismiss()) !== null) navigate("/");
            }}
            disabled={busy !== null}
          >
            {busy === "dismiss" ? "Closing…" : "Done"}
          </Button>
        </>
      }
    >
      {view.ended !== null && <p>{view.ended.message}</p>}
      <dl className="mt-4 mb-0 grid grid-cols-[auto_1fr] gap-x-6 gap-y-1">
        <dt className="text-fg-3">Shared</dt>
        <dd className="m-0 text-fg">{facts.shared}</dd>
        {facts.certificate !== null && (
          <>
            <dt className="text-fg-3">Certificate</dt>
            <dd className="m-0 text-fg">{facts.certificate}</dd>
          </>
        )}
        {session !== null && (
          <>
            <dt className="text-fg-3">Your session</dt>
            <dd className="m-0 text-fg">
              {stopped ? "Still recording on this machine only. Carry on, or finish it from the workspace." : "Ended, and kept on this machine with its report."}
            </dd>
          </>
        )}
      </dl>
      {error}
    </Moment>
  );
}

/** /interview: every room phase that is not the workspace. */
export default function InterviewPage() {
  const { view } = useRoom();
  const now = useNow(1000);
  const action = useAction();

  return (
    <>
      <title>Live interview · Fledge</title>
      <TopBar
        title={
          <Link to="/" className="flex items-center gap-1 text-fg-2 no-underline hover:text-fg">
            <ChevronLeft size={12} strokeWidth={1.5} aria-hidden="true" />
            Sessions
          </Link>
        }
      />
      {view === null ? (
        <main className="mx-auto w-full max-w-[600px] px-4 pt-16">
          <LoadingState label="Loading the interview" lines={3} className="px-0" />
        </main>
      ) : (
        <RoomScreen
          view={view}
          now={now}
          busy={action.busy}
          error={action.error}
          onLeave={() => void action.run("leave", (client) => client.leaveRoom(null))}
          onDismiss={() => action.run("dismiss", (client) => client.dismissRoom())}
          onConsent={(hash) => void action.run("consent", (client) => client.consentRoom(hash))}
          onDecline={() => void action.run("decline", (client) => client.declineRoom(null))}
        />
      )}
    </>
  );
}
