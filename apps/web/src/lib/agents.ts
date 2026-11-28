import type { ToolInfo } from "@fledge/core";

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
