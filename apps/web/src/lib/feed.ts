import type { FledgeEvent, Json } from "@fledge/core";

import { agentName } from "./agents.ts";
import { companyStatement, verificationSuffix } from "./company.ts";
import { formatStats } from "./diff.ts";
import { toolInputHint } from "./events.ts";
import { truncate } from "./format.ts";

// Rows for the workspace's session feed: "14:02:11  edit  api/refunds.py +6 −4  Claude Code".

export type FeedActor = "agent" | "human" | "system";
export type FeedTone = "pass" | "fail" | "wait";

export interface FeedRow {
  readonly seq: number;
  readonly ts: string;
  readonly kind: string;
  readonly detail: string;
  /** A short coloured outcome after the detail: test counts, an exit code, "waiting". */
  readonly result: { readonly text: string; readonly tone: FeedTone } | null;
  readonly actor: FeedActor;
  readonly actorLabel: string;
}

const str = (value: Json | undefined): string | null => (typeof value === "string" && value !== "" ? value : null);

/**
 * "Agreed to share with Acme Robotics Ltd (domain acme-robotics.com verified by Fledge Rooms)":
 * the company, and what the service said about it as the log recorded it. A log without the
 * company says only the service, as before.
 */
function agreedText(data: { [key: string]: Json }): string {
  const service = str(data.service) ?? "the rooms service";
  const consent = data.consent;
  const company = consent !== null && typeof consent === "object" && !Array.isArray(consent) ? consent.company : undefined;
  const name = company !== null && typeof company === "object" && !Array.isArray(company) ? str(company.name) : null;
  if (name === null) return `Agreed to share with ${service}`;
  const statement = companyStatement(company);
  const suffix = verificationSuffix(statement, service);
  // A verified statement already names the service; the others say whom the sharing goes through.
  return statement.kind === "dns" || statement.kind === "manual" ? `Agreed to share with ${name} ${suffix}` : `Agreed to share with ${name} ${suffix}, through ${service}`;
}
const num = (value: Json | undefined): number | null => (typeof value === "number" && Number.isFinite(value) ? value : null);

function actorOf(event: FledgeEvent): FeedActor {
  if (event.type === "file.edit") return event.data.actor === "human" ? "human" : "agent";
  if (event.source === "agent") return "agent";
  if (event.source === "user") return "human";
  return "system";
}

const ACTOR_LABEL = (event: FledgeEvent, actor: FeedActor) =>
  actor === "human" ? "You" : actor === "agent" ? agentName(event.provider) : event.source === "room" ? "Room" : "Fledge";

/** The display name in a room event's `from`, `by` or `participant`. */
const personName = (value: Json | undefined): string => {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return "Someone";
  return str(value.displayName) ?? "Someone";
};

/** One row per event worth showing; plain tool results are folded into their calls and skipped. */
export function feedRow(event: FledgeEvent, waiting = false): FeedRow | null {
  const data = event.data;
  const actor = actorOf(event);
  const row = (kind: string, detail: string, result: FeedRow["result"] = null): FeedRow => ({
    seq: event.seq,
    ts: event.ts,
    kind,
    detail: truncate(detail, 120),
    result,
    actor,
    actorLabel: ACTOR_LABEL(event, actor),
  });
  switch (event.type) {
    case "session.start":
      return row("start", "Session started");
    case "session.end":
      return row("end", "Session ended");
    case "prompt.submitted":
      return row("prompt", str(data.text) ?? "(empty prompt)");
    case "agent.response":
      return row("reply", str(data.text) ?? "(no text)");
    case "tool.call": {
      const tool = str(data.tool) ?? "tool";
      if (tool.startsWith("launch:")) return row("open", `${agentName(tool.slice("launch:".length))} terminal`);
      const hint = toolInputHint(data.input);
      const text = hint === null ? tool : `${tool} ${hint}`;
      if (data.kind === "approval") return row("ask", text, waiting ? { text: "waiting", tone: "wait" } : null);
      return row("tool", text);
    }
    case "tool.result": {
      const approval = data.approval;
      if (approval === null || typeof approval !== "object" || Array.isArray(approval)) return null;
      const decision = str(approval.decision) ?? "answered";
      return row("answer", `${str(data.tool) ?? "tool"} ${decision}`);
    }
    case "file.edit":
      return row("edit", `${str(data.path) ?? "(unknown file)"} ${formatStats(num(data.additions), num(data.deletions))}`.trim());
    case "command.run": {
      const exit = num(data.exitCode);
      const failed = data.failed === true || (exit !== null && exit !== 0);
      return row("run", str(data.command) ?? "(command)", failed ? { text: exit === null ? "failed" : `exit ${exit}`, tone: "fail" } : null);
    }
    case "test.run": {
      const passed = num(data.passed);
      const failedCount = num(data.failed);
      const ok = data.ok === true;
      const counts = passed === null && failedCount === null ? (ok ? "passed" : "failed") : `${passed ?? 0} passed, ${failedCount ?? 0} failed`;
      return row("test", str(data.command) ?? str(data.runner) ?? "tests", { text: counts, tone: ok ? "pass" : "fail" });
    }
    case "git.commit":
      return row("commit", `${str(data.sha)?.slice(0, 7) ?? ""} ${str(data.message) ?? ""}`.trim());
    case "room.joined":
      return row("room", agreedText(data));
    case "room.participant":
      return row(data.change === "left" ? "left" : "joined", personName(data.participant));
    case "room.question":
      return row("asked", `${personName(data.from)}: ${str(data.text) ?? ""}`);
    case "room.snippet":
      return row("snip", `${personName(data.from)}: ${str(data.text) ?? ""}`);
    case "room.timer":
      return row("timer", str(data.endsAt) === null ? `${personName(data.from)} cleared the timer` : `${personName(data.from)} set the timer`);
    case "room.paused":
      return row("pause", "Sharing paused");
    case "room.resumed":
      return row("resume", "Sharing resumed");
    case "room.file_viewed": {
      const what = data.view === "tree" ? "listed your files" : `opened ${str(data.path) ?? "a file"}`;
      return row("file", `${personName(data.by)} ${what}${data.status === "ok" ? "" : " (nothing sent)"}`);
    }
    case "room.ended":
      return row("end", "Interview ended");
    default:
      return null;
  }
}

/**
 * The newest `limit` rows, newest first. An approval prompt is "waiting" when no later result for
 * the same tool, reply or prompt from that provider has arrived (see agentState for the matching).
 */
export function latestFeedRows(events: ReadonlyArray<FledgeEvent>, limit: number): FeedRow[] {
  const rows: FeedRow[] = [];
  for (let index = events.length - 1; index >= 0 && rows.length < limit; index -= 1) {
    const event = events[index]!;
    const row = feedRow(event, event.type === "tool.call" && event.data.kind === "approval" && !answeredLater(events, index));
    if (row !== null) rows.push(row);
  }
  return rows;
}

function answeredLater(events: ReadonlyArray<FledgeEvent>, index: number): boolean {
  const ask = events[index]!;
  for (const later of events.slice(index + 1)) {
    if (later.type === "session.end") return true;
    if (later.provider !== ask.provider) continue;
    if (later.type === "agent.response" || later.type === "prompt.submitted") return true;
    if (later.type === "tool.result" && (later.data.tool === ask.data.tool || later.data.approval !== undefined)) return true;
  }
  return false;
}

const clock = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });

/** "14:02:11" in local time. */
export function formatTimeOfDay(iso: string): string {
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? clock.format(ms) : "";
}
