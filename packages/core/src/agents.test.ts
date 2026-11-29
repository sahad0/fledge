import { describe, expect, it } from "vitest";

import { agentsInLog } from "./agents.ts";
import type { EventSource, EventType, FledgeEvent } from "./events.ts";

let seq = 0;
const event = (type: EventType, source: EventSource, provider: string | null, data: Record<string, unknown> = {}): FledgeEvent =>
  ({ v: 1, session: "s", seq: seq++, ts: "2026-11-29T10:00:00.000Z", source, type, provider, data, prev: null, hash: "h" }) as FledgeEvent;
const start = (provider: string | null) => event("session.start", "recorder", provider, { provider });
const launch = (kind: string) => event("tool.call", "user", kind === "shell" ? null : kind, { tool: `launch:${kind}`, kind: "other" });

describe("agentsInLog", () => {
  it("names an agent opened and used after a session that started with none, as in a live interview", () => {
    seq = 0;
    const log = [start(null), event("room.joined", "room", null), launch("claude"), event("prompt.submitted", "user", "claude", { text: "fix it" }), event("agent.response", "agent", "claude")];
    expect(agentsInLog(log)).toEqual([{ provider: "claude", acted: true }]);
  });

  it("does not claim the agent picked at the start when it never acted", () => {
    seq = 0;
    expect(agentsInLog([start("claude"), launch("shell"), event("command.run", "user", null, { command: "npm test" })])).toEqual([]);
    // Opened but never prompted: opened, not used.
    expect(agentsInLog([start("claude"), launch("claude")])).toEqual([{ provider: "claude", acted: false }]);
  });

  it("lists two agents in the order they first appear", () => {
    seq = 0;
    const log = [start("claude"), launch("codex"), launch("claude"), event("prompt.submitted", "user", "claude"), event("file.edit", "agent", "claude", { actor: "agent" })];
    expect(agentsInLog(log)).toEqual([
      { provider: "codex", acted: false },
      { provider: "claude", acted: true },
    ]);
  });

  it("finds none in a session without agents, and ignores room and session events", () => {
    seq = 0;
    expect(agentsInLog([start(null), event("file.edit", "user", null, { actor: "human" }), event("room.ended", "room", null), event("session.end", "recorder", null)])).toEqual([]);
    expect(agentsInLog([])).toEqual([]);
  });
});
