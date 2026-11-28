import type { EventData, EventType, FledgeEvent, KeyMoment } from "@fledge/core";
import { describe, expect, it } from "vitest";

import { agentState } from "./agentState.ts";
import { testCounts, toolInputHint } from "./events.ts";
import { feedRow, latestFeedRows } from "./feed.ts";
import { groupTurns } from "./turns.ts";

let nextSeq = 0;
const event = (type: EventType, data: EventData, extra: Partial<FledgeEvent> = {}): FledgeEvent => ({
  v: 1,
  session: "s",
  seq: nextSeq++,
  ts: "2026-11-28T12:00:00Z",
  source: "agent",
  type,
  provider: "claude",
  data,
  prev: null,
  hash: "h",
  ...extra,
});

describe("event helpers", () => {
  it("picks the most telling tool input", () => {
    expect(toolInputHint({ file_path: "src/cart.js", limit: 10 })).toBe("src/cart.js");
    expect(toolInputHint({ command: "pytest -q" })).toBe("pytest -q");
    expect(toolInputHint(null)).toBeNull();
  });
  it("formats test counts", () => {
    expect(testCounts(5, 1)).toBe("5 passed, 1 failed");
    expect(testCounts(null, null)).toBe("");
  });
});

describe("agentState", () => {
  const t1 = "term-1";
  const prompt = event("prompt.submitted", { text: "Add a refund", intent: "prompt", terminalId: t1 }, { source: "user" });
  const ask = event("tool.call", { itemId: null, tool: "Bash", kind: "approval", input: { command: "alembic upgrade head" }, terminalId: t1 });
  const result = event("tool.result", { itemId: "t1", tool: "Bash", status: "completed", approval: { decision: "approved", latencyMs: 900 }, terminalId: t1 });
  const reply = event("agent.response", { text: "Done.", terminalId: t1 });

  it("is idle with nothing going on", () => {
    expect(agentState([], t1)).toBe("idle");
  });
  it("is working between a prompt and the reply", () => {
    expect(agentState([prompt], t1)).toBe("working");
    expect(agentState([prompt, reply], t1)).toBe("idle");
  });
  it("needs an answer while an approval has no result, matched by tool name", () => {
    expect(agentState([prompt, ask], t1)).toBe("needs_answer");
    expect(agentState([prompt, ask, result], t1)).toBe("working");
    const other = event("tool.result", { tool: "Edit", status: "completed", terminalId: t1 });
    expect(agentState([prompt, ask, other], t1)).toBe("needs_answer");
  });
  it("settles a denied prompt when the turn ends", () => {
    expect(agentState([prompt, ask, reply], t1)).toBe("idle");
    expect(agentState([prompt, ask, event("session.end", { reason: "user" }, { provider: null })], t1)).toBe("idle");
  });
  it("keeps two terminals of the same tool apart and ignores events with no terminal", () => {
    const secondPrompt = event("prompt.submitted", { text: "Write docs", intent: "prompt", terminalId: "term-2" }, { source: "user" });
    const untagged = event("tool.call", { itemId: null, tool: "Bash", kind: "approval", input: {} });
    expect(agentState([prompt, ask, secondPrompt], t1)).toBe("needs_answer");
    expect(agentState([prompt, ask, secondPrompt], "term-2")).toBe("working");
    expect(agentState([untagged], t1)).toBe("idle");
  });
});

describe("feed rows", () => {
  it("formats edits, tests and commands like the mockup", () => {
    expect(feedRow(event("file.edit", { path: "api/refunds.py", additions: 6, deletions: 4, actor: "agent" }))).toMatchObject({
      kind: "edit",
      detail: "api/refunds.py +6 −4",
      actor: "agent",
      actorLabel: "Claude Code",
    });
    expect(feedRow(event("file.edit", { path: "a.py", additions: 2, deletions: 1, actor: "human" }, { source: "user", provider: null }))).toMatchObject({
      actor: "human",
      actorLabel: "You",
    });
    expect(feedRow(event("test.run", { command: "pytest -q", passed: 5, failed: 1, ok: false }))?.result).toEqual({ text: "5 passed, 1 failed", tone: "fail" });
    expect(feedRow(event("command.run", { command: "npm test", exitCode: 1 }))?.result).toEqual({ text: "exit 1", tone: "fail" });
    expect(feedRow(event("tool.result", { tool: "Read", status: "completed" }))).toBeNull();
  });
  it("lists newest first and marks unanswered permission prompts as waiting", () => {
    const prompt = event("prompt.submitted", { text: "Go", intent: "prompt" }, { source: "user" });
    const ask = event("tool.call", { tool: "Bash", kind: "approval", input: { command: "alembic upgrade head" } });
    const rows = latestFeedRows([prompt, ask], 5);
    expect(rows.map((row) => row.kind)).toEqual(["ask", "prompt"]);
    expect(rows[0]?.result).toEqual({ text: "waiting", tone: "wait" });
    const answered = latestFeedRows([prompt, ask, event("tool.result", { tool: "Bash", approval: { decision: "approved" } })], 5);
    expect(answered.map((row) => [row.kind, row.result])).toEqual([
      ["answer", null],
      ["ask", null],
      ["prompt", null],
    ]);
  });
});

