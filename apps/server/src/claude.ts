// Claude Code recording: the `--settings` hooks Fledge launches Claude with, and the mapping from
// hook payloads (https://code.claude.com/docs/en/hooks) to Fledge events.
import {
  boundedJson,
  canonicalJson,
  detectGitCommit,
  detectTestRun,
  diffTexts,
  eventInput,
  formatUnifiedDiff,
  hunkStats,
  isSecretPath,
  unifiedDiffStats,
  type DiffHunk,
  type EventInput,
  type Json,
  type ToolKind,
} from "@fledge/core";
import { sha256Hex } from "@fledge/core/node";
import { z } from "zod";

import { toWorkspacePath } from "./workspace.ts";

export const PROVIDER = "claude";

const SECRET_WITHHELD = "[secret file content withheld]";

const HOOKED_EVENTS = [
  "UserPromptSubmit",
  "PreToolUse",
  "PermissionRequest",
  "PostToolUse",
  "PostToolUseFailure",
  "Stop",
] as const;
const TOOL_EVENTS = new Set(["PreToolUse", "PermissionRequest", "PostToolUse", "PostToolUseFailure"]);

/**
 * Settings passed with `claude --settings <file>`. HTTP hooks post every event to Fledge; nothing
 * in the user's or the project's own Claude config is touched. Fledge answers without a decision,
 * so the hooks never change what Claude does, and a Fledge outage only loses events.
 */
export function claudeHookSettings(hookUrl: string): Record<string, unknown> {
  const handler = { type: "http", url: hookUrl, timeout: 10, onFailure: "continue" };
  return {
    hooks: Object.fromEntries(
      HOOKED_EVENTS.map((event) => [
        event,
        [TOOL_EVENTS.has(event) ? { matcher: "*", hooks: [handler] } : { hooks: [handler] }],
      ]),
    ),
  };
}

/** The fields Fledge reads. Hook input carries more; unknown fields pass through untouched. */
export const ClaudeHookPayload = z
  .object({
    hook_event_name: z.string(),
    session_id: z.string().optional(),
    prompt_id: z.string().optional(),
    cwd: z.string().optional(),
    prompt: z.string().optional(),
    tool_name: z.string().optional(),
    tool_input: z.unknown().optional(),
    tool_response: z.unknown().optional(),
    tool_use_id: z.string().optional(),
    error: z.string().optional(),
    is_interrupt: z.boolean().optional(),
    duration_ms: z.number().optional(),
    last_assistant_message: z.string().optional(),
  })
  .passthrough();
export type ClaudeHookPayload = z.infer<typeof ClaudeHookPayload>;

const SEARCH_TOOLS = new Set(["Grep", "Glob", "LS", "ToolSearch"]);
const WEB_TOOLS = new Set(["WebFetch", "WebSearch"]);
const SUBAGENT_TOOLS = new Set(["Agent", "Task", "Workflow"]);
const PLAN_TOOLS = new Set(["TodoWrite", "TaskCreate", "TaskUpdate", "ExitPlanMode", "EnterPlanMode"]);
export const EDIT_TOOLS = new Set(["Edit", "MultiEdit", "Write", "NotebookEdit"]);
export const SHELL_TOOLS = new Set(["Bash", "PowerShell"]);

export function toolKind(tool: string): ToolKind {
  if (SEARCH_TOOLS.has(tool)) return "search";
  if (WEB_TOOLS.has(tool)) return "web";
  if (SUBAGENT_TOOLS.has(tool)) return "subagent";
  if (PLAN_TOOLS.has(tool)) return "plan";
  return "other";
}

/** A file the agent changed, so the recorder can account for it in its workspace snapshot. */
export interface AgentFileTouch {
  /** Workspace-relative path. */
  readonly path: string;
  readonly itemId: string | null;
  readonly via: "edit" | "bash";
  /** Content before the agent's change when the tool reported it (null: did not exist). */
  readonly before?: string | null;
}

export interface HookPlan {
  /** Idempotency key: a replayed hook with the same key records nothing. */
  readonly key: string;
  readonly events: ReadonlyArray<EventInput>;
  readonly touches: ReadonlyArray<AgentFileTouch>;
  /** Stop: diff the workspace against the last snapshot afterwards. */
  readonly reconcile: boolean;
}

