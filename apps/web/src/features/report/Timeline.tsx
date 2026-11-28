import { useEffect, useMemo, useRef, useState } from "react";
import type { FledgeEvent } from "@fledge/core";
import { useVirtualizer } from "@tanstack/react-virtual";
import { ChevronDown, ChevronRight } from "lucide-react";

import { cx } from "../../lib/cx.ts";
import { CATEGORY_LABELS, categoryOf, EVENT_CATEGORIES, summarizeEvent, type EventCategory } from "../../lib/events.ts";
import { formatClock } from "../../lib/format.ts";
import { EventDetail } from "./EventDetail.tsx";

const TONE = { default: "text-ink", good: "text-accent-ink", bad: "text-fail-ink", muted: "text-muted" } as const;

export interface TimelineFocus {
  readonly seq: number;
  /** Changes on every request, so selecting the same moment twice scrolls again. */
  readonly nonce: number;
}

/** Every event in the log, virtualized, with type filters and expandable detail. */
export function Timeline({ events, startMs, focus }: { events: ReadonlyArray<FledgeEvent>; startMs: number; focus: TimelineFocus | null }) {
  const [hidden, setHidden] = useState<ReadonlySet<EventCategory>>(new Set());
  const [expanded, setExpanded] = useState<ReadonlySet<number>>(new Set());
  const scroller = useRef<HTMLDivElement>(null);
  const rowButtons = useRef(new Map<number, HTMLButtonElement>());

  const counts = useMemo(() => {
    const result = new Map<EventCategory, number>();
    for (const event of events) result.set(categoryOf(event), (result.get(categoryOf(event)) ?? 0) + 1);
    return result;
  }, [events]);
  const visible = useMemo(() => events.filter((event) => !hidden.has(categoryOf(event))), [events, hidden]);

  const virtualizer = useVirtualizer({
    count: visible.length,
    getScrollElement: () => scroller.current,
    estimateSize: () => 35,
    overscan: 12,
    getItemKey: (index) => visible[index]?.seq ?? index,
  });

  // A key moment was chosen: make sure its type is shown, open it, scroll to it, focus it.
  const handled = useRef<number | null>(null);
  useEffect(() => {
    if (focus === null || handled.current === focus.nonce) return;
    const target = events.find((event) => event.seq === focus.seq);
    if (target === undefined) return;
    const category = categoryOf(target);
    if (hidden.has(category)) {
      setHidden((set) => {
        const next = new Set(set);
        next.delete(category);
        return next;
      });
      return; // runs again once the category is visible
    }
    handled.current = focus.nonce;
    setExpanded((set) => new Set(set).add(focus.seq));
    const index = visible.findIndex((event) => event.seq === focus.seq);
    if (index < 0) return;
    virtualizer.scrollToIndex(index, { align: "start" });
    // Once the expanded row has been measured, settle the scroll and move focus to it.
    const frame = requestAnimationFrame(() => {
      virtualizer.scrollToIndex(index, { align: "start" });
      rowButtons.current.get(focus.seq)?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only a new focus request should scroll
  }, [focus, hidden]);

  const toggleCategory = (category: EventCategory) =>
    setHidden((set) => {
      const next = new Set(set);
      if (!next.delete(category)) next.add(category);
      return next;
    });

  const toggleRow = (seq: number) =>
    setExpanded((set) => {
      const next = new Set(set);
      if (!next.delete(seq)) next.add(seq);
      return next;
    });

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-line px-3.5 py-2" role="group" aria-label="Show event types">
        {EVENT_CATEGORIES.filter((category) => (counts.get(category) ?? 0) > 0).map((category) => {
          const on = !hidden.has(category);
          return (
            <button
              key={category}
              type="button"
              aria-pressed={on}
              onClick={() => toggleCategory(category)}
              className={cx(
                "inline-flex h-[26px] items-center gap-1.5 rounded-full border px-2.5 text-[12px] font-semibold",
                on ? "border-ink bg-ink text-white" : "border-line bg-surface text-muted hover:border-line-strong",
              )}
            >
              {CATEGORY_LABELS[category]}
              <span className={cx("tabular-nums", on ? "text-white/75" : "text-muted")}>{counts.get(category)}</span>
            </button>
          );
        })}
        {hidden.size > 0 && (
          <button type="button" onClick={() => setHidden(new Set())} className="ml-1 text-[12px] font-semibold text-accent-ink underline">
            Show all
          </button>
        )}
      </div>

      <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto" role="list" aria-label="Session events">
        {visible.length === 0 ? (
          <p className="m-0 px-4 py-6 text-center text-[13px] text-muted">No events of the selected types.</p>
        ) : (
          <div className="relative w-full" style={{ height: virtualizer.getTotalSize() }}>
            {virtualizer.getVirtualItems().map((item) => {
              const event = visible[item.index]!;
              const summary = summarizeEvent(event);
              const open = expanded.has(event.seq);
              const focused = focus?.seq === event.seq;
              return (
                <div
                  key={item.key}
                  role="listitem"
                  data-index={item.index}
                  ref={virtualizer.measureElement}
                  className={cx("absolute top-0 left-0 w-full border-b border-line", focused && open && "bg-accent-soft/40")}
                  style={{ transform: `translateY(${item.start}px)` }}
                >
                  <button
                    type="button"
                    ref={(node) => {
                      if (node) rowButtons.current.set(event.seq, node);
                      else rowButtons.current.delete(event.seq);
                    }}
                    aria-expanded={open}
                    onClick={() => toggleRow(event.seq)}
                    className="grid w-full grid-cols-[58px_104px_1fr_14px] items-start gap-2.5 px-3.5 py-[7px] text-left text-[13px] outline-offset-[-2px] hover:bg-paper/70"
                  >
                    <time className="pt-px font-mono text-[12px] text-muted">{formatClock((Date.parse(event.ts) - startMs) / 1000)}</time>
                    <span className="truncate pt-px text-[12px] font-semibold text-muted">{summary.label}</span>
                    <span className={cx("min-w-0", open ? "break-words" : "truncate", TONE[summary.tone])}>{summary.text}</span>
                    {open ? <ChevronDown size={14} className="mt-0.5 text-muted" aria-hidden="true" /> : <ChevronRight size={14} className="mt-0.5 text-muted" aria-hidden="true" />}
                  </button>
                  {open && <EventDetail event={event} />}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
