import { describe, expect, it } from "vitest";

import { agentsLabel } from "./agents.ts";

describe("agentsLabel", () => {
  it("names the agents the log shows, not the one picked at the start", () => {
    expect(agentsLabel([{ provider: "claude", acted: true }])).toBe("Claude Code");
    expect(agentsLabel([{ provider: "claude", acted: true }, { provider: "codex", acted: true }])).toBe("Claude Code, Codex");
    expect(agentsLabel([{ provider: "codex", acted: false }, { provider: "claude", acted: true }])).toBe("Claude Code, Codex opened");
    expect(agentsLabel([])).toBe("No agent");
    expect(agentsLabel(undefined)).toBe("No agent");
  });
});
