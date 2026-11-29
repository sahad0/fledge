import type {
  CandidateNote,
  ChainVerification,
  ChangesResponse,
  CreateNoteRequest,
  CreateSessionRequest,
  CreateTerminalRequest,
  DeleteAllResponse,
  DeleteSessionResponse,
  EventPage,
  FileContentResponse,
  FileTreeResponse,
  InspectBundleResponse,
  InspectWorkspaceResponse,
  ListNotesResponse,
  ListSessionsResponse,
  ListTerminalsResponse,
  PracticeWorkspaceResponse,
  Report,
  ReportBundle,
  RoomJoinRequest,
  RoomView,
  SessionDetail,
  TaskLibraryResponse,
  TerminalInfo,
  TestRunResponse,
  ToolsResponse,
  UpdateNoteRequest,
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

  inspectWorkspace(path: string): Promise<InspectWorkspaceResponse>;
  listLibraryTasks(): Promise<TaskLibraryResponse>;
  createPracticeWorkspace(taskId: string): Promise<PracticeWorkspaceResponse>;

  listNotes(id: string): Promise<ListNotesResponse>;
  addNote(id: string, request: CreateNoteRequest): Promise<CandidateNote>;
  updateNote(id: string, noteId: string, request: UpdateNoteRequest): Promise<CandidateNote>;
  deleteNote(id: string, noteId: string): Promise<CandidateNote>;

  getBundle(id: string): Promise<ReportBundle>;
  /** Sends a bundle file's parsed JSON for the server to re-verify and re-score. Stores nothing. */
  inspectBundle(bundle: unknown): Promise<InspectBundleResponse>;

  /** DELETE /api/sessions/:id; ended sessions only (409 `session_recording` otherwise). */
  deleteSession(id: string): Promise<DeleteSessionResponse>;
  /** DELETE /api/sessions with the contract's confirmation text; removes every session. */
  deleteAllSessions(): Promise<DeleteAllResponse>;

  /** With `refresh`, the server looks for the tools again instead of answering from its cache. */
  getTools(options?: { refresh?: boolean }): Promise<ToolsResponse>;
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

  // Live interview rooms (docs/api.md, "Live interview rooms"). Every call answers the whole room.
  getRoom(): Promise<RoomView>;
  /** Contacts the service named here (or the server's default) and nothing else. */
  joinRoom(request: RoomJoinRequest): Promise<RoomView>;
  /** The hash of the descriptor the screen showed. */
  consentRoom(descriptorHash: string): Promise<RoomView>;
  declineRoom(reason?: string | null): Promise<RoomView>;
  pauseRoom(): Promise<RoomView>;
  resumeRoom(): Promise<RoomView>;
  /** Leaves the waiting room, or ends the interview for everyone once admitted. */
  leaveRoom(reason?: string | null): Promise<RoomView>;
  /** Clears an ended room, or stops waiting for a certificate. */
  dismissRoom(): Promise<RoomView>;
  /** /ws/room; messages are RoomStreamMessage JSON, the whole view each time. */
  roomSocket(): SocketOpener;
}
