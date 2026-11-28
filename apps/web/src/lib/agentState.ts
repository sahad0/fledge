import type { FledgeEvent } from "@fledge/core";

export type AgentState = "working" | "needs_answer" | "idle";

type Folded = Pick<FledgeEvent, "type" | "data">;

/** The agent terminal an event came from (`data.terminalId`), or null when none is recorded. */
export function terminalOf(event: Folded): string | null {
  const id = event.data.terminalId;
  return typeof id === "string" && id !== "" ? id : null;
}

/**
 * What the agent in one terminal is doing, folded from the session's events that carry its
 * `data.terminalId`: "needs_answer" while a permission prompt (`tool.call` with kind "approval")
 * has no later `tool.result` for the same tool, "working" between a prompt and the agent's reply,
 * otherwise "idle".
 *
 * Approval calls carry no itemId (Claude's PermissionRequest hook has no tool_use_id), so they
 * are matched to results by tool name, oldest first. A reply or a new prompt ends the turn, which
 * also settles any prompt that was denied (a denial produces no tool.result).
 */
export function agentState(events: Iterable<Folded>, terminalId: string): AgentState {
  const pending: string[] = [];
  let working = false;
  for (const event of events) {
    if (event.type === "session.end") {
      pending.length = 0;
      working = false;
      continue;
    }
    if (terminalOf(event) !== terminalId) continue;
    const tool = typeof event.data.tool === "string" ? event.data.tool : "";
    switch (event.type) {
      case "prompt.submitted":
        pending.length = 0;
        working = event.data.intent !== "command";
        break;
      case "agent.response":
        pending.length = 0;
        working = false;
        break;
      case "tool.call":
        if (event.data.kind === "approval") pending.push(tool);
        break;
      case "tool.result": {
        const index = pending.indexOf(tool);
        if (index >= 0) pending.splice(index, 1);
        else if (event.data.approval !== undefined && pending.length > 0) pending.shift();
        break;
      }
      default:
        break;
    }
  }
  if (pending.length > 0) return "needs_answer";
  return working ? "working" : "idle";
}

export const AGENT_STATE_LABELS: Record<AgentState, string> = {
  working: "Working",
  needs_answer: "Needs your answer",
  idle: "Idle",
};
