import type { FledgeEvent, Json, KeyMoment } from "@fledge/core";

import { companyStatement, verificationSuffix } from "./company.ts";
import { formatStats } from "./diff.ts";
import { testCounts, toolInputHint } from "./events.ts";
import { formatClock, formatDuration, plural, truncate } from "./format.ts";

// The report's "What happened": the session cut into prompt turns, each with the compact lines
// a reader needs (edits, commands, tests, permission prompts) and the key moments inside it.
// In a live interview, what the room did (consent, questions, snippets, the timer, pauses, people
// arriving and leaving, files opened, the end) sits in the turn in progress when it was recorded.

export type TurnLineKind = "read" | "edit" | "run" | "test" | "ask" | "commit";

export interface TurnLine {
  readonly kind: TurnLineKind;
  readonly text: string;
  readonly byHand: boolean;
  readonly failed: boolean;
}

/**
 * Something the live interview room did. Like every other event, a room event belongs to the
 * turn whose prompt came last before it (turn 0 before any prompt). `at` is how many of the
 * turn's lines come before it, so it shows where it happened among the work.
 */
export type RoomEntry =
  | { readonly kind: "consent" | "joined" | "left" | "timer" | "paused" | "resumed" | "files" | "ended"; readonly text: string; readonly at: number }
  | { readonly kind: "question"; readonly who: string; readonly text: string; readonly at: number }
  | { readonly kind: "snippet"; readonly who: string; readonly text: string; readonly language: string | null; readonly at: number };

export interface Turn {
  /** 1 for the first prompt; 0 for what happened before any prompt. */
  readonly number: number;
  readonly firstSeq: number;
  readonly ts: string;
  readonly prompt: string | null;
  readonly lines: ReadonlyArray<TurnLine>;
  readonly moments: ReadonlyArray<KeyMoment>;
  /** Present only when the room did something in this turn, so a session without a room is unchanged. */
  readonly room?: ReadonlyArray<RoomEntry>;
}

const str = (value: Json | undefined): string | null => (typeof value === "string" && value !== "" ? value : null);
const num = (value: Json | undefined): number | null => (typeof value === "number" && Number.isFinite(value) ? value : null);
const record = (value: Json | undefined): { [key: string]: Json } | null =>
  value !== null && value !== undefined && typeof value === "object" && !Array.isArray(value) ? value : null;

const READ_TOOLS = new Set(["Read", "Grep", "Glob", "LS"]);
const MAX_READS = 3;
const MAX_FILES = 3;

type PauseDraft = { kind: "pause"; at: number; length: string | null };
type FilesDraft = { kind: "files"; at: number; by: string; opened: string[]; listings: number; withheld: number };
/** A room entry while its turn is built: file views by one person in a row merge into one. */
type RoomDraft = { kind: "entry"; entry: RoomEntry } | PauseDraft | FilesDraft;

interface Draft {
  number: number;
  firstSeq: number;
  ts: string;
  prompt: string | null;
  lines: TurnLine[];
  reads: string[];
  moments: KeyMoment[];
  room: RoomDraft[];
}

function roomEntry(draft: RoomDraft, shift: number): RoomEntry {
  if (draft.kind === "entry") return { ...draft.entry, at: draft.entry.at + shift };
  if (draft.kind === "pause") return { kind: "paused", text: draft.length ?? "Sharing paused; not resumed before the room ended.", at: draft.at + shift };
  const parts: string[] = [];
  const opened = [...new Set(draft.opened)];
  if (opened.length > 0) {
    const shown = opened.slice(0, MAX_FILES).join(", ");
    const more = opened.length > MAX_FILES ? ` and ${opened.length - MAX_FILES} more` : "";
    parts.push(`opened ${opened.length === 1 ? "" : `${opened.length} files: `}${shown}${more}`);
  }
  if (draft.listings > 0) parts.push(draft.listings === 1 ? "listed the files" : `listed the files ${draft.listings} times`);
  const withheld = draft.withheld > 0 ? ` (${draft.withheld} not sent)` : "";
  return { kind: "files", text: `${draft.by} ${parts.join("; ")}${withheld}`, at: draft.at + shift };
}

