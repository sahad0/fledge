import { timingSafeEqual } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { extname, join, normalize, relative } from "node:path";

import {
  API_VERSION,
  BUNDLE_MAX_BYTES,
  CreateNoteRequest,
  CreateSessionRequest,
  CreateTerminalRequest,
  DeleteAllRequest,
  InspectWorkspaceRequest,
  RoomConsentRequest,
  RoomJoinRequest,
  RoomReasonRequest,
  UpdateNoteRequest,
  WriteFileRequest,
  type ApiErrorBody,
  type ChainVerification,
  type DeleteAllResponse,
  type DeleteSessionResponse,
  type HealthResponse,
  type McpInfoResponse,
} from "@fledge/core";
import type { z } from "zod";

import type { ServerConfig } from "./config.ts";
import { ApiError } from "./errors.ts";
import { createPracticeWorkspace, listLibrary } from "./library.ts";
import { MCP_TOOL_NAMES } from "./mcp.ts";
import type { FledgeService } from "./service.ts";
import { detectTools } from "./tools.ts";

const API_BODY_LIMIT = 8 * 1024 * 1024;
const HOOK_BODY_LIMIT = 32 * 1024 * 1024;

export interface Secrets {
  readonly uiToken: string;
  readonly mcpToken: string;
}

export function tokensEqual(given: string, expected: string): boolean {
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function bearer(req: IncomingMessage): string | null {
  const header = req.headers.authorization;
  const match = header === undefined ? null : /^Bearer\s+(\S+)\s*$/i.exec(header);
  return match?.[1] ?? null;
}

/**
 * DNS-rebinding and cross-site protection: the Host must name this server on loopback, and a
 * browser Origin, when sent, must be the server itself or a configured UI origin.
 */
export function makeRequestGuard(config: ServerConfig, getPort: () => number) {
  return (req: IncomingMessage): ApiError | null => {
    const port = getPort();
    const allowedHosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`]);
    const host = req.headers.host?.toLowerCase();
    if (host === undefined || !allowedHosts.has(host)) {
      return new ApiError(403, "forbidden", "Host header not allowed.");
    }
    const origin = req.headers.origin;
    if (origin !== undefined) {
      const allowedOrigins = new Set([
        `http://127.0.0.1:${port}`,
        `http://localhost:${port}`,
        ...config.extraOrigins,
      ]);
      if (!allowedOrigins.has(origin)) return new ApiError(403, "forbidden", "Origin not allowed.");
    }
    return null;
  };
}

export function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(text),
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  });
  res.end(text);
}

export function sendError(res: ServerResponse, error: unknown): void {
  const apiError =
    error instanceof ApiError ? error : new ApiError(500, "internal", "Internal server error.");
  if (!(error instanceof ApiError)) console.error(error);
  const body: ApiErrorBody = {
    error: {
      code: apiError.code,
      message: apiError.message,
      ...(apiError.details === undefined ? {} : { details: apiError.details }),
    },
  };
  if (res.headersSent) {
    res.end();
    return;
  }
  sendJson(res, apiError.status, body);
}

export async function readBody(
  req: IncomingMessage,
  limit: number,
  errors: { tooLarge?: string; notJson?: ApiError } = {},
): Promise<unknown> {
  const declared = Number(req.headers["content-length"]);
  const tooLarge = () =>
    new ApiError(413, "payload_too_large", errors.tooLarge ?? `Request body over ${limit} bytes.`);
  if (Number.isFinite(declared) && declared > limit) throw tooLarge();
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > limit) throw tooLarge();
    chunks.push(chunk);
  }
  if (size === 0) return undefined;
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8").replace(/^\uFEFF/, ""));
  } catch {
    throw errors.notJson ?? new ApiError(400, "bad_request", "Request body is not valid JSON.");
  }
}

/** A file name for a downloaded bundle: letters, digits and dashes only. */
function bundleFileName(title: string, createdAt: string): string {
  const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "session";
  return `fledge-${slug}-${createdAt.slice(0, 10)}.fledge.json`;
}

function validate<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    throw new ApiError(400, "bad_request", "Request body is invalid.", parsed.error.issues);
  }
  return parsed.data;
}

function intParam(value: string | null, name: string): number | undefined {
  if (value === null || value === "") return undefined;
  const number = Number(value);
  if (!Number.isInteger(number)) throw new ApiError(400, "bad_request", `${name} must be an integer.`);
  return number;
}

interface Context {
  readonly req: IncomingMessage;
  readonly res: ServerResponse;
  readonly params: Record<string, string>;
  readonly query: URLSearchParams;
}

interface Route {
  readonly method: string;
  readonly pattern: RegExp;
  readonly keys: ReadonlyArray<string>;
  readonly handle: (context: Context) => Promise<void>;
}

