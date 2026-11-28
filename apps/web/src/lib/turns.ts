import type { FledgeEvent, Json, KeyMoment } from "@fledge/core";

import { formatStats } from "./diff.ts";
import { testCounts, toolInputHint } from "./events.ts";
import { truncate } from "./format.ts";

// The report's "What happened": the session cut into prompt turns, each with the compact lines
// a reader needs (edits, commands, tests, permission prompts) and the key moments inside it.

export type TurnLineKind = "read" | "edit" | "run" | "test" | "ask" | "commit";

export interface TurnLine {
  readonly kind: TurnLineKind;
  readonly text: string;
  readonly byHand: boolean;
  readonly failed: boolean;
}

export interface Turn {
  /** 1 for the first prompt; 0 for what happened before any prompt. */
  readonly number: number;
  readonly firstSeq: number;
  readonly ts: string;
  readonly prompt: string | null;
  readonly lines: ReadonlyArray<TurnLine>;
  readonly moments: ReadonlyArray<KeyMoment>;
}

const str = (value: Json | undefined): string | null => (typeof value === "string" && value !== "" ? value : null);
const num = (value: Json | undefined): number | null => (typeof value === "number" && Number.isFinite(value) ? value : null);

const READ_TOOLS = new Set(["Read", "Grep", "Glob", "LS"]);
const MAX_READS = 3;

interface Draft {
  number: number;
  firstSeq: number;
  ts: string;
  prompt: string | null;
  lines: TurnLine[];
  reads: string[];
  moments: KeyMoment[];
}

function finish(draft: Draft): Turn {
  const lines = [...draft.lines];
  if (draft.reads.length > 0) {
    const shown = draft.reads.slice(0, MAX_READS).join(", ");
    const more = draft.reads.length > MAX_READS ? ` and ${draft.reads.length - MAX_READS} more` : "";
    lines.unshift({ kind: "read", text: `${shown}${more}`, byHand: false, failed: false });
  }
  return { number: draft.number, firstSeq: draft.firstSeq, ts: draft.ts, prompt: draft.prompt, lines, moments: draft.moments };
}

function lineFor(event: FledgeEvent): TurnLine | null {
  const data = event.data;
  switch (event.type) {
    case "file.edit":
      return {
        kind: "edit",
        text: `${str(data.path) ?? "(unknown file)"} ${formatStats(num(data.additions), num(data.deletions))}`.trim(),
        byHand: data.actor === "human",
        failed: false,
      };
    case "command.run": {
      const exit = num(data.exitCode);
      const failed = data.failed === true || (exit !== null && exit !== 0);
      const command = truncate(str(data.command) ?? "(command)", 90);
      return { kind: "run", text: failed && exit !== null ? `${command}: exit ${exit}` : command, byHand: event.source === "user", failed };
    }
    case "test.run": {
      const counts = testCounts(num(data.passed), num(data.failed));
      const ok = data.ok === true;
      const name = str(data.runner) ?? str(data.command) ?? "tests";
      // The app's Run tests button and a run typed in a shell tab are both the candidate's own.
      return { kind: "test", text: `${name}: ${counts || (ok ? "passed" : "failed")}`, byHand: data.origin === "app" || event.source === "user", failed: !ok };
    }
    case "tool.call":
      if (data.kind !== "approval") return null;
      return { kind: "ask", text: truncate(`${str(data.tool) ?? "tool"} ${toolInputHint(data.input) ?? ""}`.trim(), 90), byHand: false, failed: false };
    case "git.commit":
      return { kind: "commit", text: truncate(`${str(data.sha)?.slice(0, 7) ?? ""} ${str(data.message) ?? ""}`.trim(), 90), byHand: event.source === "user", failed: false };
    default:
      return null;
  }
}

/**
 * Groups events (in seq order) into turns. A turn starts at each submitted prompt; anything before
 * the first prompt becomes turn 0, kept only when it holds lines or moments. Each key moment joins
 * the turn whose seq range contains it.
 */
export function groupTurns(events: ReadonlyArray<FledgeEvent>, moments: ReadonlyArray<KeyMoment>): Turn[] {
  const drafts: Draft[] = [];
  let current: Draft | null = null;
  for (const event of events) {
    if (event.type === "prompt.submitted") {
      current = { number: drafts.filter((draft) => draft.number > 0).length + 1, firstSeq: event.seq, ts: event.ts, prompt: str(event.data.text) ?? "", lines: [], reads: [], moments: [] };
      drafts.push(current);
      continue;
    }
    if (current === null) {
      current = { number: 0, firstSeq: event.seq, ts: event.ts, prompt: null, lines: [], reads: [], moments: [] };
      drafts.push(current);
    }
    const tool = str(event.data.tool);
    if (event.type === "tool.call" && tool !== null && READ_TOOLS.has(tool)) {
      const target = toolInputHint(event.data.input);
      if (target !== null && !current.reads.includes(target)) current.reads.push(target);
      continue;
    }
    const line = lineFor(event);
    if (line !== null) current.lines.push(line);
  }
  for (const moment of [...moments].sort((a, b) => a.seq - b.seq)) {
    const owner = drafts.findLast((draft) => draft.firstSeq <= moment.seq) ?? drafts[0];
    owner?.moments.push(moment);
  }
  return drafts.filter((draft) => draft.number > 0 || draft.lines.length > 0 || draft.reads.length > 0 || draft.moments.length > 0).map(finish);
}
