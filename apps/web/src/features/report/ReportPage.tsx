import type { ReactNode } from "react";
import type { FledgeEvent, Metric, Report, SkillScore } from "@fledge/core";
import { useParams } from "react-router";

import type { FledgeClient } from "../../api/client.ts";
import { useClient } from "../../api/context.tsx";
import { errorMessage } from "../../api/errors.ts";
import { LoadingState } from "../../components/ui/States.tsx";
import { useAsync } from "../../hooks/useAsync.ts";
import { agentLabel } from "../../lib/agents.ts";
import { cx } from "../../lib/cx.ts";
import { baseName, formatDate, formatDuration, msBetween, plural } from "../../lib/format.ts";
import { BAND_LABELS, downloadJson, formatMetricValue, headline, measuredSkills, reportFileName } from "../../lib/report.ts";
import { ReportBar } from "./ReportBar.tsx";
import { Transcript } from "./Transcript.tsx";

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

function Section({ title, children, first = false }: { title: string; children: ReactNode; first?: boolean }) {
  return (
    <section>
      <h2 className={cx("mb-0 border-b border-ink pb-2 font-serif text-[20px] leading-7 font-medium", first ? "mt-10" : "mt-12")}>{title}</h2>
      {children}
    </section>
  );
}

function Meta({ report, eventCount }: { report: Report; eventCount: number }) {
  const session = report.session;
  const durationMetric = report.metrics.find((metric) => metric.key === "duration");
  const durationMs =
    durationMetric?.value != null ? durationMetric.value * 1000 : msBetween(session.createdAt, session.endedAt ?? report.generatedAt);
  const broken = report.chain.firstBrokenSeq;
  const item = "after:mx-2 after:text-ink-3 after:content-['·'] last:after:content-none";
  return (
    <div className="font-mono text-[12px] leading-5 text-ink-2">
      <p className="m-0">
        <span className={item}>{session.taskTitle ?? session.title}</span>
        <span className={item}>{baseName(session.workspaceRoot)}</span>
        <span className={item}>{formatDate(session.createdAt)}</span>
        {durationMs !== null && <span className={item}>{formatDuration(durationMs)}</span>}
      </p>
      <p className="m-0">
        <span className={item}>
          {agentLabel(session.provider)}
          {session.model ? `, ${session.model}` : ""}
        </span>
        <span className={item}>self-recorded</span>
        {broken === null ? (
          <span className={cx(item, "text-strength")}>log verified, {plural(report.chain.checked || eventCount, "event")}</span>
        ) : (
          <span className={cx(item, "text-concern")}>log broken at event {broken}</span>
        )}
        {session.hasGap && <span className={cx(item, "text-concern")}>log has gaps</span>}
      </p>
    </div>
  );
}