function route(method: string, path: string, handle: Route["handle"]): Route {
  const keys: string[] = [];
  const source = path.replace(/:([a-zA-Z]+)/g, (_, key: string) => {
    keys.push(key);
    return "([^/]+)";
  });
  return { method, pattern: new RegExp(`^${source}$`), keys, handle };
}

const STATIC_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".json": "application/json",
  ".woff2": "font/woff2",
};

/** The built web UI, when `apps/web/dist` exists; a short notice otherwise. */
async function serveStatic(config: ServerConfig, pathname: string, res: ServerResponse): Promise<void> {
  const dist = config.webDist;
  if (dist === null || !existsSync(join(dist, "index.html"))) {
    res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
    res.end("Fledge server is running. The UI is not built: run `pnpm dev:web` and open the printed link.\n");
    return;
  }
  const requested = normalize(join(dist, decodeURIComponent(pathname)));
  const inside = !relative(dist, requested).startsWith("..");
  const file = inside && existsSync(requested) && extname(requested) !== "" ? requested : join(dist, "index.html");
  res.writeHead(200, {
    "content-type": STATIC_TYPES[extname(file)] ?? "application/octet-stream",
    "x-content-type-options": "nosniff",
  });
  res.end(await readFile(file));
}

/**
 * Answers a one-use launch link with a page that moves on to the UI link, so the token reaches the
 * browser in a response instead of on its command line.
 */
function sendLaunchPage(res: ServerResponse, target: string | null): void {
  const body =
    target === null
      ? "<!doctype html><meta charset=utf-8><title>Fledge</title><p>This link has already been used or has expired. Open the link Fledge printed in its terminal.</p>"
      : `<!doctype html><meta charset=utf-8><title>Fledge</title><script>location.replace(${JSON.stringify(target).replaceAll("<", "\\u003c")})</script>`;
  res.writeHead(target === null ? 404 : 200, {
    "content-type": "text/html; charset=utf-8",
    "cache-control": "no-store",
    "referrer-policy": "no-referrer",
    "x-content-type-options": "nosniff",
  });
  res.end(body);
}