function finish(draft: Draft): Turn {
  const lines = [...draft.lines];
  // The reads line goes first, so everything the room did moves down one.
  const room = draft.room.map((entry) => roomEntry(entry, draft.reads.length > 0 ? 1 : 0));
  if (draft.reads.length > 0) {
    const shown = draft.reads.slice(0, MAX_READS).join(", ");
    const more = draft.reads.length > MAX_READS ? ` and ${draft.reads.length - MAX_READS} more` : "";
    lines.unshift({ kind: "read", text: `${shown}${more}`, byHand: false, failed: false });
  }
  const turn: Turn = { number: draft.number, firstSeq: draft.firstSeq, ts: draft.ts, prompt: draft.prompt, lines, moments: draft.moments };
  return room.length > 0 ? { ...turn, room } : turn;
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

const personName = (value: Json | undefined): string => str(record(value)?.displayName) ?? "Someone";
const personLabel = (value: Json | undefined): string => {
  const role = str(record(value)?.role);
  return role === null ? personName(value) : `${personName(value)} (${role})`;
};

function consentText(data: { [key: string]: Json }): string {
  const consent = record(data.consent);
  const company = str(record(consent?.company)?.name) ?? "the company";
  const service = str(data.service) ?? "a rooms service";
  const participants = consent?.participants;
  const people = Array.isArray(participants) ? participants.map((person) => personLabel(person)) : [];
  const files = record(consent?.shared)?.workspaceFiles === true ? "Interviewers could open files" : "Interviewers could not open files";
  const days = num(consent?.retentionDays);
  return [
    `The candidate agreed to share this session with ${company} ${verificationSuffix(companyStatement(consent?.company), service)} through ${service}.`,
    people.length > 0 ? `In the room: ${people.join(", ")}.` : null,
    `${files}${days === null ? "" : `; kept ${plural(days, "day")}`}.`,
  ]
    .filter((part) => part !== null)
    .join(" ");
}

function endText(data: { [key: string]: Json }): string {
  const by = record(data.by) === null ? null : personName(data.by);
  switch (str(data.reason)) {
    case "interviewer_ended":
      return `${by ?? "The interviewer"} ended the interview.`;
    case "candidate_left":
      return "The candidate left, which ended the interview.";
    case "expired":
      return "The interview expired.";
    case "service_ended":
      return "The rooms service ended the interview.";
    default:
      return "The interview ended.";
  }
}

/** Adds a room event to the turn being built. */
function addRoom(current: Draft, event: FledgeEvent, startMs: number, pauses: PauseDraft[]): void {
  const data = event.data;
  const at = current.lines.length;
  const push = (entry: RoomEntry) => current.room.push({ kind: "entry", entry });
  switch (event.type) {
    case "room.joined":
      push({ kind: "consent", text: consentText(data), at });
      return;
    case "room.participant": {
      const left = data.change === "left";
      push({ kind: left ? "left" : "joined", text: `${personLabel(data.participant)} ${left ? "left the room" : "joined the room"}.`, at });
      return;
    }
    case "room.question":
      push({ kind: "question", who: personName(data.from), text: str(data.text) ?? "", at });
      return;
    case "room.snippet":
      push({ kind: "snippet", who: personName(data.from), text: str(data.text) ?? "", language: str(data.language), at });
      return;
    case "room.timer": {
      const endsAt = str(data.endsAt);
      const ends = endsAt === null ? Number.NaN : Date.parse(endsAt);
      const text =
        Number.isFinite(ends) && Number.isFinite(startMs)
          ? `${personName(data.from)} set the timer to end ${formatClock((ends - startMs) / 1000)} into the session. It enforces nothing.`
          : `${personName(data.from)} cleared the timer.`;
      push({ kind: "timer", text, at });
      return;
    }
    case "room.paused": {
      const pause: PauseDraft = { kind: "pause", at, length: null };
      current.room.push(pause);
      pauses.push(pause);
      return;
    }
    case "room.resumed": {
      const ms = num(data.pausedMs);
      const count = num(data.eventsWhilePaused);
      const pause = pauses.pop();
      if (pause !== undefined) {
        const meanwhile = count === null ? "" : `; ${plural(count, "event")} recorded meanwhile, sent in full on resume`;
        pause.length = `Sharing paused for ${ms === null ? "a while" : formatDuration(ms)}${meanwhile}.`;
      }
      push({ kind: "resumed", text: "Sharing resumed.", at });
      return;
    }
    case "room.file_viewed": {
      const by = personName(data.by);
      const last = current.room.at(-1);
      let group: FilesDraft;
      if (last?.kind === "files" && last.by === by && last.at === at) group = last;
      else {
        group = { kind: "files", at, by, opened: [], listings: 0, withheld: 0 };
        current.room.push(group);
      }
      if (data.view === "tree") group.listings += 1;
      else group.opened.push(str(data.path) ?? "a file");
      if (data.status !== "ok") group.withheld += 1;
      return;
    }
    case "room.ended":
      push({ kind: "ended", text: endText(data), at });
      return;
    default:
      return;
  }
}

/**
 * Groups events (in seq order) into turns. A turn starts at each submitted prompt; anything before
 * the first prompt becomes turn 0, kept only when it holds lines, room entries or moments. Each
 * key moment joins the turn whose seq range contains it. File views by one person with no work
 * line between them merge into one entry.
 */
export function groupTurns(events: ReadonlyArray<FledgeEvent>, moments: ReadonlyArray<KeyMoment>): Turn[] {
  const drafts: Draft[] = [];
  let current: Draft | null = null;
  const startMs = Date.parse(events[0]?.ts ?? "");
  const pauses: PauseDraft[] = [];
  for (const event of events) {
    if (event.type === "prompt.submitted") {
      current = { number: drafts.filter((draft) => draft.number > 0).length + 1, firstSeq: event.seq, ts: event.ts, prompt: str(event.data.text) ?? "", lines: [], reads: [], moments: [], room: [] };
      drafts.push(current);
      continue;
    }
    if (current === null) {
      current = { number: 0, firstSeq: event.seq, ts: event.ts, prompt: null, lines: [], reads: [], moments: [], room: [] };
      drafts.push(current);
    }
    if (event.type.startsWith("room.")) {
      addRoom(current, event, startMs, pauses);
      continue;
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
  return drafts
    .filter((draft) => draft.number > 0 || draft.lines.length > 0 || draft.reads.length > 0 || draft.moments.length > 0 || draft.room.length > 0)
    .map(finish);
}
