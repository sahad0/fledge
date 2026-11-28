// MCP over Streamable HTTP at /mcp, for reviewers' agents outside the session. The bearer MCP
// token is checked before a request reaches here; the assessed agent's terminal never has it.
import type { IncomingMessage, ServerResponse } from "node:http";

import { toNodeHandler } from "@modelcontextprotocol/node";
import { createMcpHandler, McpServer, type CallToolResult } from "@modelcontextprotocol/server";
import { z } from "zod";

import { ApiError } from "./errors.ts";
import type { FledgeService } from "./service.ts";

export const MCP_TOOL_NAMES = [
  "fledge_list_sessions",
  "fledge_get_session_events",
  "fledge_get_report",
  "fledge_get_task",
  "fledge_run_tests",
];

const MAX_SESSIONS = 100;
const DEFAULT_EVENTS = 50;
const MAX_EVENTS = 200;

const SessionId = z.string().min(1).describe("The session's `id` from fledge_list_sessions.");

async function answer(work: () => unknown): Promise<CallToolResult> {
  try {
    const result = (await work()) as Record<string, unknown>;
    return { content: [{ type: "text", text: JSON.stringify(result) }], structuredContent: result };
  } catch (error) {
    const message = error instanceof ApiError ? `${error.code}: ${error.message}` : "Internal error.";
    if (!(error instanceof ApiError)) console.error(error);
    return { isError: true, content: [{ type: "text", text: message }] };
  }
}

function buildServer(service: FledgeService, version: string): McpServer {
  const server = new McpServer({ name: "fledge", version });
  const readOnly = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };

  server.registerTool(
    "fledge_list_sessions",
    {
      description:
        "List recorded Fledge assessment sessions, newest first. Pass a session's `id` as `sessionId` to the other fledge_ tools.",
      inputSchema: z.object({
        limit: z.number().int().positive().max(MAX_SESSIONS).optional().describe("At most this many sessions (default 50, max 100)."),
      }),
      annotations: readOnly,
    },
    ({ limit }) => answer(() => ({ sessions: service.store.listSessions(Math.min(limit ?? 50, MAX_SESSIONS)) })),
  );

  server.registerTool(
    "fledge_get_session_events",
    {
      description:
        "Read a session's hash-chained event log in order. Long text fields arrive truncated at 16 KB. Pass the returned `nextAfterSeq` as `afterSeq` for the next page; null means the end.",
      inputSchema: z.object({
        sessionId: SessionId,
        afterSeq: z.number().int().min(-1).optional().describe("Return events after this seq. Omit to start at the first event."),
        limit: z.number().int().positive().max(MAX_EVENTS).optional().describe("Events per page (default 50, max 200)."),
      }),
      annotations: readOnly,
    },
    ({ sessionId, afterSeq, limit }) =>
      answer(() => service.store.getEvents(sessionId, afterSeq, Math.min(limit ?? DEFAULT_EVENTS, MAX_EVENTS))),
  );

  server.registerTool(
    "fledge_get_report",
    {
      description:
        "Read a session's scored report: overall score and band, skill scores with evidence, metrics, key moments, and whether the hash chain verifies. A null score means the log gave nothing to measure it by, or that the log failed verification: then every score is null and chain.reason names the first altered event.",
      inputSchema: z.object({ sessionId: SessionId }),
      annotations: readOnly,
    },
    ({ sessionId }) => answer(() => service.report(sessionId)),
  );

  server.registerTool(
    "fledge_get_task",
    {
      description:
        "Read the task a session was started with (title, instructions, checklist, testCommand, time limit), as snapshotted at session start. `task` is null when the workspace had no fledge.task.json.",
      inputSchema: z.object({ sessionId: SessionId }),
      annotations: readOnly,
    },
    ({ sessionId }) =>
      answer(() => {
        const session = service.store.requireSession(sessionId);
        return { sessionId, workspaceRoot: session.workspaceRoot, task: session.task };
      }),
  );

  server.registerTool(
    "fledge_run_tests",
    {
      description:
        "Run the session task's snapshotted testCommand in the session's workspace as it is now, for up to 5 minutes. While the session is recording the result is logged as a `test.run` event (origin mcp); after it ended the result is returned but not logged (seq null). `output` is the last 16 KB of stdout and stderr.",
      inputSchema: z.object({ sessionId: SessionId }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    ({ sessionId }) => answer(() => service.runTests(sessionId, "mcp")),
  );

  return server;
}

export function createMcpEndpoint(service: FledgeService, version: string) {
  const handler = createMcpHandler(() => buildServer(service, version), {
    onerror: (error) => console.error("MCP:", error.message),
  });
  const node = toNodeHandler(handler, { onerror: (error) => console.error("MCP:", error.message) });
  return {
    handle: (req: IncomingMessage, res: ServerResponse) => node(req, res),
    close: () => handler.close(),
  };
}
