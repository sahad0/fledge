import type { ApiErrorBody, ApiErrorCode } from "@fledge/core";

import type { FledgeClient } from "./client.ts";
import { wsProtocols } from "./contract.ts";
import { ApiError } from "./errors.ts";
import { browserSocket } from "./socket.ts";

const enc = encodeURIComponent;

function isErrorBody(value: unknown): value is ApiErrorBody {
  if (value === null || typeof value !== "object" || !("error" in value)) return false;
  const error = (value as { error: unknown }).error;
  return error !== null && typeof error === "object" && "code" in error && "message" in error;
}

// The server only sends codes from API_ERROR_CODES; an unknown one falls back to its message.
const knownCode = (code: unknown): ApiErrorCode => (typeof code === "string" ? (code as ApiErrorCode) : "internal");

/** The real client: bearer token on HTTP, token subprotocol on WebSockets (see api.ts). */
export function createHttpClient(token: string, onUnauthorized: () => void): FledgeClient {
  async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
    let response: Response;
    try {
      response = await fetch(path, {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch {
      throw new ApiError("network", "Network request failed.", 0);
    }
    const text = await response.text();
    let json: unknown = null;
    try {
      json = text === "" ? null : JSON.parse(text);
    } catch {
      json = null;
    }
    if (!response.ok) {
      if (response.status === 401) onUnauthorized();
      if (isErrorBody(json)) throw new ApiError(knownCode(json.error.code), json.error.message, response.status);
      throw new ApiError(response.status === 401 ? "unauthorized" : "internal", `Request failed (${response.status}).`, response.status);
    }
    return json as T;
  }

  const session = (id: string) => `/api/sessions/${enc(id)}`;
  const protocols = wsProtocols(token);

  return {
    mode: "server",
    // The contract has no route to read a folder's task before a session starts.
    canInspectWorkspace: false,
    listSessions: (limit = 50) => request("GET", `/api/sessions?limit=${limit}`),
    inspectWorkspace: () => Promise.reject(new ApiError("not_found", "Folder preview is not available.", 404)),
    createSession: (body) => request("POST", "/api/sessions", body),
    getSession: (id) => request("GET", session(id)),
    endSession: (id) => request("POST", `${session(id)}/end`),
    getEvents: (id, afterSeq, limit) => request("GET", `${session(id)}/events?afterSeq=${afterSeq}&limit=${limit}`),
    verify: (id) => request("GET", `${session(id)}/verify`),
    getReport: (id) => request("GET", `${session(id)}/report`),
    getTools: () => request("GET", "/api/tools"),
    getFileTree: (id) => request("GET", `${session(id)}/files/tree`),
    readFile: (id, path) => request("GET", `${session(id)}/files/content?path=${enc(path)}`),
    writeFile: (id, body) => request("PUT", `${session(id)}/files/content`, body),
    getChanges: (id) => request("GET", `${session(id)}/changes`),
    runTests: (id) => request("POST", `${session(id)}/tests`),
    listTerminals: (id) => request("GET", `${session(id)}/terminals`),
    createTerminal: (id, body) => request("POST", `${session(id)}/terminals`, body),
    killTerminal: (id, terminalId) => request("DELETE", `${session(id)}/terminals/${enc(terminalId)}`),
    eventSocket: (id, afterSeq) => browserSocket(`/ws/sessions/${enc(id)}/events?afterSeq=${afterSeq}`, protocols),
    terminalSocket: (terminalId) => browserSocket(`/ws/terminals/${enc(terminalId)}`, protocols),
  };
}
