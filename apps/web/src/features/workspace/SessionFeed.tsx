import { useMemo } from "react";
import type { FledgeEvent } from "@fledge/core";
import { ChevronDown, ChevronRight } from "lucide-react";

import { cx } from "../../lib/cx.ts";
import { formatTimeOfDay, latestFeedRows, type FeedTone } from "../../lib/feed.ts";
import { plural } from "../../lib/format.ts";
import { AuthorDot } from "./AuthorMark.tsx";

const ROW = 22;
const HEAD = 32;
const TONE: Record<FeedTone, string> = { pass: "text-pass", fail: "text-fail", wait: "text-warn" };

/**
 * The strip under the terminals that shows what is being recorded, newest first. Its height comes
 * from the splitter above it; it shows as many rows as fit.
 */
export function SessionFeed({
  events,
  count,
  height,
  open,
  onToggle,
}: {
  events: ReadonlyArray<FledgeEvent>;
  count: number;
  height: number;
  open: boolean;
  onToggle: () => void;
}) {
  const rowsThatFit = Math.max(1, Math.floor((height - HEAD - 8) / ROW));
  const rows = useMemo(() => latestFeedRows(events, rowsThatFit), [events, rowsThatFit]);
  const Chevron = open ? ChevronDown : ChevronRight;

  return (
    <section aria-labelledby="feed-heading" className="flex shrink-0 flex-col bg-panel" style={{ height: open ? height : HEAD }}>
      <h2 id="feed-heading" className="m-0 flex h-8 shrink-0 items-center px-4 text-[13px] font-semibold">
        <button type="button" aria-expanded={open} aria-controls="feed-rows" onClick={onToggle} className="flex items-center gap-2 outline-offset-2">
          <Chevron size={12} strokeWidth={1.5} className="text-fg-2" aria-hidden="true" />
          Session feed
        </button>
        <span className="ml-2 font-mono text-[12px] font-normal text-fg-3">{plural(count, "event")}</span>
      </h2>
      {open && (
        <ol id="feed-rows" className="m-0 min-h-0 flex-1 list-none overflow-hidden p-0 pb-2" aria-live="polite" aria-relevant="additions">
          {rows.length === 0 && <li className="px-4 text-fg-2">Nothing recorded yet.</li>}
          {rows.map((row, index) => (
            <li
              key={row.seq}
              className={cx(
                "grid h-[22px] grid-cols-[64px_48px_minmax(0,1fr)_auto] items-center gap-x-3 px-4 font-mono text-[12px] whitespace-nowrap",
                index === 0 && "bg-raised",
              )}
            >
              <span className="text-fg-3">{formatTimeOfDay(row.ts)}</span>
              <span className="text-fg-2">{row.kind}</span>
              <span className="flex min-w-0 gap-2">
                <span className="truncate text-fg" title={row.detail}>
                  {row.detail}
                </span>
                {row.result && <span className={cx("shrink-0", TONE[row.result.tone])}>{row.result.text}</span>}
              </span>
              <span className="flex items-center gap-1.5 font-sans text-fg-2">
                <AuthorDot actor={row.actor} />
                {row.actorLabel}
              </span>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
