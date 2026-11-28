import type { SessionSummary } from "@fledge/core";
import { Link } from "react-router";

import { Pill } from "../../components/ui/Pill.tsx";
import { useNow } from "../../hooks/useNow.ts";
import { agentLabel } from "../../lib/agents.ts";
import { baseName, formatDateTime, formatDuration, msBetween } from "../../lib/format.ts";

export function sessionHref(session: Pick<SessionSummary, "id" | "status">): string {
  const base = `/sessions/${encodeURIComponent(session.id)}`;
  return session.status === "recording" ? base : `${base}/report`;
}

export function SessionTable({ sessions }: { sessions: ReadonlyArray<SessionSummary> }) {
  const now = useNow(30_000);
  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse text-left text-[13px]">
        <thead>
          <tr className="text-[12px] text-muted">
            <th scope="col" className="px-4 py-2.5 font-semibold">Session</th>
            <th scope="col" className="px-3 py-2.5 font-semibold">Agent</th>
            <th scope="col" className="px-3 py-2.5 font-semibold">Started</th>
            <th scope="col" className="px-3 py-2.5 font-semibold">Duration</th>
            <th scope="col" className="px-3 py-2.5 font-semibold">Status</th>
            <th scope="col" className="px-4 py-2.5 text-right font-semibold">
              <span className="sr-only">Open</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {sessions.map((session) => {
            const recording = session.status === "recording";
            const duration = recording
              ? msBetween(session.createdAt, new Date(now).toISOString())
              : msBetween(session.createdAt, session.endedAt);
            return (
              <tr key={session.id} className="border-t border-line hover:bg-paper/60">
                <td className="max-w-[340px] px-4 py-2.5">
                  <Link to={sessionHref(session)} className="block truncate font-semibold text-ink no-underline hover:underline">
                    {session.title}
                  </Link>
                  <div className="truncate font-mono text-[12px] text-muted" title={session.workspaceRoot}>
                    {baseName(session.workspaceRoot)}
                  </div>
                </td>
                <td className="px-3 py-2.5 whitespace-nowrap">{agentLabel(session.provider)}</td>
                <td className="px-3 py-2.5 whitespace-nowrap tabular-nums">{formatDateTime(session.createdAt)}</td>
                <td className="px-3 py-2.5 whitespace-nowrap tabular-nums">
                  {duration === null ? "Unknown" : recording ? `${formatDuration(duration)} so far` : formatDuration(duration)}
                </td>
                <td className="px-3 py-2.5">
                  <div className="flex items-center gap-1.5">
                    {recording ? (
                      <Pill tone="accent" dot>
                        Recording
                      </Pill>
                    ) : (
                      <Pill tone="neutral">Ended</Pill>
                    )}
                    {session.hasGap && <Pill tone="warn">Log has gaps</Pill>}
                  </div>
                </td>
                <td className="px-4 py-2.5 text-right whitespace-nowrap">
                  <Link
                    to={sessionHref(session)}
                    aria-label={`${recording ? "Open workspace for" : "View report for"} ${session.title}`}
                    className="inline-flex h-7 items-center rounded-[9px] border border-line bg-surface px-2.5 text-[12.5px] font-semibold text-ink no-underline hover:border-line-strong"
                  >
                    {recording ? "Open workspace" : "View report"}
                  </Link>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