describe("groupTurns", () => {
  it("cuts the log into prompt turns with compact lines and attached moments", () => {
    const events = [
      event("session.start", {}, { source: "system", provider: null }),
      event("tool.call", { tool: "Read", kind: "other", input: { file_path: "api/payments.py" } }),
      event("prompt.submitted", { text: "Add POST /refunds", intent: "prompt" }, { source: "user" }),
      event("tool.call", { tool: "Read", kind: "other", input: { file_path: "api/payments.py" } }),
      event("tool.call", { tool: "Read", kind: "other", input: { file_path: "api/payments.py" } }),
      event("file.edit", { path: "api/refunds.py", additions: 41, deletions: 0, actor: "agent" }),
      event("test.run", { runner: "pytest", passed: 5, failed: 1, ok: false, origin: "agent" }),
      event("prompt.submitted", { text: "Return 409 for voided payments", intent: "prompt" }, { source: "user" }),
      event("file.edit", { path: "api/refunds.py", additions: 2, deletions: 1, actor: "human" }, { source: "user", provider: null }),
      event("test.run", { runner: "pytest", passed: 6, failed: 0, ok: true, origin: "app" }, { source: "system", provider: null }),
    ];
    const first = events[0]!.seq;
    const moment: KeyMoment = { seq: first + 8, ts: "2026-11-28T12:00:00Z", kind: "strength", title: "Fixed it by hand", detail: "" };
    const turns = groupTurns(events, [moment]);

    expect(turns.map((turn) => [turn.number, turn.prompt])).toEqual([
      [0, null],
      [1, "Add POST /refunds"],
      [2, "Return 409 for voided payments"],
    ]);
    expect(turns[1]?.lines).toEqual([
      { kind: "read", text: "api/payments.py", byHand: false, failed: false },
      { kind: "edit", text: "api/refunds.py +41 −0", byHand: false, failed: false },
      { kind: "test", text: "pytest: 5 passed, 1 failed", byHand: false, failed: true },
    ]);
    expect(turns[2]?.lines[0]).toMatchObject({ kind: "edit", byHand: true });
    expect(turns[2]?.moments).toEqual([moment]);
  });
  it("returns nothing for an empty log", () => {
    expect(groupTurns([], [])).toEqual([]);
  });
  it("credits commands, test runs and commits typed in a shell tab to the candidate", () => {
    const shell = { source: "user" as const, provider: null };
    const events = [
      event("prompt.submitted", { text: "Fix it", intent: "prompt" }, { source: "user" }),
      event("command.run", { command: "npm test", exitCode: 1, failed: true, terminalId: "sh-1" }, shell),
      event("test.run", { command: "npm test", runner: "node", passed: 3, failed: 1, ok: false, origin: "user", terminalId: "sh-1" }, shell),
      event("git.commit", { sha: "abc1234def", message: "Fix totals", filesChanged: 1, origin: "user", terminalId: "sh-1" }, shell),
      event("git.commit", { sha: "9999999aaa", message: "Seen later", filesChanged: 1, origin: "detected" }, { source: "recorder", provider: null }),
    ];
    const lines = groupTurns(events, [])[0]!.lines;
    expect(lines.map((line) => [line.kind, line.byHand])).toEqual([
      ["run", true],
      ["test", true],
      ["commit", true],
      ["commit", false],
    ]);
    expect(events.slice(1, 4).map((e) => feedRow(e)?.actorLabel)).toEqual(["You", "You", "You"]);
    expect(feedRow(events[4]!)?.actorLabel).toBe("Fledge");
  });
});
