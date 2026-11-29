import type { AgentUse, ToolInfo } from "@fledge/core";

const KNOWN: Record<string, string> = {
  claude: "Claude Code",
  codex: "Codex",
  gemini: "Gemini CLI",
  shell: "Plain shell",
};

/** Display name for a provider or terminal kind; falls back to the raw id. */
export function agentLabel(provider: string | null, tools?: ReadonlyArray<ToolInfo>): string {
  if (provider === null || provider === "") return "No agent named";
  const fromTools = tools?.find((tool) => tool.kind === provider)?.label;
  return fromTools ?? KNOWN[provider] ?? provider;
}

/** "the agent" in sentences when the provider is unknown. */
export function agentName(provider: string | null): string {
  return provider === null ? "the agent" : (KNOWN[provider] ?? provider);
}

/**
 * The agents a session used, for headers and lists, from the log (`agentsInLog`), never from the
 * agent picked at the start: "Claude Code", "Claude Code, Codex", "Codex opened" for a terminal
 * whose tool Fledge does not record, and "No agent" when the log shows none.
 */
export function agentsLabel(agents: ReadonlyArray<AgentUse> | undefined): string {
  const list = agents ?? [];
  const acted = list.filter((agent) => agent.acted).map((agent) => agentName(agent.provider));
  const opened = list.filter((agent) => !agent.acted).map((agent) => `${agentName(agent.provider)} opened`);
  const parts = [...acted, ...opened];
  return parts.length === 0 ? "No agent" : parts.join(", ");
}