export function createRequestHandler(options: {
  readonly config: ServerConfig;
  readonly service: FledgeService;
  readonly secrets: Secrets;
  readonly getPort: () => number;
  readonly handleMcp: (req: IncomingMessage, res: ServerResponse) => Promise<void>;
  /** The UI link for a one-use launch code; null when unknown, used or expired. */
  readonly consumeLaunchCode?: (code: string) => string | null;
}) {
  const { config, service, secrets } = options;
  const guard = makeRequestGuard(config, options.getPort);
  const { store, recorder, terminals } = service;

  const sessionRoutes: Route[] = [
    route("GET", "/api/tools", async ({ res, query }) => {
      const refresh = query.get("refresh");
      sendJson(res, 200, { tools: await detectTools(refresh === "1" || refresh === "true") });
    }),
    route("GET", "/api/mcp", async ({ res }) => {
      const body: McpInfoResponse = { url: `${service.origin}/mcp`, token: secrets.mcpToken, tools: MCP_TOOL_NAMES };
      sendJson(res, 200, body);
    }),
    route("POST", "/api/sessions", async ({ req, res }) => {
      const body = validate(CreateSessionRequest, await readBody(req, API_BODY_LIMIT));
      sendJson(res, 201, await service.createSession(body));
    }),
    route("GET", "/api/sessions", async ({ res, query }) => {
      sendJson(res, 200, { sessions: store.listSessions(intParam(query.get("limit"), "limit")) });
    }),
    route("GET", "/api/sessions/:id", async ({ res, params }) => {
      sendJson(res, 200, store.requireSession(params.id!));
    }),
    route("DELETE", "/api/sessions/:id", async ({ res, params }) => {
      await service.deleteSession(params.id!);
      const body: DeleteSessionResponse = { sessionId: params.id!, deleted: true };
      sendJson(res, 200, body);
    }),
    route("DELETE", "/api/sessions", async ({ req, res }) => {
      validate(DeleteAllRequest, await readBody(req, API_BODY_LIMIT));
      const body: DeleteAllResponse = { deletedSessions: await service.deleteAll() };
      sendJson(res, 200, body);
    }),
    route("POST", "/api/sessions/:id/end", async ({ res, params }) => {
      sendJson(res, 200, await service.endSession(params.id!));
    }),
    route("GET", "/api/sessions/:id/events", async ({ res, params, query }) => {
      sendJson(
        res,
        200,
        store.getEvents(params.id!, intParam(query.get("afterSeq"), "afterSeq"), intParam(query.get("limit"), "limit")),
      );
    }),
    route("GET", "/api/sessions/:id/verify", async ({ res, params }) => {
      const result = store.verifyChain(params.id!);
      const body: ChainVerification = { sessionId: params.id!, ...result, ok: result.firstBrokenSeq === null };
      sendJson(res, 200, body);
    }),
    route("GET", "/api/sessions/:id/report", async ({ res, params }) => {
      sendJson(res, 200, await service.report(params.id!));
    }),
    route("GET", "/api/room", async ({ res }) => {
      sendJson(res, 200, service.room.view());
    }),
    route("POST", "/api/room/join", async ({ req, res }) => {
      const body = validate(RoomJoinRequest, await readBody(req, API_BODY_LIMIT));
      sendJson(res, 200, await service.room.join(body));
    }),
    route("POST", "/api/room/consent", async ({ req, res }) => {
      const body = validate(RoomConsentRequest, await readBody(req, API_BODY_LIMIT));
      sendJson(res, 200, await service.room.consent(body.descriptorHash));
    }),
    route("POST", "/api/room/decline", async ({ req, res }) => {
      const body = validate(RoomReasonRequest, (await readBody(req, API_BODY_LIMIT)) ?? {});
      sendJson(res, 200, await service.room.decline(body.reason ?? null));
    }),
    route("POST", "/api/room/pause", async ({ res }) => {
      sendJson(res, 200, await service.room.pause());
    }),
    route("POST", "/api/room/resume", async ({ res }) => {
      sendJson(res, 200, await service.room.resume());
    }),
    route("POST", "/api/room/leave", async ({ req, res }) => {
      const body = validate(RoomReasonRequest, (await readBody(req, API_BODY_LIMIT)) ?? {});
      sendJson(res, 200, await service.room.leave(body.reason ?? null));
    }),
    route("POST", "/api/room/dismiss", async ({ res }) => {
      sendJson(res, 200, await service.room.dismiss());
    }),
    route("GET", "/api/sessions/:id/task", async ({ res, params }) => {
      sendJson(res, 200, { task: store.requireSession(params.id!).task });
    }),
    route("POST", "/api/workspaces/inspect", async ({ req, res }) => {
      const body = validate(InspectWorkspaceRequest, await readBody(req, API_BODY_LIMIT));
      sendJson(res, 200, await service.inspectWorkspace(body.path));
    }),
    route("GET", "/api/tasks/library", async ({ res }) => {
      sendJson(res, 200, await listLibrary(config.tasksDir));
    }),
    route("POST", "/api/tasks/library/:id/workspaces", async ({ res, params }) => {
      sendJson(res, 201, await createPracticeWorkspace(config.tasksDir, config.practiceDir, params.id!));
    }),
    route("GET", "/api/sessions/:id/notes", async ({ res, params }) => {
      sendJson(res, 200, { notes: service.listNotes(params.id!) });
    }),
    route("POST", "/api/sessions/:id/notes", async ({ req, res, params }) => {
      const body = validate(CreateNoteRequest, await readBody(req, API_BODY_LIMIT));
      sendJson(res, 201, service.addNote(params.id!, body));
    }),
    route("PATCH", "/api/sessions/:id/notes/:noteId", async ({ req, res, params }) => {
      const body = validate(UpdateNoteRequest, (await readBody(req, API_BODY_LIMIT)) ?? {});
      sendJson(res, 200, service.updateNote(params.id!, params.noteId!, body));
    }),
    route("DELETE", "/api/sessions/:id/notes/:noteId", async ({ res, params }) => {
      sendJson(res, 200, service.deleteNote(params.id!, params.noteId!));
    }),
    route("GET", "/api/sessions/:id/bundle", async ({ res, params }) => {
      const bundle = await service.bundle(params.id!);
      res.setHeader(
        "content-disposition",
        `attachment; filename="${bundleFileName(bundle.session.taskId ?? bundle.session.title, bundle.session.createdAt)}"`,
      );
      sendJson(res, 200, bundle);
    }),
    route("POST", "/api/bundles/inspect", async ({ req, res }) => {
      const body = await readBody(req, BUNDLE_MAX_BYTES, {
        tooLarge: "This bundle is larger than 20 MB, the most Fledge opens.",
        notJson: new ApiError(400, "invalid_bundle", "This file is not JSON, so it is not a Fledge report bundle."),
      });
      sendJson(res, 200, await service.inspectBundle(body));
    }),
    route("GET", "/api/sessions/:id/files/tree", async ({ res, params }) => {
      sendJson(res, 200, await service.fileTree(params.id!));
    }),
    route("GET", "/api/sessions/:id/files/content", async ({ res, params, query }) => {
      const path = query.get("path");
      if (path === null || path === "") throw new ApiError(400, "bad_request", "path is required.");
      sendJson(res, 200, await service.readFile(params.id!, path));
    }),
    route("PUT", "/api/sessions/:id/files/content", async ({ req, res, params }) => {
      const body = validate(WriteFileRequest, await readBody(req, API_BODY_LIMIT));
      sendJson(res, 200, await recorder.writeFile(params.id!, body.path, body.content));
    }),
    route("GET", "/api/sessions/:id/changes", async ({ res, params }) => {
      sendJson(res, 200, await recorder.changes(params.id!));
    }),
    route("POST", "/api/sessions/:id/tests", async ({ res, params }) => {
      sendJson(res, 200, await service.runTests(params.id!, "app"));
    }),
    route("POST", "/api/sessions/:id/terminals", async ({ req, res, params }) => {
      const body = validate(CreateTerminalRequest, (await readBody(req, API_BODY_LIMIT)) ?? {});
      sendJson(res, 201, await service.createTerminal(params.id!, body));
    }),
    route("GET", "/api/sessions/:id/terminals", async ({ res, params }) => {
      store.requireSession(params.id!);
      sendJson(res, 200, { terminals: terminals.list(params.id!) });
    }),
    route("DELETE", "/api/sessions/:id/terminals/:terminalId", async ({ res, params }) => {
      const info = terminals.get(params.terminalId!);
      if (info === null || info.sessionId !== params.id) {
        throw new ApiError(404, "terminal_not_found", `No terminal ${params.terminalId}.`);
      }
      sendJson(res, 200, terminals.kill(params.terminalId!));
    }),
  ];

  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    try {
      const rejected = guard(req);
      if (rejected !== null) throw rejected;
      const url = new URL(req.url ?? "/", "http://localhost");
      const { pathname } = url;
      const method = req.method ?? "GET";

      if (pathname === "/api/health") {
        const body: HealthResponse = { ok: true, name: "fledge", version: config.version, apiVersion: API_VERSION };
        sendJson(res, 200, body);
        return;
      }

      if (pathname === "/mcp") {
        const token = bearer(req);
        if (token === null || !tokensEqual(token, secrets.mcpToken)) {
          res.setHeader("www-authenticate", 'Bearer realm="fledge-mcp"');
          throw new ApiError(401, "unauthorized", "MCP requires the Fledge MCP token as a bearer token.");
        }
        await options.handleMcp(req, res);
        return;
      }

      const hook = /^\/hooks\/claude\/([^/]+)(?:\/([^/]+))?$/.exec(pathname);
      if (hook !== null) {
        if (method !== "POST") throw new ApiError(405, "method_not_allowed", "Hooks are POST only.");
        const sessionId = store.sessionIdForHookToken(decodeURIComponent(hook[1]!));
        if (sessionId === null) throw new ApiError(404, "not_found", "Unknown hook token.");
        // Only a terminal of this session counts; anything else records the hook unattributed.
        const named = hook[2] === undefined ? null : terminals.get(decodeURIComponent(hook[2]));
        const terminalId = named !== null && named.sessionId === sessionId ? named.id : null;
        const payload = await readBody(req, HOOK_BODY_LIMIT);
        await recorder.handleClaudeHook(sessionId, payload, terminalId);
        // An empty 2xx is "no decision": Claude Code carries on exactly as without the hook.
        res.writeHead(204);
        res.end();
        return;
      }

      const launch = /^\/launch\/([^/]+)$/.exec(pathname);
      if (launch !== null && method === "GET") {
        const target = options.consumeLaunchCode?.(decodeURIComponent(launch[1]!)) ?? null;
        sendLaunchPage(res, target);
        return;
      }

      if (pathname.startsWith("/api/")) {
        const token = bearer(req);
        if (token === null || !tokensEqual(token, secrets.uiToken)) {
          throw new ApiError(401, "unauthorized", "Missing or wrong bearer token.");
        }
        let methodMismatch = false;
        for (const candidate of sessionRoutes) {
          const match = candidate.pattern.exec(pathname);
          if (match === null) continue;
          if (candidate.method !== method) {
            methodMismatch = true;
            continue;
          }
          const params = Object.fromEntries(
            candidate.keys.map((key, index) => [key, decodeURIComponent(match[index + 1]!)]),
          );
          await candidate.handle({ req, res, params, query: url.searchParams });
          return;
        }
        if (methodMismatch) throw new ApiError(405, "method_not_allowed", `${method} is not allowed here.`);
        throw new ApiError(404, "not_found", `No route ${method} ${pathname}.`);
      }

      if (method === "GET") {
        await serveStatic(config, pathname, res);
        return;
      }
      throw new ApiError(404, "not_found", `No route ${method} ${pathname}.`);
    } catch (error) {
      sendError(res, error);
    }
  };
}
