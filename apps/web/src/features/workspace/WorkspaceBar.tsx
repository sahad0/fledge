import type { SessionDetail } from "@fledge/core";

import { Button } from "../../components/ui/Button.tsx";
import { Tooltip } from "../../components/ui/Tooltip.tsx";
import { TopBar } from "../../components/ui/TopBar.tsx";
import { useNow } from "../../hooks/useNow.ts";
import type { SocketStatus } from "../../hooks/useReconnectingSocket.ts";
import { cx } from "../../lib/cx.ts";
import { formatClock, formatCountdown, workspaceLabel } from "../../lib/format.ts";

/** Elapsed recording time and, with a limit, the time left. Re-renders once a second on its own. */
function Clocks({ startedAt, limitMinutes, streamStatus }: { startedAt: string; limitMinutes: number | null; streamStatus: SocketStatus }) {
  const now = useNow(1000);
  const start = Date.parse(startedAt);
  const elapsed = (now - start) / 1000;
  const hours = Math.floor(elapsed / 3600);
  const clock = hours > 0 ? formatClock(elapsed) : `00:${formatClock(elapsed)}`;
  const remaining = limitMinutes === null ? null : start + limitMinutes * 60_000 - now;
  return (
    <>
      <span className="flex items-center gap-2 font-mono text-[12px] font-medium" title="Recording">
        <i aria-hidden="true" className="size-2 rounded-full bg-rec" />
        <span className="sr-only">Recording for </span>
        {clock}
      </span>
      {streamStatus === "reconnecting" && (
        <span role="status" className="font-mono text-[12px] text-warn">
          reconnecting
        </span>
      )}
      {remaining !== null && (
        <span
          className={cx("font-mono text-[12px]", remaining < 0 ? "text-fail" : remaining < 5 * 60_000 ? "text-warn" : "text-fg-2")}
          title={`${limitMinutes} minute time limit`}
        >
          {formatCountdown(remaining)}
        </span>
      )}
    </>
  );
}

export function WorkspaceBar({
  session,
  brandWidth,
  streamStatus,
  testsRunning,
  onRunTests,
  onFinish,
  onLeaveRoom,
  roomTimer = false,
}: {
  session: SessionDetail;
  brandWidth: number;
  streamStatus: SocketStatus;
  testsRunning: boolean;
  onRunTests: () => void;
  onFinish: () => void;
  /** Set in a live interview room: leaving replaces Finish, since it ends the interview for everyone. */
  onLeaveRoom?: (() => void) | undefined;
  /** The interviewer set a timer, shown in the room bar; the task's own countdown would only compete with it. */
  roomTimer?: boolean;
}) {
  const task = session.task;
  const noTests = task === null ? "This session has no task file, so there is no test command." : task.testCommand === null ? "The task does not define a test command." : null;
  const title = task?.title ?? session.title;

  return (
    <TopBar
      brandWidth={brandWidth}
      title={
        <>
          <title>{`${title} · Fledge`}</title>
          <h1 className="m-0 truncate text-[13px] font-medium">{title}</h1>
          <span className="truncate font-mono text-[12px] text-fg-3" title={session.workspaceRoot}>
            {workspaceLabel(session)}
          </span>
        </>
      }
    >
      <Clocks startedAt={session.createdAt} limitMinutes={roomTimer ? null : (task?.timeLimitMinutes ?? null)} streamStatus={streamStatus} />
      <span aria-hidden="true" className="h-4 w-px bg-line" />
      {noTests === null ? (
        <Button onClick={onRunTests} disabled={testsRunning}>
          {testsRunning ? "Running tests…" : "Run tests"}
        </Button>
      ) : (
        <Tooltip content={noTests} align="end">
          {(describedBy) => (
            <Button aria-disabled="true" {...describedBy}>
              Run tests
            </Button>
          )}
        </Tooltip>
      )}
      {onLeaveRoom ? (
        <Button onClick={onLeaveRoom}>Leave interview</Button>
      ) : (
        <Button variant="primary" onClick={onFinish}>
          Finish
        </Button>
      )}
    </TopBar>
  );
}
