import type { ApiErrorCode } from "@fledge/core";

export class ApiError extends Error {
  readonly code: ApiErrorCode | "network";
  readonly status: number;
  /** The error body's `details`, such as `retryAfterMs` on `room_rate_limited`. */
  readonly details: unknown;

  constructor(code: ApiErrorCode | "network", message: string, status: number, details?: unknown) {
    super(message);
    this.details = details;
    this.name = "ApiError";
    this.code = code;
    this.status = status;
  }
}

const FRIENDLY: Partial<Record<ApiErrorCode | "network", string>> = {
  network: "Could not reach the Fledge server. Check that the app is still running.",
  unauthorized: "This window is no longer signed in. Open Fledge from the app again.",
  session_not_found: "This session does not exist. It may have been deleted.",
  session_ended: "This session has ended, so it can no longer be changed.",
  workspace_not_found: "That folder was not found. Check the path and try again.",
  not_a_git_repo: "That folder is not inside a git repository. Fledge reads changes from git, so run \"git init\" there first.",
  no_task: "This workspace had no task file when the session started, so there are no tests to run.",
  no_test_command: "The task does not define a test command.",
  file_not_found: "That file no longer exists in the workspace.",
  file_too_large: "That file is too large to open in the editor.",
  binary_file: "That file is binary and cannot be edited here.",
  tool_not_installed: "That tool is not installed on this computer.",
  terminal_not_found: "That terminal has already closed.",
  session_recording: "This session is still recording. Finish it before deleting it.",
  task_not_found: "That practice task is no longer in the library.",
  note_not_found: "That note was already deleted.",
  invalid_bundle: "That file is not a Fledge report file, or it is damaged.",
  payload_too_large: "That file is too large to open.",
  internal: "Something went wrong in the Fledge server.",
};

/** A sentence to show the user. Validation and task errors keep the server's own detail. */
export function errorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === "invalid_task" || error.code === "bad_request") return error.message;
    return FRIENDLY[error.code] ?? error.message;
  }
  if (error instanceof Error) return error.message;
  return "Something went wrong.";
}

