import type { Report } from "@fledge/core";
import { Download } from "lucide-react";
import { Link } from "react-router";

import { Button } from "../../components/ui/Button.tsx";
import { Pill } from "../../components/ui/Pill.tsx";
import { Tooltip } from "../../components/ui/Tooltip.tsx";
import { TopBar } from "../../components/ui/TopBar.tsx";
import { agentLabel } from "../../lib/agents.ts";
import { formatDate, formatDuration, msBetween, plural } from "../../lib/format.ts";

function durationText(report: Report): string | null {
  const metric = report.metrics.find((item) => item.key === "duration");
  if (metric?.value != null) return formatDuration(metric.value * 1000);
  const ms = msBetween(report.session.createdAt, report.session.endedAt);
  return ms === null ? null : formatDuration(ms);
}

export function ReportBar({ report, onShare }: { report: Report; onShare: () => void }) {
  const { session, chain } = report;
  const verified = chain.firstBrokenSeq === null;
  const parts = [formatDate(session.createdAt), durationText(report), agentLabel(session.provider)].filter(Boolean);
  return (
    <TopBar
      title={session.taskTitle ?? session.title}
      subtitle={
        <>
          <Link to="/" className="text-muted underline-offset-2 hover:underline">
            Sessions
          </Link>{" "}
          / {parts.join(" · ")}
        </>
      }
    >
      <title>{`Report: ${session.taskTitle ?? session.title} · Fledge`}</title>
      {verified ? (
        <Tooltip content="Every event was re-hashed and the chain is intact, so nothing was changed or removed after it was written." align="end">
          {(describedBy) => (
            <Pill tone="outline" tabIndex={0} {...describedBy}>
              Log verified · {plural(chain.checked, "event")}
            </Pill>
          )}
        </Tooltip>
      ) : (
        <Pill tone="fail" dot role="status">
          Log check failed at event {chain.firstBrokenSeq}. Events may have been altered
        </Pill>
      )}
      {session.hasGap && (
        <Tooltip content="The recorder knows it missed some events, so this log is incomplete." align="end">
          {(describedBy) => (
            <Pill tone="warn" tabIndex={0} {...describedBy}>
              Log has gaps
            </Pill>
          )}
        </Tooltip>
      )}
      <Tooltip content="Recorded on the candidate's own computer. Fledge checks the log is intact, but no third party watched the session." align="end">
        {(describedBy) => (
          <Pill tone="neutral" tabIndex={0} {...describedBy}>
            Self-recorded
          </Pill>
        )}
      </Tooltip>
      <Button icon={<Download size={14} aria-hidden="true" />} onClick={onShare}>
        Share report
      </Button>
    </TopBar>
  );
}
