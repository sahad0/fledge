// Claude Code hook payloads built from the fields the hooks reference documents
// (https://code.claude.com/docs/en/hooks) and the Agent SDK tool output types. They are not
// captured from a live run: Claude Code is not signed in on the machine these were written on.
import { structuredPatch } from "diff";

const common = (event: string, cwd: string) => ({
  session_id: "cc-session-1",
  transcript_path: "C:\\Users\\someone\\.claude\\projects\\x\\cc-session-1.jsonl",
  cwd,
  permission_mode: "default",
  hook_event_name: event,
});

export function userPromptSubmit(cwd: string, prompt: string, promptId = "prompt-1") {
  return { ...common("UserPromptSubmit", cwd), prompt_id: promptId, prompt };
}

export function preToolUse(cwd: string, toolName: string, toolInput: unknown, toolUseId: string) {
  return {
    ...common("PreToolUse", cwd),
    prompt_id: "prompt-1",
    tool_name: toolName,
    tool_input: toolInput,
    tool_use_id: toolUseId,
  };
}

export function permissionRequest(cwd: string, toolName: string, toolInput: unknown) {
  return { ...common("PermissionRequest", cwd), tool_name: toolName, tool_input: toolInput, permission_suggestions: [] };
}

/** PostToolUse for Edit: the FileEditOutput shape, with jsdiff hunks as `structuredPatch`. */
export function postEdit(
  cwd: string,
  filePath: string,
  before: string,
  after: string,
  oldString: string,
  newString: string,
  toolUseId: string,
) {
  const patch = structuredPatch(filePath, filePath, before, after, undefined, undefined, { context: 3 });
  return {
    ...common("PostToolUse", cwd),
    prompt_id: "prompt-1",
    tool_name: "Edit",
    tool_input: { file_path: filePath, old_string: oldString, new_string: newString, replace_all: false },
    tool_response: {
      filePath,
      oldString,
      newString,
      originalFile: before,
      structuredPatch: patch.hunks,
      userModified: false,
      replaceAll: false,
    },
    tool_use_id: toolUseId,
    duration_ms: 12,
  };
}

/** PostToolUse for a successful Bash call: the BashOutput shape. */
export function postBash(cwd: string, command: string, stdout: string, toolUseId: string) {
  return {
    ...common("PostToolUse", cwd),
    prompt_id: "prompt-1",
    tool_name: "Bash",
    tool_input: { command, description: "Run the tests", timeout: 120000, run_in_background: false },
    tool_response: { stdout, stderr: "", interrupted: false, isImage: false },
    tool_use_id: toolUseId,
    duration_ms: 840,
  };
}

/** PostToolUseFailure for a shell command that exited non-zero. */
export function postShellFailure(cwd: string, toolName: "Bash" | "PowerShell", command: string, exitCode: number, output: string, toolUseId: string) {
  return {
    ...common("PostToolUseFailure", cwd),
    prompt_id: "prompt-1",
    tool_name: toolName,
    tool_input: { command, description: "Run the tests" },
    tool_use_id: toolUseId,
    error: `Exit code ${exitCode}\n${output}`,
    is_interrupt: false,
    duration_ms: 910,
  };
}

export function stop(cwd: string, lastAssistantMessage: string) {
  return {
    ...common("Stop", cwd),
    prompt_id: "prompt-1",
    stop_hook_active: false,
    last_assistant_message: lastAssistantMessage,
    background_tasks: [],
    session_crons: [],
  };
}

export const NODE_TEST_PASS = [
  "✔ subtotal adds price times quantity (0.5ms)",
  "✔ SAVE10 takes 10% off before tax (0.2ms)",
  "ℹ tests 6",
  "ℹ suites 0",
  "ℹ pass 6",
  "ℹ fail 0",
  "ℹ cancelled 0",
  "",
].join("\n");

export const NODE_TEST_FAIL = ["✖ SAVE10 takes 10% off before tax", "ℹ tests 6", "ℹ pass 2", "ℹ fail 4", ""].join("\n");
