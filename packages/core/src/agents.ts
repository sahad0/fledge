// Which agents a session used, read from the log alone, so a report recomputed from an exported
// file says the same as the one on the candidate's machine. The agent picked when the session was
// created (`SessionSummary.provider`) is only a starting choice: an interview session starts with
// none, and a session started "for" an agent may never use it.
import type { FledgeEvent } from "./events.ts";

export interface AgentUse {
  /** The provider id the events carry, such as `claude` or `codex`. */
  readonly provider: string;
  /**
   * True when the log holds the agent's own activity: a prompt to it, its replies, tool calls,
   * edits, commands, tests or commits. False when a terminal for it was only opened: for tools
   * Fledge does not record (anything but Claude Code today) that is all the log can say.
   */
  readonly acted: boolean;
}

const isLaunch = (event: FledgeEvent) =>
  event.type === "tool.call" && typeof event.data?.tool === "string" && event.data.tool.startsWith("launch:");

/** Every agent the log shows, in order of first appearance; acted ones and only-opened ones. */
export function agentsInLog(events: ReadonlyArray<FledgeEvent>): AgentUse[] {
  const acted = new Map<string, number>();
  const opened = new Map<string, number>();
  for (const event of events) {
    const provider = event.provider;
    if (provider === null || provider === "" || event.type === "session.start" || event.type === "session.end" || event.type.startsWith("room.")) continue;
    const into = isLaunch(event) ? opened : acted;
    if (!into.has(provider)) into.set(provider, event.seq);
  }
  const all = new Map<string, { seq: number; acted: boolean }>();
  for (const [provider, seq] of opened) all.set(provider, { seq, acted: false });
  for (const [provider, seq] of acted) all.set(provider, { seq: Math.min(seq, all.get(provider)?.seq ?? seq), acted: true });
  return [...all.entries()].sort((a, b) => a[1].seq - b[1].seq).map(([provider, use]) => ({ provider, acted: use.acted }));
}
