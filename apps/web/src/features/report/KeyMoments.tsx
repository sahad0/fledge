import type { KeyMoment } from "@fledge/core";
import { ChevronRight } from "lucide-react";

import { Card, CardHeader } from "../../components/ui/Card.tsx";
import { cx } from "../../lib/cx.ts";
import { formatClock } from "../../lib/format.ts";

const FLAG = { strength: "bg-accent", concern: "bg-warn", neutral: "bg-faint" } as const;
const KIND = { strength: "Strength", concern: "Concern", neutral: "Moment" } as const;

/** The moments that explain the score. Each one jumps to its event in the timeline. */
export function KeyMoments({ moments, startMs, onSelect }: { moments: ReadonlyArray<KeyMoment>; startMs: number; onSelect: (seq: number) => void }) {
  return (
    <Card aria-labelledby="moments-heading">
      <CardHeader id="moments-heading" title="Key moments" />
      {moments.length === 0 ? (
        <p className="m-0 px-4 py-3 text-[13px] text-muted">Nothing stood out in this session.</p>
      ) : (
        <ol className="m-0 list-none px-2 py-1.5">
          {moments.map((moment) => (
            <li key={`${moment.seq}-${moment.title}`} className="border-b border-line last:border-0">
              <button
                type="button"
                onClick={() => onSelect(moment.seq)}
                title="Show in the timeline"
                className="grid w-full grid-cols-[58px_1fr_16px] gap-2.5 rounded-lg px-2 py-[9px] text-left hover:bg-paper"
              >
                <time className="pt-0.5 font-mono text-[12px] text-muted">{formatClock((Date.parse(moment.ts) - startMs) / 1000)}</time>
                <span>
                  <b className="flex items-center text-[13.5px]">
                    <span className={cx("mr-[7px] inline-block size-2 shrink-0 rounded-full", FLAG[moment.kind])} aria-hidden="true" />
                    <span className="sr-only">{KIND[moment.kind]}: </span>
                    {moment.title}
                  </b>
                  <span className="mt-0.5 block text-[12.5px] text-muted">{moment.detail}</span>
                </span>
                <ChevronRight size={15} className="self-center text-muted" aria-hidden="true" />
              </button>
            </li>
          ))}
        </ol>
      )}
    </Card>
  );
}
