import { describe, expect, it } from "vitest";

import { ApprovalTracker, claudeHookSettings, planClaudeHook, toolKind, type HookContext } from "./claude.ts";
import { postShellFailure } from "./test/claudeFixtures.ts";

const root = process.platform === "win32" ? "C:\\work\\cart" : "/work/cart";
const abs = (rel: string) => (process.platform === "win32" ? `${root}\\${rel.replaceAll("/", "\\")}` : `${root}/${rel}`);

const ctx = (): HookContext => ({
  sessionId: "s1",
  workspaceRoot: root,
  ts: "2026-11-28T10:00:00.000Z",
  approvals: new ApprovalTracker(),
});

describe("claudeHookSettings", () => {
  it("posts every recorded hook event to Fledge without making decisions", () => {
    const settings = claudeHookSettings("http://127.0.0.1:4317/hooks/claude/tok") as any;
    expect(Object.keys(settings.hooks).sort()).toEqual([
      "PermissionRequest",
      "PostToolUse",
      "PostToolUseFailure",
      "PreToolUse",
      "Stop",
      "UserPromptSubmit",
    ]);
    expect(settings.hooks.PreToolUse).toEqual([
      {
        matcher: "*",
        hooks: [{ type: "http", url: "http://127.0.0.1:4317/hooks/claude/tok", timeout: 10, onFailure: "continue" }],
      },
    ]);
    expect(settings.hooks.Stop[0].matcher).toBeUndefined();
  });
});

describe("planClaudeHook", () => {
  it("tags every event with the terminal the hook came from, when known", () => {
    const failure = postShellFailure(root, "Bash", "npm test", 1, "ℹ tests 2\nℹ pass 1\nℹ fail 1\n", "toolu_1");
    const tagged = planClaudeHook(failure as any, { ...ctx(), terminalId: "term-1" })!;
    expect(tagged.events.length).toBeGreaterThan(1);
    expect(tagged.events.every((event) => event.data.terminalId === "term-1")).toBe(true);
    const untagged = planClaudeHook(failure as any, ctx())!;
    expect(untagged.events.some((event) => "terminalId" in event.data)).toBe(false);
    expect(untagged.key).toBe(tagged.key);
  });

  it("classifies tools", () => {
    expect(["Grep", "Glob", "WebFetch", "Agent", "Task", "TodoWrite", "ExitPlanMode", "Bash"].map(toolKind)).toEqual([
      "search",
      "search",
      "web",
      "subagent",
      "subagent",
      "plan",
      "plan",
      "other",
    ]);
  });

  it("maps a PowerShell failure to tool.result, command.run and a failed test.run", () => {
    const plan = planClaudeHook(
      postShellFailure(root, "PowerShell", "npm.cmd test", 1, "ℹ tests 3\nℹ pass 1\nℹ fail 2\n", "toolu_ps"),
      ctx(),
    )!;
    expect(plan.events.map((event) => event.type)).toEqual(["tool.result", "command.run", "test.run"]);
    expect(plan.events[0]!.data).toMatchObject({ status: "failed", itemId: "toolu_ps" });
    expect(plan.events[1]!.data).toMatchObject({ exitCode: 1, failed: true, command: "npm.cmd test" });
    expect(plan.events[2]!.data).toMatchObject({ ok: false, passed: 1, failed: 2, runner: "node" });
  });

  it("maps a Write that creates a file to an agent file.edit with every line added", () => {
    const plan = planClaudeHook(
      {
        hook_event_name: "PostToolUse",
        tool_name: "Write",
        tool_use_id: "toolu_w",
        tool_input: { file_path: abs("src/new.js"), content: "a\nb\n" },
        tool_response: { type: "create", filePath: abs("src/new.js"), content: "a\nb\n", structuredPatch: [], originalFile: null },
      },
      ctx(),
    )!;
    expect(plan.events[1]!.data).toMatchObject({ path: "src/new.js", additions: 2, deletions: 0, actor: "agent" });
    expect(plan.touches).toEqual([{ path: "src/new.js", itemId: "toolu_w", via: "edit", before: null }]);
  });

  it("logs an agent commit from git's summary line or the reported gitOperation", () => {
    const plan = planClaudeHook(
      {
        hook_event_name: "PostToolUse",
        tool_name: "Bash",
        tool_use_id: "toolu_c",
        tool_input: { command: 'git commit -am "Apply codes"' },
        tool_response: { stdout: "[main 1a2b3c4] Apply codes\n 1 file changed, 9 insertions(+)", stderr: "", interrupted: false },
      },
      ctx(),
    )!;
    expect(plan.events.at(-1)).toMatchObject({
      type: "git.commit",
      data: { sha: "1a2b3c4", message: "Apply codes", filesChanged: 1, origin: "agent" },
    });
  });

  it("times an approval from PermissionRequest to the PostToolUse that follows", () => {
    const context = ctx();
    const input = { command: "rm -rf dist" };
    planClaudeHook({ hook_event_name: "PermissionRequest", tool_name: "Bash", tool_input: input }, { ...context, ts: "2026-11-28T10:00:00.000Z" });
    const plan = planClaudeHook(
      {
        hook_event_name: "PostToolUse",
        tool_name: "Bash",
        tool_use_id: "toolu_rm",
        tool_input: input,
        tool_response: { stdout: "", stderr: "", interrupted: false },
        duration_ms: 1000,
      },
      { ...context, ts: "2026-11-28T10:00:06.000Z" },
    )!;
    expect(plan.events[0]!.data.approval).toEqual({ decision: "allow", latencyMs: 5000 });
  });

  it("records Stop as the final agent response and asks for a ground-truth pass", () => {
    const plan = planClaudeHook({ hook_event_name: "Stop", last_assistant_message: "Done." }, ctx())!;
    expect(plan.reconcile).toBe(true);
    expect(plan.events[0]).toMatchObject({ type: "agent.response", data: { text: "Done.", chars: 5, phase: "final" } });
  });

  it("ignores hook events it does not record", () => {
    expect(planClaudeHook({ hook_event_name: "Notification" }, ctx())).toBeNull();
  });
});