function SkillRow({ skill, weakestKey }: { skill: SkillScore; weakestKey: string | null }) {
  // Evidence items arrive as bare clauses; close each so the cell reads as sentences.
  const evidence = skill.evidence.map((item) => (/[.!?"]$/.test(item.trim()) ? item.trim() : `${item.trim()}.`)).join(" ");
  const cell = "border-b border-rule py-2 pr-4 align-top last:pr-0";
  return (
    <tr className="keep-together">
      <th scope="row" className={cx(cell, "w-[176px] text-left font-sans text-[14px] leading-[22px] font-medium")}>
        {skill.label}
      </th>
      <td className={cx(cell, "w-16 text-right font-mono text-[13px] leading-[22px] text-ink-2")}>{skill.weight}%</td>
      <td className={cx(cell, "w-[132px] whitespace-nowrap")}>
        {skill.score === null ? (
          <span className="font-serif text-[14px] leading-[22px] text-ink-2 italic">not measured</span>
        ) : (
          <>
            <span className="inline-block w-7 text-right font-mono text-[13px] leading-[22px] font-medium">{skill.score}</span>
            <span aria-hidden="true" className="relative ml-3 inline-block h-1 w-[72px] bg-rule align-[3px]">
              <i className={cx("absolute inset-y-0 left-0", skill.key === weakestKey ? "bg-concern" : "bg-ink")} style={{ width: `${skill.score}%` }} />
            </span>
          </>
        )}
      </td>
      <td className={cx(cell, "font-serif text-[14px] leading-[21px]", skill.score === null && "text-ink-2 italic")}>
        {evidence || (skill.score === null ? "Nothing in the session to measure this by." : "")}
      </td>
    </tr>
  );
}

function Skills({ skills }: { skills: ReadonlyArray<SkillScore> }) {
  const measured = skills.filter((skill) => skill.score !== null);
  const lowest = measured.reduce<SkillScore | null>((low, skill) => (low === null || (skill.score ?? 0) < (low.score ?? 0) ? skill : low), null);
  const weakestKey = lowest !== null && (lowest.score ?? 100) < 70 && measured.length > 1 ? lowest.key : null;
  const head = "border-b border-rule py-2 pr-4 text-left font-sans text-[12px] leading-4 font-medium text-ink-3 last:pr-0";
  return (
    <table className="w-full border-collapse">
      <thead>
        <tr>
          <th scope="col" className={head}>Skill</th>
          <th scope="col" className={cx(head, "text-right")}>Weight</th>
          <th scope="col" className={head}>Score</th>
          <th scope="col" className={head}>Evidence</th>
        </tr>
      </thead>
      <tbody>
        {skills.map((skill) => (
          <SkillRow key={skill.key} skill={skill} weakestKey={weakestKey} />
        ))}
      </tbody>
    </table>
  );
}

function Measurements({ metrics }: { metrics: ReadonlyArray<Metric> }) {
  return (
    <dl className="m-0 grid grid-flow-col grid-cols-2 gap-x-12" style={{ gridTemplateRows: `repeat(${Math.ceil(metrics.length / 2)}, auto)` }}>
      {metrics.map((metric) => (
        <div key={metric.key} className="keep-together flex items-baseline justify-between gap-4 border-b border-rule py-2" title={metric.detail || undefined}>
          <dt className="font-sans text-[14px] leading-[22px] text-ink-2">{metric.label}</dt>
          <dd className="m-0 font-mono text-[13px] leading-[22px]">{formatMetricValue(metric)}</dd>
        </div>
      ))}
    </dl>
  );
}

/** /sessions/:id/report: the Dossier, a typeset sheet the hiring manager reads and prints. */
export default function ReportPage() {
  const { id = "" } = useParams();
  const client = useClient();
  const report = useAsync(() => client.getReport(id), [client, id]);
  const events = useAsync(() => loadAllEvents(client, id), [client, id]);
  const data = report.state.data;

  return (
    <>
      <ReportBar report={data} onExport={() => data && downloadJson(reportFileName(data), data)} />
      <main className="print-flat min-h-0 flex-1 overflow-y-auto px-4 pt-6 pb-16">
        <article className="paper mx-auto max-w-[880px] bg-paper px-16 pt-12 pb-10 text-[14px] leading-[22px] text-ink">
          {report.state.status === "error" && data === null ? (
            <div role="alert">
              <h1 className="m-0 font-serif text-[24px] leading-8 font-medium">Could not load this report</h1>
              <p className="mt-2 mb-0 text-ink-2">{errorMessage(report.state.error)}</p>
              <button type="button" onClick={() => report.reload()} className="mt-4 text-ink underline">
                Try again
              </button>
            </div>
          ) : data === null ? (
            <LoadingState label="Scoring the session" lines={8} tone="paper" className="p-0" />
          ) : (
            <>
              <title>{`${data.session.taskTitle ?? data.session.title} report · Fledge`}</title>
              <Meta report={data} eventCount={events.state.data?.length ?? 0} />
              <h1 className="mt-5 mb-0 max-w-[680px] font-serif text-[32px] leading-10 font-medium tracking-[-0.01em]">{headline(data)}</h1>
              <div className="mt-6 flex items-baseline gap-4">
                {data.overallScore === null ? (
                  <span className="font-serif text-[24px] leading-none font-medium">Not scored</span>
                ) : (
                  <>
                    <span className="font-sans text-[72px] leading-[72px] font-semibold tracking-[-0.03em]">{Math.round(data.overallScore)}</span>
                    <span className="-ml-2 font-sans text-[20px] leading-none text-ink-3">/ 100</span>
                    {data.band && <span className="font-serif text-[24px] leading-none font-medium">{BAND_LABELS[data.band]}</span>}
                  </>
                )}
              </div>
              <p className="mt-2 mb-0 text-ink-2">
                {measuredSkills(data.skills)} of {data.skills.length} skills measured
              </p>

              <Section title="Skills" first>
                <Skills skills={data.skills} />
              </Section>

              <Section title="What happened">
                {events.state.status === "success" ? (
                  <Transcript events={events.state.data} moments={data.keyMoments} />
                ) : events.state.status === "error" ? (
                  <div role="alert" className="mt-4">
                    <p className="m-0 text-ink-2">Could not load the events. {errorMessage(events.state.error)}</p>
                    <button type="button" onClick={() => events.reload()} className="mt-2 text-ink underline">
                      Try again
                    </button>
                  </div>
                ) : (
                  <LoadingState label="Loading the session" lines={6} tone="paper" className="px-0" />
                )}
              </Section>

              <Section title="Measurements">
                <Measurements metrics={data.metrics} />
              </Section>

              <footer className="mt-12 border-t border-ink pt-3 text-[12.5px] leading-5 text-ink-2">
                <p className="m-0">Scoring version {data.scoringVersion}. Uncalibrated: use it to guide a conversation with the candidate, not as a cutoff.</p>
                <p className="mt-1 mb-0 font-mono text-[11px] leading-4 break-all text-ink-3">
                  log sha256 {events.state.data?.at(-1)?.hash ?? "…"}
                </p>
              </footer>
            </>
          )}
        </article>
      </main>
    </>
  );
}