type Loose = Record<string, unknown>;
const asRecord = (value: unknown): Loose =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Loose) : {};
const asString = (value: unknown): string | null => (typeof value === "string" ? value : null);

/**
 * Pairs a PermissionRequest (which has no tool_use_id) with the PostToolUse that follows it, to
 * time how long the user took to approve. Denials fire no hook, so they are not timed.
 */
export class ApprovalTracker {
  static readonly MAX_AGE_MS = 30 * 60 * 1000;
  readonly #pending = new Map<string, Array<{ tool: string; input: string; at: number }>>();

  request(sessionId: string, tool: string, input: unknown, at: number): void {
    const list = (this.#pending.get(sessionId) ?? []).filter((entry) => at - entry.at < ApprovalTracker.MAX_AGE_MS);
    list.push({ tool, input: canonicalJson(input ?? null), at });
    this.#pending.set(sessionId, list);
  }

  resolve(
    sessionId: string,
    tool: string,
    input: unknown,
    at: number,
    durationMs: number | null,
  ): { decision: string; latencyMs: number } | null {
    const list = this.#pending.get(sessionId) ?? [];
    const key = canonicalJson(input ?? null);
    let index = list.findIndex((entry) => entry.tool === tool && entry.input === key);
    if (index < 0) index = list.findIndex((entry) => entry.tool === tool);
    if (index < 0) return null;
    const [entry] = list.splice(index, 1);
    const startedAt = at - (durationMs ?? 0);
    return { decision: "allow", latencyMs: Math.max(0, Math.round(startedAt - entry!.at)) };
  }

  forget(sessionId: string): void {
    this.#pending.delete(sessionId);
  }
}

export interface HookContext {
  readonly sessionId: string;
  readonly workspaceRoot: string;
  readonly ts: string;
  readonly approvals: ApprovalTracker;
  /** The Fledge terminal whose Claude posted the hook; added to every event as `terminalId`. */
  readonly terminalId?: string | null;
}

function hunksFrom(value: unknown): DiffHunk[] | null {
  if (!Array.isArray(value)) return null;
  const hunks: DiffHunk[] = [];
  for (const raw of value) {
    const hunk = asRecord(raw);
    const lines = Array.isArray(hunk.lines) ? hunk.lines.filter((line) => typeof line === "string") : null;
    if (
      typeof hunk.oldStart !== "number" ||
      typeof hunk.oldLines !== "number" ||
      typeof hunk.newStart !== "number" ||
      typeof hunk.newLines !== "number" ||
      lines === null
    ) {
      return null;
    }
    hunks.push({
      oldStart: hunk.oldStart,
      oldLines: hunk.oldLines,
      newStart: hunk.newStart,
      newLines: hunk.newLines,
      lines: lines.filter((line) => line !== "\\ No newline at end of file"),
    });
  }
  return hunks;
}

interface EditDiff {
  readonly diff: string | null;
  readonly additions: number | null;
  readonly deletions: number | null;
  readonly before: string | null | undefined;
}

/** Diff and stats of an Edit, MultiEdit, Write or NotebookEdit from its tool response. */
function editDiff(tool: string, path: string, input: Loose, response: Loose): EditDiff {
  if (tool === "NotebookEdit") {
    const before = asString(response.original_file);
    const after = asString(response.updated_file);
    if (before !== null && after !== null) return { ...diffTexts(path, before, after), before };
    return { diff: null, additions: null, deletions: null, before: undefined };
  }
  const before =
    "originalFile" in response
      ? (asString(response.originalFile) ?? (response.originalFile === null ? null : undefined))
      : undefined;
  const hunks = hunksFrom(response.structuredPatch);
  const created = response.type === "create" || (tool === "Write" && before === null);
  if (hunks !== null && hunks.length > 0) {
    return { diff: formatUnifiedDiff(path, hunks, { created }), ...hunkStats(hunks), before };
  }
  // A newly created file reports an empty structuredPatch: the whole content is the addition.
  const content = asString(response.content) ?? asString(input.content);
  if (created && content !== null) return { ...diffTexts(path, null, content), before: null };
  const gitDiff = asRecord(response.gitDiff);
  const patch = asString(gitDiff.patch);
  if (patch !== null) {
    const stats = unifiedDiffStats(patch);
    return {
      diff: patch,
      additions: typeof gitDiff.additions === "number" ? gitDiff.additions : stats.additions,
      deletions: typeof gitDiff.deletions === "number" ? gitDiff.deletions : stats.deletions,
      before,
    };
  }
  if (hunks !== null) return { diff: "", additions: 0, deletions: 0, before };
  return { diff: null, additions: null, deletions: null, before };
}

/** `Exit code 2\n<output>` from a failed Bash or PowerShell call. */
function parseShellError(error: string): { exitCode: number | null; output: string } {
  const match = /^Exit code (-?\d+)\r?\n?/.exec(error);
  if (match === null) return { exitCode: null, output: error };
  return { exitCode: Number(match[1]), output: error.slice(match[0].length) };
}

function shellOutput(response: Loose): string {
  return [asString(response.stdout), asString(response.stderr)]
    .filter((part): part is string => part !== null && part.length > 0)
    .join("\n");
}

function keyFor(ctx: HookContext, kind: string, id: string | undefined, payload: unknown): string {
  return `claude:${ctx.sessionId}:${kind}:${id ?? sha256Hex(canonicalJson(payload))}`;
}

/** The events one Claude Code hook call records. Null for hook events Fledge does not record. */
export function planClaudeHook(payload: ClaudeHookPayload, ctx: HookContext): HookPlan | null {
  const plan = planEvents(payload, ctx);
  const terminalId = ctx.terminalId ?? null;
  if (plan === null || terminalId === null) return plan;
  return { ...plan, events: plan.events.map((event) => ({ ...event, data: { ...event.data, terminalId } })) };
}

function planEvents(payload: ClaudeHookPayload, ctx: HookContext): HookPlan | null {
  const base = { session: ctx.sessionId, ts: ctx.ts, provider: PROVIDER } as const;
  const atMs = Date.parse(ctx.ts);
  const tool = payload.tool_name ?? "unknown";
  const itemId = payload.tool_use_id ?? null;
  const input = asRecord(payload.tool_input);
  // A tool reading or writing a secret file (.env, keys) would put its content in the log: keep
  // only the path, never the content, in its inputs, outputs and diff.
  const secretPath = [input.file_path, input.notebook_path, input.path].find(
    (value): value is string => typeof value === "string" && isSecretPath(value),
  );
  const toolInput = (): Json =>
    secretPath === undefined ? boundedJson(payload.tool_input) : { file_path: secretPath, content: SECRET_WITHHELD };

  switch (payload.hook_event_name) {
    case "UserPromptSubmit": {
      const text = payload.prompt ?? "";
      const id = payload.prompt_id === undefined ? undefined : `${payload.session_id ?? ""}:${payload.prompt_id}`;
      return {
        key: keyFor(ctx, "prompt", id, payload),
        events: [
          eventInput("prompt.submitted", {
            ...base,
            source: "user",
            data: {
              itemId: payload.prompt_id ?? null,
              text,
              chars: text.length,
              intent: text.trimStart().startsWith("/") ? "command" : "prompt",
            },
          }),
        ],
        touches: [],
        reconcile: false,
      };
    }

    case "PreToolUse":
      return {
        key: keyFor(ctx, "pre", payload.tool_use_id, payload),
        events: [
          eventInput("tool.call", {
            ...base,
            source: "agent",
            data: { itemId, tool, kind: toolKind(tool), input: toolInput() },
          }),
        ],
        touches: [],
        reconcile: false,
      };

    case "PermissionRequest":
      ctx.approvals.request(ctx.sessionId, tool, payload.tool_input, atMs);
      return {
        key: keyFor(ctx, "permission", undefined, payload),
        events: [
          eventInput("tool.call", {
            ...base,
            source: "agent",
            data: { itemId: null, tool, kind: "approval", input: toolInput() },
          }),
        ],
        touches: [],
        reconcile: false,
      };

    case "PostToolUse":
    case "PostToolUseFailure": {
      const failedTool = payload.hook_event_name === "PostToolUseFailure";
      const durationMs = payload.duration_ms ?? null;
      const response = asRecord(payload.tool_response);
      const approval = ctx.approvals.resolve(ctx.sessionId, tool, payload.tool_input, atMs, durationMs);
      const status = failedTool ? (payload.is_interrupt ? "interrupted" : "failed") : "completed";
      const events: EventInput[] = [
        eventInput("tool.result", {
          ...base,
          source: "agent",
          data: {
            itemId,
            tool,
            status,
            durationMs,
            output:
              secretPath !== undefined && !failedTool
                ? SECRET_WITHHELD
                : boundedJson(failedTool ? (payload.error ?? null) : payload.tool_response),
            ...(approval === null ? {} : { approval }),
          },
        }),
      ];
      const touches: AgentFileTouch[] = [];

      if (EDIT_TOOLS.has(tool) && !failedTool) {
        const rawPath = asString(input.file_path) ?? asString(input.notebook_path) ?? asString(response.filePath);
        if (rawPath !== null) {
          const path = toWorkspacePath(ctx.workspaceRoot, rawPath) ?? rawPath.replaceAll("\\", "/");
          const edit = editDiff(tool, path, input, response);
          events.push(
            eventInput("file.edit", {
              ...base,
              source: "agent",
              data: {
                itemId,
                path,
                additions: edit.additions,
                deletions: edit.deletions,
                diff: isSecretPath(path) ? null : edit.diff,
                actor: "agent",
              },
            }),
          );
          if (toWorkspacePath(ctx.workspaceRoot, rawPath) !== null) {
            touches.push({ path, itemId, via: "edit", ...(edit.before === undefined ? {} : { before: edit.before }) });
          }
        }
      }

      if (SHELL_TOOLS.has(tool)) {
        const command = asString(input.command) ?? "";
        const background = input.run_in_background === true || typeof response.backgroundTaskId === "string";
        const fromError = failedTool ? parseShellError(payload.error ?? "") : null;
        const interrupted = response.interrupted === true || payload.is_interrupt === true;
        const exitCode = fromError !== null ? fromError.exitCode : background || interrupted ? null : 0;
        const output = fromError?.output ?? shellOutput(response);
        const commandFailed = failedTool || interrupted || (exitCode !== null && exitCode !== 0);
        events.push(
          eventInput("command.run", {
            ...base,
            source: "agent",
            data: { itemId, command, exitCode, failed: commandFailed, durationMs, output },
          }),
        );
        if (!background) {
          const testRun = detectTestRun(command, output);
          if (testRun !== null) {
            events.push(
              eventInput("test.run", {
                ...base,
                source: "agent",
                data: {
                  itemId,
                  command,
                  passed: testRun.passed,
                  failed: testRun.failed,
                  ok:
                    testRun.failed !== null
                      ? testRun.failed === 0 && !commandFailed
                      : exitCode !== null
                        ? exitCode === 0
                        : !commandFailed,
                  runner: testRun.runner,
                  origin: "agent",
                },
              }),
            );
          }
          const reported = asString(asRecord(asRecord(response.gitOperation).commit).sha);
          const detected = commandFailed ? null : detectGitCommit(command, output);
          const sha = reported ?? detected?.sha ?? null;
          if (sha !== null) {
            events.push(
              eventInput("git.commit", {
                ...base,
                source: "agent",
                data: {
                  sha,
                  message: detected?.message ?? "",
                  filesChanged: detected?.filesChanged ?? null,
                  origin: "agent",
                },
              }),
            );
          }
        }
        const changed = asRecord(response.bashEditDiff).changedFiles;
        if (Array.isArray(changed)) {
          for (const file of changed) {
            const path = typeof file === "string" ? toWorkspacePath(ctx.workspaceRoot, file) : null;
            if (path !== null) touches.push({ path, itemId, via: "bash" });
          }
        }
      }

      return { key: keyFor(ctx, "post", payload.tool_use_id, payload), events, touches, reconcile: false };
    }

    case "Stop": {
      const text = payload.last_assistant_message ?? "";
      return {
        key: keyFor(ctx, "stop", undefined, payload),
        events: [
          eventInput("agent.response", {
            ...base,
            source: "agent",
            data: { itemId: payload.prompt_id ?? null, text, chars: text.length, phase: "final" },
          }),
        ],
        touches: [],
        reconcile: true,
      };
    }

    default:
      return null;
  }
}
