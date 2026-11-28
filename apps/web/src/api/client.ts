import type {
  ChainVerification,
  ChangesResponse,
  CreateSessionRequest,
  CreateTerminalRequest,
  EventPage,
  FileContentResponse,
  FileTreeResponse,
  ListSessionsResponse,
  ListTerminalsResponse,
  Report,
  SessionDetail,
  TerminalInfo,
  TestRunResponse,
  ToolsResponse,
  WriteFileRequest,
  WriteFileResponse,
} from "@fledge/core";

import type { SocketOpener } from "./socket.ts";

/**
 * What the screens need from the backend. The HTTP client implements it against the server; the
 * mock client (dev only) implements it with in-memory sample data.
 */
export interface FledgeClient {
  readonly mode: "server" | "mock";

  listSessions(limit?: number): Promise<ListSessionsResponse>;
  createSession(request: CreateSessionRequest): Promise<SessionDetail>;
  getSession(id: string): Promise<SessionDetail>;
  endSession(id: string): Promise<SessionDetail>;
  getEvents(id: string, afterSeq: number, limit: number): Promise<EventPage>;
  verify(id: string): Promise<ChainVerification>;
  getReport(id: string): Promise<Report>;

  getTools(): Promise<ToolsResponse>;
  getFileTree(id: string): Promise<FileTreeResponse>;
  readFile(id: string, path: string): Promise<FileContentResponse>;
  writeFile(id: string, request: WriteFileRequest): Promise<WriteFileResponse>;
  getChanges(id: string): Promise<ChangesResponse>;
  runTests(id: string): Promise<TestRunResponse>;

  listTerminals(id: string): Promise<ListTerminalsResponse>;
  createTerminal(id: string, request: CreateTerminalRequest): Promise<TerminalInfo>;
  killTerminal(id: string, terminalId: string): Promise<TerminalInfo>;

  /** /ws/sessions/:id/events?afterSeq=N; messages are EventStreamMessage JSON. */
  eventSocket(id: string, afterSeq: number): SocketOpener;
  /** /ws/terminals/:terminalId; messages are TerminalServerMessage JSON. */
  terminalSocket(terminalId: string): SocketOpener;
}
