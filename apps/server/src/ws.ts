import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";

import {
  TerminalClientMessage,
  WS_CLOSE,
  WS_PROTOCOL,
  WS_TOKEN_PROTOCOL_PREFIX,
  type EventStreamMessage,
  type FledgeEvent,
  type RoomStreamMessage,
  type RoomView,
} from "@fledge/core";
import { WebSocketServer, type WebSocket } from "ws";

import type { ApiError } from "./errors.ts";
import { bearer, tokensEqual } from "./http.ts";
import type { FledgeService } from "./service.ts";

function rejectUpgrade(socket: Duplex, status: number, message: string): void {
  socket.end(`HTTP/1.1 ${status} ${message}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}

/** The UI token from `Authorization: Bearer` or, for browsers, the `fledge.token.<token>` subprotocol. */
function socketToken(req: IncomingMessage): string | null {
  const fromHeader = bearer(req);
  if (fromHeader !== null) return fromHeader;
  const offered = (req.headers["sec-websocket-protocol"] ?? "").split(",").map((value) => value.trim());
  const entry = offered.find((value) => value.startsWith(WS_TOKEN_PROTOCOL_PREFIX));
  return entry === undefined ? null : entry.slice(WS_TOKEN_PROTOCOL_PREFIX.length);
}

const send = (socket: WebSocket, message: unknown) => {
  if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(message));
};

export function createUpgradeHandler(options: {
  readonly service: FledgeService;
  readonly uiToken: string;
  readonly guard: (req: IncomingMessage) => ApiError | null;
}) {
  const { service, uiToken, guard } = options;
  // Only ever select the plain protocol; the token protocol is never echoed back.
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: 2 * 1024 * 1024,
    handleProtocols: (protocols) => (protocols.has(WS_PROTOCOL) ? WS_PROTOCOL : false),
  });

  function streamEvents(socket: WebSocket, sessionId: string, afterSeq: number): void {
    const { store } = service;
    let lastSent = afterSeq;
    const onEvent = (event: FledgeEvent) => {
      if (event.session !== sessionId || event.seq <= lastSent) return;
      lastSent = event.seq;
      send(socket, { type: "event", event } satisfies EventStreamMessage);
    };
    // Reads are synchronous, so no event can be appended between the backlog and subscribing.
    let cursor: number | null = afterSeq;
    while (cursor !== null) {
      const page = store.getEvents(sessionId, cursor, 2000);
      for (const event of page.events) onEvent(event);
      cursor = page.nextAfterSeq;
    }
    store.on("event", onEvent);
    send(socket, { type: "ready", lastSeq: lastSent < 0 ? null : lastSent } satisfies EventStreamMessage);
    socket.on("close", () => store.off("event", onEvent));
  }

  /** The room view now, then again after every change. The client sends nothing. */
  function streamRoom(socket: WebSocket): void {
    const onChange = (room: RoomView) => send(socket, { type: "room", room } satisfies RoomStreamMessage);
    service.room.on("change", onChange);
    send(socket, { type: "room", room: service.room.view() } satisfies RoomStreamMessage);
    socket.on("close", () => service.room.off("change", onChange));
  }

  function attachTerminal(socket: WebSocket, terminalId: string): void {
    const detach = service.terminals.attach(terminalId, (message) => send(socket, message));
    if (detach === null) {
      socket.close(WS_CLOSE.notFound, "terminal not found");
      return;
    }
    socket.on("message", (raw) => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(String(raw));
      } catch {
        socket.close(WS_CLOSE.badMessage, "invalid JSON");
        return;
      }
      const message = TerminalClientMessage.safeParse(parsed);
      if (!message.success) {
        socket.close(WS_CLOSE.badMessage, "invalid message");
        return;
      }
      if (message.data.type === "input") service.terminals.write(terminalId, message.data.data);
      else service.terminals.resize(terminalId, message.data.cols, message.data.rows);
    });
    socket.on("close", detach);
  }

  const handleUpgrade = (req: IncomingMessage, socket: Duplex, head: Buffer): void => {
    const rejected = guard(req);
    if (rejected !== null) return rejectUpgrade(socket, 403, "Forbidden");
    const token = socketToken(req);
    if (token === null || !tokensEqual(token, uiToken)) return rejectUpgrade(socket, 401, "Unauthorized");
    const url = new URL(req.url ?? "/", "http://localhost");

    if (url.pathname === "/ws/room") {
      wss.handleUpgrade(req, socket, head, (ws) => streamRoom(ws));
      return;
    }
    const events = /^\/ws\/sessions\/([^/]+)\/events$/.exec(url.pathname);
    const terminal = /^\/ws\/terminals\/([^/]+)$/.exec(url.pathname);
    if (events !== null) {
      const sessionId = decodeURIComponent(events[1]!);
      if (service.store.getSession(sessionId) === null) return rejectUpgrade(socket, 404, "Not Found");
      const afterSeq = Number(url.searchParams.get("afterSeq") ?? -1);
      if (!Number.isInteger(afterSeq)) return rejectUpgrade(socket, 400, "Bad Request");
      wss.handleUpgrade(req, socket, head, (ws) => streamEvents(ws, sessionId, afterSeq));
      return;
    }
    if (terminal !== null) {
      const terminalId = decodeURIComponent(terminal[1]!);
      if (service.terminals.get(terminalId) === null) return rejectUpgrade(socket, 404, "Not Found");
      wss.handleUpgrade(req, socket, head, (ws) => attachTerminal(ws, terminalId));
      return;
    }
    rejectUpgrade(socket, 404, "Not Found");
  };

  return {
    handleUpgrade,
    /** Drops every open socket; upgraded sockets would otherwise keep the HTTP server open. */
    close(): void {
      for (const client of wss.clients) client.terminate();
      wss.close();
    },
  };
}
