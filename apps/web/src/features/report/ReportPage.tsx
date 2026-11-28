import { useRef, useState } from "react";
import type { FledgeEvent } from "@fledge/core";
import { Link, useParams } from "react-router";

import type { FledgeClient } from "../../api/client.ts";
import { useClient } from "../../api/context.tsx";
import { Card, CardHeader } from "../../components/ui/Card.tsx";
import { ErrorState, LoadingState } from "../../components/ui/States.tsx";
import { TopBar } from "../../components/ui/TopBar.tsx";
import { useAsync } from "../../hooks/useAsync.ts";
import { plural } from "../../lib/format.ts";
import { downloadJson, reportFileName } from "../../lib/report.ts";
import { ActivityMix } from "./ActivityMix.tsx";
import { KeyMoments } from "./KeyMoments.tsx";
import { MetricsCard } from "./MetricsCard.tsx";
import { ReportBar } from "./ReportBar.tsx";
import { ScoreCard } from "./ScoreCard.tsx";
import { SkillsCard } from "./SkillsCard.tsx";
import { Timeline, type TimelineFocus } from "./Timeline.tsx";

const PAGE = 2000;

async function loadAllEvents(client: FledgeClient, id: string): Promise<FledgeEvent[]> {
  const events: FledgeEvent[] = [];
  let after: number | null = -1;
  while (after !== null) {
    const page = await client.getEvents(id, after, PAGE);
    events.push(...page.events);
    after = page.nextAfterSeq;
  }
  return events;
}

const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** /sessions/:id/report */
export default function ReportPage() {
  const { id = "" } = useParams();
  const client = useClient();
  const report = useAsync(() => client.getReport(id), [client, id]);
  const events = useAsync(() => loadAllEvents(client, id), [client, id]);
  const [focus, setFocus] = useState<TimelineFocus | null>(null);
  const timelineCard = useRef<HTMLElement>(null);

  if (report.state.status !== "success") {
    return (
      <>
        <TopBar />
        <main className="grid flex-1 place-items-center">
          {report.state.status === "error" ? (
            <div>
              <ErrorState error={report.state.error} title="Could not load this report" onRetry={() => report.reload()} />
              <p className="m-0 text-center text-[13px]">
                <Link to="/" className="font-semibold text-accent-ink underline">
                  Back to all sessions
                </Link>
              </p>
            </div>
          ) : (
            <LoadingState label="Scoring the session" lines={5} className="w-[420px]" />
          )}
        </main>
      </>
    );
  }

  const data = report.state.data;
  const firstTs = events.state.data?.[0]?.ts ?? data.session.createdAt;
  const startMs = Date.parse(firstTs);

  const selectMoment = (seq: number) => {
    setFocus({ seq, nonce: Date.now() });
    timelineCard.current?.scrollIntoView({ behavior: reducedMotion() ? "auto" : "smooth", block: "start" });
  };

  return (
    <>
      <ReportBar report={data} onShare={() => downloadJson(reportFileName(data), data)} />
      <main className="min-h-0 flex-1 overflow-y-auto">
        {data.session.status === "recording" && (
          <div className="mx-[18px] mt-4 rounded-lg bg-warn-soft px-4 py-2.5 text-[13px] text-warn-ink">
            This session is still recording, so the report will change.{" "}
            <Link to={`/sessions/${encodeURIComponent(id)}`} className="font-semibold underline">
              Back to the workspace
            </Link>
          </div>
        )}
        <div className="grid grid-cols-[minmax(320px,380px)_minmax(0,1fr)] items-start gap-3.5 px-[18px] py-4">
          <div className="flex flex-col gap-3.5">
            <ScoreCard report={data} />
            <SkillsCard skills={data.skills} />
            <ActivityMix toolUse={data.toolUse} />
          </div>
          <div className="flex min-w-0 flex-col gap-3.5">
            <KeyMoments moments={data.keyMoments} startMs={startMs} onSelect={selectMoment} />
            <MetricsCard metrics={data.metrics} />
            <Card ref={timelineCard} aria-labelledby="timeline-heading" className="h-[min(720px,calc(100vh_-_120px))] scroll-mt-4">
              <CardHeader
                id="timeline-heading"
                title="Timeline"
                actions={events.state.data && <span className="text-[12px] text-muted">{plural(events.state.data.length, "event")}</span>}
              />
              {events.state.status === "success" ? (
                <Timeline events={events.state.data} startMs={startMs} focus={focus} />
              ) : events.state.status === "error" ? (
                <ErrorState error={events.state.error} title="Could not load the events" onRetry={() => events.reload()} />
              ) : (
                <LoadingState label="Loading the timeline" lines={10} />
              )}
            </Card>
          </div>
        </div>
      </main>
    </>
  );
}
