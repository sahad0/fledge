import type { FeedActor } from "../../lib/feed.ts";
import { cx } from "../../lib/cx.ts";

const DOT: Record<FeedActor, string> = { agent: "bg-agent", human: "bg-human", system: "bg-fg-3" };

/** The 6px authorship dot used in the file tree and the session feed. */
export function AuthorDot({ actor, className }: { actor: FeedActor; className?: string }) {
  return <i aria-hidden="true" className={cx("inline-block size-1.5 shrink-0 rounded-full", DOT[actor], className)} />;
}

/** "Agent" and "You" with their gutter bars, so the editor's colours explain themselves. */
export function AuthorLegend() {
  return (
    <span className="flex shrink-0 gap-4 font-sans text-fg-2">
      <span className="flex items-center gap-1.5">
        <i aria-hidden="true" className="h-3 w-0.5 bg-agent" />
        Agent
      </span>
      <span className="flex items-center gap-1.5">
        <i aria-hidden="true" className="h-3 w-0.5 bg-human" />
        You
      </span>
    </span>
  );
}
