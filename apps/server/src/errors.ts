import type { ApiErrorCode } from "@fledge/core";

/** An error with a stable code; the HTTP layer and MCP tools turn it into their error formats. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: ApiErrorCode;
  readonly details: unknown;

  constructor(status: number, code: ApiErrorCode, message: string, details?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export const sessionNotFound = (id: string) =>
  new ApiError(404, "session_not_found", `No session ${id}.`);

export const sessionEnded = (id: string) =>
  new ApiError(409, "session_ended", `Session ${id} has ended; its log is closed.`);
