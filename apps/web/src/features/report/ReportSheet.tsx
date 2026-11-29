import { useMemo, type ReactNode } from "react";
import type { CandidateNote, FledgeEvent, Metric, Report, SkillScore } from "@fledge/core";

import { errorMessage } from "../../api/errors.ts";
import { LoadingState } from "../../components/ui/States.tsx";
import type { AsyncState } from "../../hooks/useAsync.ts";
import { agentsLabel } from "../../lib/agents.ts";
import { cx } from "../../lib/cx.ts";
import { formatDate, formatDuration, msBetween, plural, workspaceLabel } from "../../lib/format.ts";
import { placeNotes } from "../../lib/notes.ts";
import { BAND_LABELS, evidenceOf, firstUnverifiedTurn, formatMetricValue, headline, measuredSkills, trustLabel, trustOf } from "../../lib/report.ts";
import { groupTurns } from "../../lib/turns.ts";
import { NoteList, type NoteActions } from "./Notes.tsx";
import { Transcript } from "./Transcript.tsx";
import { TrustSection } from "./Trust.tsx";

export interface ChainResult {
  readonly checked: number;
  readonly firstBrokenSeq: number | null;
}

function Section({ title, children, first = false, className }: { title: string; children: ReactNode; first?: boolean; className?: string }) {
  return (
    <section className={className}>
      <h2 className={cx("mb-0 border-b border-ink pb-2 font-serif text-[20px] leading-7 font-medium", first ? "mt-10" : "mt-12")}>{title}</h2>
      {children}
    </section>
  );
}

