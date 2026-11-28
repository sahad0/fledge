import type { FledgeEvent, Json } from "@fledge/core";

import { agentLabel, agentName } from "./agents.ts";
import { formatStats } from "./diff.ts";
import { truncate } from "./format.ts";

// One-line summaries of log events for the timeline. Event data is loose JSON from many writers,
// so every read tolerates missing or mistyped fields.

export const EVENT_CATEGORIES = ["prompt", "agent", "edit", "command", "test", "commit", "session"] as const;
export type EventCategory = (typeof EVENT_CATEGORIES)[number];

export const CATEGORY_LABELS: Record<EventCategory, string> = {
  prompt: "Prompts",
  agent: "Agent activity",
  edit: "Edits",
  command: "Commands",
  test: "Tests",
  commit: "Commits",
  session: "Session",
};

export type SummaryTone = "default" | "good" | "bad" | "muted";

export interface EventSummary {
  readonly category: EventCategory;
  readonly label: string;
  readonly text: string;
  readonly tone: SummaryTone;
}

type Data = { readonly [key: string]: Json | undefined };

const str = (value: Json | undefined): string | null =>
  typeof value === "string" && value !== "" ? value : null;
const num = (value: Json | undefined): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;
const bool = (value: Json | undefined): boolean | null => (typeof value === "boolean" ? value : null);
const record = (value: Json | undefined): Data | null =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value : null;

/** `tool.call` with a `launch:<kind>` tool is the user opening a terminal, not agent activity. */
const launchedKind = (event: Pick<FledgeEvent, "type" | "data">): string | null => {
  if (event.type !== "tool.call") return null;
  const tool = str(event.data.tool);
  return tool?.startsWith("launch:") ? tool.slice("launch:".length) : null;
};

export function categoryOf(event: Pick<FledgeEvent, "type" | "data">): EventCategory {
  if (launchedKind(event) !== null) return "session";
  switch (event.type) {
    case "prompt.submitted":
      return "prompt";
    case "agent.response":
    case "tool.call":
    case "tool.result":
      return "agent";
    case "file.edit":
      return "edit";
    case "command.run":
      return "command";
    case "test.run":
      return "test";
    case "git.commit":
      return "commit";
    case "session.start":
    case "session.end":
      return "session";
  }
}

/** The most telling field of a tool call's input: a command, a path, or a search pattern. */
export function toolInputHint(input: Json | undefined): string | null {
  if (typeof input === "string") return input;
  const data = record(input);
  if (data === null) return null;
  for (const key of ["command", "file_path", "path", "pattern", "query", "url", "description", "prompt"]) {
    const value = str(data[key]);
    if (value !== null) return value;
  }
  return null;
}

export function testCounts(passed: number | null, failed: number | null): string {
  if (passed === null && failed === null) return "";
  return `${passed ?? 0} passed, ${failed ?? 0} failed`;
}

export function summarizeEvent(event: FledgeEvent): EventSummary {
  const data: Data = event.data;
  const category = categoryOf(event);
  const launched = launchedKind(event);
  if (launched !== null) return { category, label: "Terminal", text: `Opened ${agentLabel(launched)}`, tone: "muted" };
  switch (event.type) {
    case "session.start": {
      const task = record(data.task);
      const title = str(task?.title) ?? str(data.title);
      return { category, label: "Session", text: title ? `Started on task "${title}"` : "Started", tone: "muted" };
    }
    case "session.end": {
      const reason = str(data.reason);
      const text = reason === null || reason === "user" ? "Ended" : `Ended (${reason})`;
      return { category, label: "Session", text, tone: "muted" };
    }
    case "prompt.submitted":
      return { category, label: "Prompt", text: truncate(str(data.text) ?? "(empty prompt)", 160), tone: "default" };
    case "agent.response":
      return { category, label: "Agent", text: truncate(str(data.text) ?? "(no text)", 160), tone: "default" };
    case "tool.call": {
      const tool = str(data.tool) ?? "tool";
      const hint = toolInputHint(data.input);
      const text = truncate(hint ? `${tool}: ${hint}` : tool, 160);
      if (data.kind === "approval") return { category, label: "Permission", text: `Asked to run ${text}`, tone: "default" };
      return { category, label: "Agent tool", text, tone: "muted" };
    }
    case "tool.result": {
      const tool = str(data.tool) ?? "tool";
      const approval = record(data.approval);
      const decision = str(approval?.decision);
      const status = str(data.status);
      const latency = num(approval?.latencyMs);
      if (decision !== null) {
        const after = latency === null ? "" : ` after ${Math.max(1, Math.round(latency / 1000))} s`;
        return { category, label: "Approval", text: `${tool}: ${decision}${after}`, tone: "default" };
      }
      const failed = status !== null && /error|fail|denied|reject/i.test(status);
      return { category, label: "Tool result", text: `${tool}${status ? ` · ${status}` : ""}`, tone: failed ? "bad" : "muted" };
    }
    case "file.edit": {
      const human = data.actor === "human";
      const label = human ? "Your edit" : "Agent edit";
      const stats = formatStats(num(data.additions), num(data.deletions));
      const path = str(data.path) ?? "(unknown file)";
      return { category, label, text: stats ? `${path}  ${stats}` : path, tone: "default" };
    }
    case "command.run": {
      const failed = bool(data.failed) ?? ((num(data.exitCode) ?? 0) !== 0);
      const exit = num(data.exitCode);
      const suffix = failed && exit !== null ? ` · exit ${exit}` : "";
      return { category, label: "Command", text: truncate(`${str(data.command) ?? "(command)"}${suffix}`, 160), tone: failed ? "bad" : "default" };
    }
    case "test.run": {
      const ok = bool(data.ok);
      const counts = testCounts(num(data.passed), num(data.failed));
      const runner = str(data.runner) ?? "Tests";
      const verdict = ok === null ? "" : ok ? "passed" : "failed";
      const text = counts ? `${runner} · ${counts}` : `${runner} ${verdict}`.trim();
      return { category, label: "Tests", text, tone: ok === null ? "default" : ok ? "good" : "bad" };
    }
    case "git.commit": {
      const sha = str(data.sha)?.slice(0, 7) ?? "";
      const message = str(data.message) ?? "(no message)";
      return { category, label: "Commit", text: truncate(`${sha} ${message}`.trim(), 160), tone: "default" };
    }
  }
}

/** Who acted, for the timeline's detail panel. */
export function actorLabel(event: FledgeEvent): string {
  if (event.type === "file.edit") return event.data.actor === "human" ? "You" : agentName(event.provider);
  switch (event.source) {
    case "agent":
      return agentName(event.provider);
    case "user":
      return "You";
    case "system":
      return "Fledge";
    case "recorder":
      return "Recorder";
  }
}
