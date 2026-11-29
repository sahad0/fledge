import type { SessionSummary } from "@fledge/core";
import { Link } from "react-router";

import { Tooltip } from "../../components/ui/Tooltip.tsx";
import { useNow } from "../../hooks/useNow.ts";
import { agentsLabel } from "../../lib/agents.ts";
import { formatDuration, msBetween, workspaceLabel } from "../../lib/format.ts";

export function sessionHref(session: Pick<SessionSummary, "id" | "status">): string {
  const base = `/sessions/${encodeURIComponent(session.id)}`;
  return session.status === "recording" ? base : `${base}/report`;
}

const started = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

/** Dense, ruled rows; the whole row opens the workspace (recording) or the report (ended). */
export function SessionTable({ sessions, onDelete }: { sessions: ReadonlyArray<SessionSummary>; onDelete: (session: SessionSummary) => void }) {
  const now = useNow(30_000);
  const head = "h-8 pr-4 text-left text-[12px] font-medium text-fg-3 last:pr-0";
  const cell = "h-9 pr-4 whitespace-nowrap last:pr-0";
  return (
    <table className="w-full table-fixed border-collapse">
      <colgroup>
        <col />
        <col className="w-[128px]" />
        <col className="w-[100px]" />
        <col className="w-[104px]" />
        <col className="w-[68px]" />
        <col className="w-[112px]" />
        <col className="w-[48px]" />
      </colgroup>
      <thead>
        <tr className="border-b border-line">
          <th scope="col" className={head}>Task</th>
          <th scope="col" className={head}>Workspace</th>
          <th scope="col" className={head}>Agent</th>
          <th scope="col" className={head}>Started</th>
          <th scope="col" className={`${head} text-right`}>Duration</th>
          <th scope="col" className={`${head} pl-4`}>Status</th>
          <th scope="col" className={head}>
            <span className="sr-only">Actions</span>
          </th>
        </tr>
      </thead>
      <tbody>
        {sessions.map((session) => {
          const recording = session.status === "recording";
          const duration = msBetween(session.createdAt, recording ? new Date(now).toISOString() : session.endedAt);
          return (
            <tr key={session.id} className="relative border-b border-line hover:bg-panel">
              <td className={`${cell} truncate`}>
                <Link
                  to={sessionHref(session)}
                  className="text-fg no-underline outline-offset-[-1px] after:absolute after:inset-0 focus-visible:outline-none focus-visible:after:outline focus-visible:after:outline-1 focus-visible:after:outline-fg"
                  aria-label={`${session.taskTitle ?? session.title}, ${recording ? "open the workspace" : "read the report"}`}
                >
                  {session.taskTitle ?? session.title}
                </Link>
              </td>
              <td className={`${cell} truncate font-mono text-[12px] text-fg-2`} title={session.workspaceRoot}>
                {workspaceLabel(session)}
              </td>
              <td className={`${cell} truncate text-fg-2`}>{agentsLabel(session.agents)}</td>
              <td className={`${cell} font-mono text-[12px] text-fg-2`}>{started.format(Date.parse(session.createdAt))}</td>
              <td className={`${cell} text-right font-mono text-[12px] text-fg-2`}>{duration === null ? "" : formatDuration(duration)}</td>
              <td className={`${cell} pl-4`}>
                {recording ? (
                  <span className="flex items-center gap-2 text-fg">
                    <i aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-rec" />
                    recording
                  </span>
                ) : session.hasGap ? (
                  <span className="text-warn" title="The recorder knows it missed events">
                    ended, gaps
                  </span>
                ) : (
                  <span className="text-fg-2">ended</span>
                )}
              </td>
              <td className={`${cell} text-right`}>
                {/* Above the row's link overlay, so it takes its own clicks. */}
                {recording ? (
                  <Tooltip content="Finish this session before deleting it." align="end">
                    {(describedBy) => (
                      <button type="button" aria-disabled="true" {...describedBy} className="relative z-10 text-[12px] text-fg-3">
                        Delete
                      </button>
                    )}
                  </Tooltip>
                ) : (
                  <button
                    type="button"
                    onClick={() => onDelete(session)}
                    aria-label={`Delete ${session.taskTitle ?? session.title}`}
                    className="relative z-10 text-[12px] text-fg-2 hover:text-fg hover:underline"
                  >
                    Delete
                  </button>
                )}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
