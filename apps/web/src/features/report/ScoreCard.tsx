import type { Report } from "@fledge/core";

import { Card } from "../../components/ui/Card.tsx";
import { cx } from "../../lib/cx.ts";
import { BAND_LABELS, bandTone, measuredSkills } from "../../lib/report.ts";

const RADIUS = 61;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

const RING = { accent: "var(--accent)", warn: "var(--warn)", fail: "var(--fail)" } as const;
const BAND_PILL = { accent: "bg-accent-soft text-accent-ink", warn: "bg-warn-soft text-warn-ink", fail: "bg-fail-soft text-fail-ink" } as const;

export function ScoreCard({ report }: { report: Report }) {
  const score = report.overallScore;
  const tone = report.band === null ? "accent" : bandTone(report.band);
  const measured = measuredSkills(report.skills);
  return (
    <Card aria-labelledby="score-heading" className="items-center px-5 pt-5 pb-4 text-center">
      <h2 id="score-heading" className="sr-only">
        Overall score
      </h2>
      <div className="relative my-1.5 size-[150px]">
        <svg viewBox="0 0 150 150" className="size-full -rotate-90" aria-hidden="true">
          <circle cx="75" cy="75" r={RADIUS} fill="none" stroke="var(--line)" strokeWidth="14" />
          {score !== null && (
            <circle
              cx="75"
              cy="75"
              r={RADIUS}
              fill="none"
              stroke={RING[tone]}
              strokeWidth="14"
              strokeDasharray={`${(CIRCUMFERENCE * score) / 100} ${CIRCUMFERENCE}`}
            />
          )}
        </svg>
        <div className="absolute inset-0 grid place-items-center">
          {score === null ? (
            <span className="text-[13px] text-muted">Not scored</span>
          ) : (
            <span>
              <b className="block text-[46px] leading-none tracking-[-0.03em]">{score}</b>
              <small className="block text-[12px] text-muted">out of 100</small>
            </span>
          )}
        </div>
      </div>
      {report.band !== null && (
        <span className={cx("mt-1.5 inline-block rounded-full px-3 py-1 text-[13px] font-bold", BAND_PILL[tone])}>{BAND_LABELS[report.band]}</span>
      )}
      <p className="mt-2.5 mb-0 text-[12.5px] text-muted">
        {score === null
          ? `Too little was measured to give an overall score (${measured} of ${report.skills.length} skills).`
          : `Weighted across ${measured} of ${report.skills.length} skills`}
      </p>
      <p className="mt-3 mb-0 rounded-lg bg-paper px-3 py-2 text-left text-[12px] text-muted">
        Scoring {report.scoringVersion} is an uncalibrated first version. Use it to guide a conversation about the session, not
        as a verdict on its own.
      </p>
    </Card>
  );
}
