// The report header names the agents from the log, not the one picked when the session started.
import { scoreSession, type FledgeEvent, type Report, type SessionSummary } from "@fledge/core";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { LogBuilder } from "../../mock/logBuilder.ts";
import { ReportSheet } from "./ReportSheet.tsx";

const START = Date.parse("2026-11-29T10:00:00.000Z");

function report(provider: string | null, build: (log: LogBuilder) => void): { report: Report; events: FledgeEvent[] } {
  const log = new LogBuilder("s1", START);
  log.push("session.start", "recorder", provider, { title: "Interview", workspaceRoot: "<workspace>", provider, model: null, task: null, headSha: null }, 0);
  build(log);
  const events = log.events;
  const session: SessionSummary = {
    id: "s1",
    title: "Interview",
    workspaceRoot: "interview",
    workspaceName: "interview",
    provider,
    agents: [],
    model: provider === null ? null : "claude-sonnet-x",
    createdAt: new Date(START).toISOString(),
    firstActivityAt: null,
    endedAt: events.at(-1)!.ts,
    status: "ended",
    eventCount: events.length,
    lastSeq: events.at(-1)!.seq,
    hasGap: false,
    startHeadSha: null,
    taskId: null,
    taskTitle: null,
  };
  const scored = scoreSession(session, events);
  return {
    events,
    report: {
      ...scored,
      trust: { level: "self-recorded", reasons: [], caveats: [], failure: null, signedBy: null },
      chain: { checked: events.length, firstBrokenSeq: null, reason: null },
      notes: [],
      generatedAt: events.at(-1)!.ts,
    },
  };
}

const meta = ({ report: r, events }: { report: Report; events: FledgeEvent[] }) =>
  renderToStaticMarkup(
    <ReportSheet report={r} events={{ status: "success", data: events, error: null }} notes={[]} chain={{ checked: events.length, firstBrokenSeq: null }} />,
  )
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .split("self-recorded")[0]!;

describe("the agents in the report header", () => {
  it("names Claude Code when it was opened and used in a session that started with no agent", () => {
    const words = meta(
      report(null, (log) => {
        log.push("tool.call", "user", "claude", { itemId: "t1", tool: "launch:claude", kind: "other", input: {}, terminalId: "t1" }, 10);
        log.push("prompt.submitted", "user", "claude", { itemId: null, text: "Fix it.", chars: 7, intent: "prompt" }, 20);
      }),
    );
    expect(words).toContain("Claude Code");
    expect(words).not.toContain("No agent");
  });

  it("says no agent when the one picked at the start never acted, and drops its model", () => {
    const words = meta(report("claude", (log) => log.push("command.run", "user", null, { itemId: null, command: "npm test", exitCode: 0, failed: false, durationMs: 1, output: "" }, 10)));
    expect(words).toContain("No agent");
    expect(words).not.toContain("Claude Code");
    expect(words).not.toContain("claude-sonnet-x");
  });
});