function Meta({ report, chain, eventCount }: { report: Report; chain: ChainResult; eventCount: number }) {
  const session = report.session;
  const durationMetric = report.metrics.find((metric) => metric.key === "duration");
  const durationMs =
    durationMetric?.value != null ? durationMetric.value * 1000 : msBetween(session.createdAt, session.endedAt ?? report.generatedAt);
  const broken = chain.firstBrokenSeq;
  const trust = trustLabel(trustOf(report));
  const item = "after:mx-2 after:text-ink-3 after:content-['·'] last:after:content-none";
  return (
    <div className="font-mono text-[12px] leading-5 text-ink-2">
      <p className="m-0">
        <span className={item}>{session.taskTitle ?? session.title}</span>
        <span className={item}>{workspaceLabel(session)}</span>
        <span className={item}>{formatDate(session.createdAt)}</span>
        {durationMs !== null && <span className={item}>{formatDuration(durationMs)}</span>}
      </p>
      <p className="m-0">
        <span className={item}>
          {agentsLabel(report.agents)}
          {/* The model was named for the agent picked at the start; say it only if that agent acted. */}
          {session.model && report.agents?.some((agent) => agent.acted && agent.provider === session.provider) ? `, ${session.model}` : ""}
        </span>
        <span className={cx(item, trust.tone === "concern" && "text-concern")}>{trust.text}</span>
        {broken === null ? (
          <span className={cx(item, "text-strength")}>log verified, {plural(chain.checked || eventCount, "event")}</span>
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
    <dl className="keep-together m-0 grid grid-flow-col grid-cols-2 gap-x-12" style={{ gridTemplateRows: `repeat(${Math.ceil(metrics.length / 2)}, auto)` }}>
      {metrics.map((metric) => (
        <div key={metric.key} className="keep-together flex items-baseline justify-between gap-4 border-b border-rule py-2" title={metric.detail || undefined}>
          <dt className="font-sans text-[14px] leading-[22px] text-ink-2">{metric.label}</dt>
          <dd className="m-0 font-mono text-[13px] leading-[22px]">{formatMetricValue(metric)}</dd>
        </div>
      ))}
    </dl>
  );
}

/** The score, or, when the server found too little to judge, no score and the plain reasons why. */
function Verdict({ report }: { report: Report }) {
  const evidence = evidenceOf(report);
  if (!evidence.sufficient) {
    return (
      <div className="mt-4">
        <p className="m-0 text-ink-2">No score or band is given. The transcript and measurements below are still worth reading.</p>
        {evidence.reasons.length > 0 && (
          <ul className="mt-3 mb-0 list-disc pl-5 font-serif text-[15px] leading-6">
            {evidence.reasons.map((reason) => (
              <li key={reason}>{reason}</li>
            ))}
          </ul>
        )}
      </div>
    );
  }
  return (
    <>
      <div className="mt-6 flex items-baseline gap-4">
        {report.overallScore === null ? (
          <span className="font-serif text-[24px] leading-none font-medium">Not scored</span>
        ) : (
          <>
            <span className="font-sans text-[72px] leading-[72px] font-semibold tracking-[-0.03em]">{Math.round(report.overallScore)}</span>
            <span className="-ml-2 font-sans text-[20px] leading-none text-ink-3">/ 100</span>
            {report.band && <span className="font-serif text-[24px] leading-none font-medium">{BAND_LABELS[report.band]}</span>}
          </>
        )}
      </div>
      <p className="mt-2 mb-0 text-ink-2">
        {measuredSkills(report.skills)} of {report.skills.length} skills measured
      </p>
    </>
  );
}

/**
 * The Dossier: one typeset sheet for a report, whether it comes from this machine's session or
 * from a file someone shared. `noteActions` makes the candidate's notes editable; without it they
 * are read-only. `banner` sits above everything, for the shared view's verification lines.
 */
export function ReportSheet({
  report,
  events,
  onRetryEvents,
  notes,
  noteActions,
  chain,
  banner,
}: {
  report: Report;
  events: AsyncState<ReadonlyArray<FledgeEvent>>;
  onRetryEvents?: () => void;
  notes: ReadonlyArray<CandidateNote>;
  noteActions?: NoteActions;
  chain: ChainResult;
  banner?: ReactNode;
}) {
  // An altered log cannot back a score: withhold the verdict and skills, keep the record visible.
  const alteredAt = chain.firstBrokenSeq;
  const altered = alteredAt !== null;
  const sufficient = evidenceOf(report).sufficient && !altered;
  const eventList = events.status === "success" ? events.data : null;
  const turns = useMemo(() => (eventList === null ? [] : groupTurns(eventList, report.keyMoments)), [eventList, report.keyMoments]);
  const turnStarts = useMemo(() => turns.map((turn) => turn.firstSeq), [turns]);
  const placed = useMemo(() => placeNotes(notes, turnStarts), [notes, turnStarts]);
  // Until the events arrive no turn exists, so every note would look general; hold them back.
  const general = eventList === null ? [] : placed.general;
  const unverifiedFrom = altered ? firstUnverifiedTurn(turnStarts, alteredAt) : null;

  return (
    <>
      <title>{`${report.session.taskTitle ?? report.session.title} report · Fledge`}</title>
      {banner}
      <Meta report={report} chain={chain} eventCount={eventList?.length ?? 0} />
      <h1 className="mt-5 mb-0 max-w-[680px] font-serif text-[32px] leading-10 font-medium tracking-[-0.01em]">
        {altered ? `No score: the log was altered at event ${alteredAt}.` : headline(report)}
      </h1>
      {altered ? (
        <p className="mt-4 mb-0 max-w-[680px] text-ink-2">
          The score, band, finding and skills are withheld because the record cannot be trusted from event {alteredAt} on. The transcript and
          measurements below are shown for reference only.
        </p>
      ) : (
        <Verdict report={report} />
      )}

      {sufficient && (
        <Section title="Skills" first>
          <Skills skills={report.skills} />
        </Section>
      )}

      <Section title="What happened" first={!sufficient}>
        {eventList !== null ? (
          eventList.length === 0 || turns.length === 0 ? (
            <p className="mt-4 mb-0 font-serif text-[15px] leading-6 text-ink-2">Nothing was recorded after the session started.</p>
          ) : (
            <Transcript turns={turns} startMs={Date.parse(eventList[0]?.ts ?? "")} 
              notes={placed.byTurn}
              actions={noteActions}
              unverifiedFrom={unverifiedFrom}
            />
          )
        ) : events.status === "error" ? (
          <div role="alert" className="mt-4">
            <p className="m-0 text-ink-2">Could not load the events. {errorMessage(events.error)}</p>
            {onRetryEvents && (
              <button type="button" onClick={onRetryEvents} className="mt-2 text-ink underline">
                Try again
              </button>
            )}
          </div>
        ) : (
          <LoadingState label="Loading the session" lines={6} tone="paper" className="px-0" />
        )}
      </Section>

      {(general.length > 0 || (noteActions && eventList !== null)) && (
        <Section title="Candidate's notes" className={general.length === 0 ? "no-print" : undefined}>
          <NoteList notes={general} seq={null} actions={noteActions} addLabel="Add a general note" className="mt-4 max-w-[620px]" />
        </Section>
      )}

      <Section title="Measurements">
        {altered && (
          <p className="mt-3 mb-0 font-serif text-[14px] leading-[21px] text-ink-2 italic">
            Counted from a log altered at event {alteredAt}; unverified.
          </p>
        )}
        <Measurements metrics={report.metrics} />
      </Section>

      <TrustSection trust={trustOf(report)} />

      <footer className="mt-12 border-t border-ink pt-3 text-[12.5px] leading-5 text-ink-2">
        <p className="m-0">Scoring version {report.scoringVersion}. Uncalibrated: use it to guide a conversation with the candidate, not as a cutoff.</p>
        {notes.length > 0 && <p className="m-0">Notes are the candidate's own words, added after the work; the log's hash does not cover them.</p>}
        <p className="mt-1 mb-0 font-mono text-[11px] leading-4 break-all text-ink-3">log sha256 {eventList?.at(-1)?.hash ?? "…"}</p>
      </footer>
    </>
  );
}
