import type { FileChange } from "@fledge/core";

import { useNow } from "../../hooks/useNow.ts";
import { agentName } from "../../lib/agents.ts";
import { changedLineRange } from "../../lib/diff.ts";
import { formatRelative } from "../../lib/format.ts";
import type { LastEdit } from "./useSessionEvents.ts";

/** "Lines 11 to 12 changed by Claude Code, 40 seconds ago", from the newest edit we know of. */
export function attributionText(edit: LastEdit | undefined, change: FileChange | undefined, provider: string | null, now: number): string | null {
  if (edit !== undefined) {
    const who = edit.actor === "human" ? "you" : agentName(edit.provider ?? provider);
    const range = edit.diff === null ? null : changedLineRange(edit.diff);
    const what = range === null ? "Changed" : range.from === range.to ? `Line ${range.from} changed` : `Lines ${range.from} to ${range.to} changed`;
    return `${what} by ${who}, ${formatRelative(edit.ts, now)}`;
  }
  if (change !== undefined && change.lastChangedBy !== null) {
    const who = change.lastChangedBy === "human" ? "you" : agentName(provider);
    const when = change.lastChangedAt === null ? "" : `, ${formatRelative(change.lastChangedAt, now)}`;
    return `Last changed by ${who}${when}`;
  }
  return null;
}

export function AttributionStrip({ edit, change, provider }: { edit: LastEdit | undefined; change: FileChange | undefined; provider: string | null }) {
  const now = useNow(15_000);
  const text = attributionText(edit, change, provider, now) ?? "Not changed in this session";
  return (
    <div className="mx-2.5 mb-2.5 flex shrink-0 items-center justify-between gap-3 rounded-lg bg-paper px-2.5 py-[7px] text-[12px] text-muted">
      <span className="truncate">{text}</span>
      <span className="shrink-0">You can edit this file directly. Ctrl+S saves.</span>
    </div>
  );
}
