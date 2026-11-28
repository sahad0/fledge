import type { EventData, EventType, FledgeEvent } from "@fledge/core";
import { describe, expect, it } from "vitest";

import { actorLabel, categoryOf, summarizeEvent, toolInputHint } from "./events.ts";

const event = (type: EventType, data: EventData, extra: Partial<FledgeEvent> = {}): FledgeEvent => ({
  v: 1,
  session: "s",
  seq: 1,
  ts: "2026-11-28T12:00:00Z",
  source: "agent",
  type,
  provider: "claude",
  data,
  prev: null,
  hash: "h",
  ...extra,
});

describe("summarizeEvent", () => {
  it("summarizes agent and human edits with stats", () => {
    const agentEdit = summarizeEvent(event("file.edit", { path: "api/refunds.py", additions: 41, deletions: 0, actor: "agent" }));
    expect(agentEdit).toEqual({ category: "edit", label: "Agent edit", text: "api/refunds.py  +41 −0", tone: "default" });
    expect(summarizeEvent(event("file.edit", { path: "a.py", actor: "human" })).label).toBe("Your edit");
  });

  it("marks test runs good or bad with counts", () => {
    const failed = summarizeEvent(event("test.run", { runner: "pytest", passed: 3, failed: 2, ok: false }));
    expect(failed).toMatchObject({ category: "test", text: "pytest · 3 passed, 2 failed", tone: "bad" });
    expect(summarizeEvent(event("test.run", { runner: "pytest", ok: true })).text).toBe("pytest passed");
  });

  it("flags failed commands with their exit code", () => {
    expect(summarizeEvent(event("command.run", { command: "npm test", exitCode: 1 }))).toMatchObject({ text: "npm test · exit 1", tone: "bad" });
    expect(summarizeEvent(event("command.run", { command: "ls", exitCode: 0, failed: false })).tone).toBe("default");
  });

  it("puts prompts on one line and tolerates missing fields", () => {
    expect(summarizeEvent(event("prompt.submitted", { text: "Add POST /refunds\nreuse capture_id" })).text).toBe("Add POST /refunds reuse capture_id");
    expect(summarizeEvent(event("prompt.submitted", {})).text).toBe("(empty prompt)");
    expect(summarizeEvent(event("git.commit", { sha: "9c4e1a7f3b2d", message: "Fix totals" })).text).toBe("9c4e1a7 Fix totals");
  });

  it("describes approvals and the session start", () => {
    const approval = summarizeEvent(event("tool.result", { tool: "Edit", approval: { decision: "approved", latencyMs: 4200 } }));
    expect(approval).toMatchObject({ label: "Approval", text: "Edit: approved after 4 s" });
    expect(summarizeEvent(event("session.start", { task: { title: "Add a refund endpoint" } })).text).toBe('Started on task "Add a refund endpoint"');
  });
});

describe("helpers", () => {
  it("groups tool calls with agent activity, but terminal launches with the session", () => {
    expect(categoryOf(event("tool.call", { tool: "Read" }))).toBe("agent");
    expect(categoryOf(event("tool.call", { tool: "launch:claude" }))).toBe("session");
    expect(categoryOf(event("session.end", {}))).toBe("session");
  });
  it("describes terminal launches and permission prompts", () => {
    expect(summarizeEvent(event("tool.call", { tool: "launch:claude" }, { source: "user" })).text).toBe("Opened Claude Code");
    expect(summarizeEvent(event("tool.call", { tool: "Bash", kind: "approval", input: { command: "rm -rf build" } })).text).toBe(
      "Asked to run Bash: rm -rf build",
    );
  });
  it("picks the most telling tool input", () => {
    expect(toolInputHint({ file_path: "src/cart.js", limit: 10 })).toBe("src/cart.js");
    expect(toolInputHint({ command: "pytest -q" })).toBe("pytest -q");
    expect(toolInputHint(null)).toBeNull();
  });
  it("names who acted", () => {
    expect(actorLabel(event("file.edit", { actor: "human" }))).toBe("You");
    expect(actorLabel(event("agent.response", {}))).toBe("Claude Code");
    expect(actorLabel(event("test.run", {}, { source: "system", provider: null }))).toBe("Fledge");
  });
});
