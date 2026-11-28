import type { SkillScore } from "@fledge/core";

import { Card, CardHeader } from "../../components/ui/Card.tsx";
import { cx } from "../../lib/cx.ts";
import { scoreTone } from "../../lib/report.ts";

const BAR = { accent: "bg-accent", warn: "bg-warn", fail: "bg-fail" } as const;

export function SkillsCard({ skills }: { skills: ReadonlyArray<SkillScore> }) {
  return (
    <Card aria-labelledby="skills-heading">
      <CardHeader id="skills-heading" title="Skills" />
      <ul className="m-0 list-none px-4 pt-1.5 pb-3.5">
        {skills.map((skill) => (
          <Skill key={skill.key} skill={skill} />
        ))}
      </ul>
    </Card>
  );
}

function Skill({ skill }: { skill: SkillScore }) {
  const measured = skill.score !== null;
  const score = skill.score === null ? null : Math.round(skill.score);
  return (
    <li className="my-[11px]">
      <div className="flex items-baseline justify-between gap-3 text-[13px]">
        <span>
          {skill.label} <span className="text-[11.5px] text-muted">· weight {skill.weight}%</span>
        </span>
        {score === null ? <span className="text-[12.5px] text-muted">Not measured</span> : <b className="tabular-nums">{score}</b>}
      </div>
      {score === null ? (
        <div className="mt-[5px] mb-[3px] h-1.5 rounded-[3px] border border-dashed border-line-strong" aria-hidden="true" />
      ) : (
        <div
          role="meter"
          aria-label={skill.label}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={score}
          className="mt-[5px] mb-[3px] h-1.5 overflow-hidden rounded-[3px] bg-line"
        >
          <div className={cx("h-full rounded-[3px]", BAR[scoreTone(score)])} style={{ width: `${score}%` }} />
        </div>
      )}
      {skill.evidence.length > 0 && (
        <ul className={cx("m-0 list-none p-0 text-[12px]", measured ? "text-muted" : "text-muted italic")}>
          {skill.evidence.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      )}
    </li>
  );
}
