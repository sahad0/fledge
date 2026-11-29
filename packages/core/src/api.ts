// The HTTP and WebSocket contract between the Fledge server and its clients. docs/api.md describes
// the same routes in prose; keep the two in step. Request bodies are zod schemas because the server
// validates them; responses are plain types.
import { z } from "zod";

import { FledgeEvent as FledgeEventSchema, type FledgeEvent } from "./events.ts";
import { NOTE_MAX_CHARS, type CandidateNote } from "./notes.ts";
import type { Report } from "./report.ts";
import { ConsentDescriptor, DisplayName, type Participant } from "./room/consent.ts";
import type { RosterEntry, RoomState } from "./room/messages.ts";
import { Hex64, type BundleWitness, type EndReason } from "./room/witness.ts";
import type { SessionDetail, SessionSummary } from "./session.ts";
import type { Task } from "./task.ts";

export const API_VERSION = 1;
export const DEFAULT_PORT = 4317;

// ---------------------------------------------------------------------------------------------
// Auth

/** WebSocket subprotocol every Fledge socket negotiates. */
export const WS_PROTOCOL = "fledge.v1";
/** Browsers cannot set headers on a WebSocket, so the UI token rides in a second subprotocol. */
export const WS_TOKEN_PROTOCOL_PREFIX = "fledge.token.";

/** `new WebSocket(url, wsProtocols(token))` in a browser. */
export const wsProtocols = (token: string): string[] => [
  WS_PROTOCOL,
  `${WS_TOKEN_PROTOCOL_PREFIX}${token}`,
];

// ---------------------------------------------------------------------------------------------
// Errors

export const API_ERROR_CODES = [
  "bad_request",
  "unauthorized",
  "forbidden",
  "not_found",
  "method_not_allowed",
  "payload_too_large",
  "session_not_found",
  "session_ended",
  "session_recording",
  "workspace_not_found",
  "not_a_git_repo",
  "invalid_task",
  "no_task",
  "no_test_command",
  "path_outside_workspace",
  "file_not_found",
  "file_too_large",
  "binary_file",
  "terminal_not_found",
  "tool_not_installed",
  "task_not_found",
  "note_not_found",
  "invalid_bundle",
  "room_service_missing",
  "room_service_invalid",
  "room_service_error",
  "room_code_malformed",
  "room_code_invalid",
  "room_rate_limited",
  "room_busy",
  "room_wrong_phase",
  "room_consent_mismatch",
  "room_consent_refused",
  "internal",
] as const;
export type ApiErrorCode = (typeof API_ERROR_CODES)[number];

/** Every non-2xx response body. `details` carries validation issues for `bad_request`. */
export interface ApiErrorBody {
  readonly error: {
    readonly code: ApiErrorCode;
    readonly message: string;
    readonly details?: unknown;
  };
}

// ---------------------------------------------------------------------------------------------
// Health, tools, MCP

/** GET /api/health (no token needed). */
export interface HealthResponse {
  readonly ok: true;
  readonly name: "fledge";
  readonly version: string;
  readonly apiVersion: typeof API_VERSION;
}

export const TERMINAL_KINDS = ["claude", "codex", "gemini", "shell"] as const;
export const TerminalKind = z.enum(TERMINAL_KINDS);
export type TerminalKind = z.infer<typeof TerminalKind>;

export interface ToolInfo {
  readonly kind: TerminalKind;
  readonly label: string;
  readonly installed: boolean;
  /** First line of `<tool> --version`; null when not installed or unknown. */
  readonly version: string | null;
  /** Whether Fledge records this tool's actions (prompts, edits, commands), not only its terminal. */
  readonly recorded: boolean;
  /** The official install command, shown as text (Fledge never runs it); null when installed. */
  readonly installCommand: string | null;
  /** The tool's official install page; null when installed. */
  readonly installUrl: string | null;
}

/** GET /api/tools (cached one minute; `?refresh=1` checks again) */
export interface ToolsResponse {
  readonly tools: ReadonlyArray<ToolInfo>;
}

/** GET /api/mcp: what an outside MCP client needs. Shown in the UI so the user can copy it. */
export interface McpInfoResponse {
  readonly url: string;
  readonly token: string;
  readonly tools: ReadonlyArray<string>;
}

// ---------------------------------------------------------------------------------------------
// Sessions

/** POST /api/sessions -> 201 SessionDetail */
export const CreateSessionRequest = z.object({
  /** Absolute path to a folder inside a git work tree. */
  workspaceRoot: z.string().min(1),
  /** Defaults to the task title, else the folder name. */
  title: z.string().min(1).max(200).optional(),
  provider: z.string().min(1).max(50).nullable().optional(),
  model: z.string().min(1).max(100).nullable().optional(),
});
export type CreateSessionRequest = z.infer<typeof CreateSessionRequest>;

/** GET /api/sessions?limit=50 (newest first, limit 1..500) */
export interface ListSessionsResponse {
  readonly sessions: ReadonlyArray<SessionSummary>;
}

/** GET /api/sessions/:id, POST /api/sessions/:id/end */
export type SessionResponse = SessionDetail;

/** DELETE /api/sessions/:id: ended sessions only (409 `session_recording` while recording). */
export interface DeleteSessionResponse {
  readonly sessionId: string;
  readonly deleted: true;
}

/** The exact text `DELETE /api/sessions` needs in `confirm`, so nothing erases everything by accident. */
export const DELETE_ALL_CONFIRMATION = "delete all my Fledge data";

/** DELETE /api/sessions: every session, recording or not, and its files. Practice folders stay. */
export const DeleteAllRequest = z.object({ confirm: z.literal(DELETE_ALL_CONFIRMATION) });
export type DeleteAllRequest = z.infer<typeof DeleteAllRequest>;

export interface DeleteAllResponse {
  readonly deletedSessions: number;
}

/** GET /api/sessions/:id/events?afterSeq=-1&limit=500 (limit 1..2000) */
export interface EventPage {
  readonly events: ReadonlyArray<FledgeEvent>;
  /** Pass as `afterSeq` for the next page; null when this page reached the end. */
  readonly nextAfterSeq: number | null;
}

/** GET /api/sessions/:id/verify */
export interface ChainVerification {
  readonly sessionId: string;
  readonly checked: number;
  /** The first event whose seq, `prev` or `hash` does not match; null when the chain holds. */
  readonly firstBrokenSeq: number | null;
  readonly ok: boolean;
}

/** GET /api/sessions/:id/report */
export type ReportResponse = Report;

/** GET /api/sessions/:id/task: the snapshotted task, or null when the workspace had none. */
export interface TaskResponse {
  readonly task: Task | null;
}

// ---------------------------------------------------------------------------------------------
// Workspaces and the practice task library

/** POST /api/workspaces/inspect: a preview of what `POST /api/sessions` would do with a folder. */
export const InspectWorkspaceRequest = z.object({
  /** Absolute path, as `workspaceRoot` for session creation. */
  path: z.string().min(1),
});
export type InspectWorkspaceRequest = z.infer<typeof InspectWorkspaceRequest>;

/** Why session creation would refuse this folder, with the code it would answer. */
export interface WorkspaceProblem {
  readonly code: Extract<ApiErrorCode, "workspace_not_found" | "not_a_git_repo" | "invalid_task">;
  readonly message: string;
  /** zod issues for `invalid_task`. */
  readonly details?: unknown;
}

export interface InspectWorkspaceResponse {
  /** The path as resolved by the server. */
  readonly path: string;
  readonly exists: boolean;
  readonly isGitRepo: boolean;
  /** Current branch; null when not a repo or on a detached HEAD. */
  readonly branch: string | null;
  /** The parsed `fledge.task.json`; null when absent or invalid. */
  readonly task: Task | null;
  /** Null when a session can start here. */
  readonly problem: WorkspaceProblem | null;
}

export interface LibraryTask {
  /** The task's `id`; use it in the workspaces route. */
  readonly id: string;
  /** Folder name under `examples/tasks`. */
  readonly folder: string;
  readonly task: Task;
}

/** GET /api/tasks/library: valid bundled tasks sorted by folder; broken folders are skipped. */
export interface TaskLibraryResponse {
  readonly tasks: ReadonlyArray<LibraryTask>;
  /** Folders skipped because their task file is missing or invalid, with the reason. */
  readonly skipped: ReadonlyArray<{ readonly folder: string; readonly reason: string }>;
}

/** POST /api/tasks/library/:id/workspaces -> 201: a fresh git repo copy, ready for a session. */
export interface PracticeWorkspaceResponse {
  readonly taskId: string;
  /** Absolute path under `~/Fledge/practice/`; pass as `workspaceRoot` to `POST /api/sessions`. */
  readonly workspaceRoot: string;
}

// ---------------------------------------------------------------------------------------------
// Candidate notes

/** GET /api/sessions/:id/notes (oldest first) */
export interface ListNotesResponse {
  readonly notes: ReadonlyArray<CandidateNote>;
}

/** POST /api/sessions/:id/notes -> 201 CandidateNote. Allowed while recording and after the end. */
export const CreateNoteRequest = z.object({
  text: z.string().trim().min(1).max(NOTE_MAX_CHARS),
  /** Ties the note to an event; must be an existing seq in the session. */
  seq: z.number().int().nonnegative().nullable().optional(),
});
export type CreateNoteRequest = z.infer<typeof CreateNoteRequest>;

/** PATCH /api/sessions/:id/notes/:noteId -> CandidateNote. Omitted fields keep their value. */
export const UpdateNoteRequest = z.object({
  text: z.string().trim().min(1).max(NOTE_MAX_CHARS).optional(),
  seq: z.number().int().nonnegative().nullable().optional(),
});
export type UpdateNoteRequest = z.infer<typeof UpdateNoteRequest>;

// ---------------------------------------------------------------------------------------------
// Report bundles (export and verification)

export const BUNDLE_FORMAT = "fledge.bundle";
export const BUNDLE_FORMAT_VERSION = 1;
/** Largest bundle `POST /api/bundles/inspect` accepts. */
export const BUNDLE_MAX_BYTES = 20 * 1024 * 1024;

/** GET /api/sessions/:id/bundle: everything an interviewer needs to open and check a session. */
export interface ReportBundle {
  readonly format: typeof BUNDLE_FORMAT;
  readonly formatVersion: typeof BUNDLE_FORMAT_VERSION;
  readonly exportedAt: string;
  /** Summary, snapshotted task and branch. */
  readonly session: SessionDetail;
  /** Every event in seq order. */
  readonly events: ReadonlyArray<FledgeEvent>;
  /** The report as the exporting copy of Fledge computed it. */
  readonly report: Report;
  readonly notes: ReadonlyArray<CandidateNote>;
  /** Hash of the last event; null for an empty log. */
  readonly headHash: string | null;
  /**
   * Receipts and certificate from a live room's witness (docs/room-protocol.md); absent for a
   * session recorded without one. Check it with `assessTrust`, never by its presence alone.
   */
  readonly witness?: BundleWitness;
}

/** POST /api/bundles/inspect body: a `ReportBundle` (checked loosely; see docs/api.md). */
export const ReportBundleInput = z.object({
  format: z.literal(BUNDLE_FORMAT),
  formatVersion: z.literal(BUNDLE_FORMAT_VERSION),
  exportedAt: z.string(),
  session: z.looseObject({
    id: z.string().min(1),
    title: z.string(),
    status: z.enum(["recording", "ended"]),
    endedAt: z.string().nullable(),
  }),
  events: z.array(FledgeEventSchema),
  report: z.looseObject({ scoringVersion: z.string() }),
  notes: z.array(
    z.object({
      id: z.string(),
      sessionId: z.string(),
      seq: z.number().int().nonnegative().nullable(),
      text: z.string().max(NOTE_MAX_CHARS),
      createdAt: z.string(),
      updatedAt: z.string(),
    }),
  ),
  headHash: z.string().nullable(),
  // Checked by `verifyWitness`, not here: a malformed witness section makes the log
  // self-recorded, it does not make the bundle unreadable.
  witness: z.unknown().optional(),
});
export type ReportBundleInput = z.infer<typeof ReportBundleInput>;

export interface BundleVerification {
  /** Every event's seq, `prev` and `hash` match, and `headHash` is the last event's hash. */
  readonly chainOk: boolean;
  readonly firstBrokenSeq: number | null;
  readonly checked: number;
  /** The report recomputed here equals the bundled one (scores, skills, metrics, moments, evidence). */
  readonly reportMatches: boolean;
}

/** POST /api/bundles/inspect -> 200. Nothing is stored. */
export interface InspectBundleResponse {
  readonly verified: BundleVerification;
  /** The bundled session, as sent. */
  readonly session: SessionDetail;
  /** Recomputed from the bundled events with this copy's scoring code; includes the notes. */
  readonly report: Report;
  readonly events: ReadonlyArray<FledgeEvent>;
  readonly notes: ReadonlyArray<CandidateNote>;
  /** The scoring version of the bundled report, to explain a `reportMatches: false`. */
  readonly bundledScoringVersion: string;
}

// ---------------------------------------------------------------------------------------------
// Files

export interface FileTreeNode {
  readonly name: string;
  /** Workspace-relative, forward slashes; "" for the root. */
  readonly path: string;
  readonly type: "file" | "dir";
  /** Directories only, sorted: directories first, then files, each by name. */
  readonly children?: ReadonlyArray<FileTreeNode>;
}

/** GET /api/sessions/:id/files/tree (respects .gitignore; skips .git and node_modules) */
export interface FileTreeResponse {
  readonly root: FileTreeNode;
}

/** GET /api/sessions/:id/files/content?path=src/cart.js */
export interface FileContentResponse {
  readonly path: string;
  /** UTF-8 text; null for binary files. */
  readonly content: string | null;
  readonly size: number;
  readonly binary: boolean;
}

/** PUT /api/sessions/:id/files/content */
export const WriteFileRequest = z.object({
  path: z.string().min(1),
  content: z.string(),
});
export type WriteFileRequest = z.infer<typeof WriteFileRequest>;

export interface WriteFileResponse {
  readonly path: string;
  readonly created: boolean;
  readonly additions: number | null;
  readonly deletions: number | null;
  /** The recorded human `file.edit`; null when the content did not change. */
  readonly seq: number | null;
}

export type ChangeStatus = "added" | "modified" | "deleted";
export type ChangeActor = "agent" | "human";

export interface FileChange {
  readonly path: string;
  readonly status: ChangeStatus;
  readonly additions: number | null;
  readonly deletions: number | null;
  /** Unified diff from the session start; null for binary files or when too large to diff. */
  readonly diff: string | null;
  readonly binary: boolean;
  /** Who the log says changed this file during the session; empty when nobody is on record. */
  readonly changedBy: ReadonlyArray<ChangeActor>;
  readonly lastChangedBy: ChangeActor | null;
  readonly lastChangedAt: string | null;
}

/** GET /api/sessions/:id/changes: the workspace now versus the session start, per file. */
export interface ChangesResponse {
  readonly files: ReadonlyArray<FileChange>;
}

// ---------------------------------------------------------------------------------------------
// Tests

/** POST /api/sessions/:id/tests: runs the snapshotted task's testCommand (5 minute limit). */
export interface TestRunResponse {
  readonly ok: boolean;
  readonly command: string;
  /** Null when the run timed out. */
  readonly exitCode: number | null;
  readonly timedOut: boolean;
  readonly durationMs: number;
  readonly passed: number | null;
  readonly failed: number | null;
  readonly runner: string;
  /** The last 16 KB of stdout and stderr, interleaved. */
  readonly output: string;
  readonly outputTruncated: boolean;
  /** The recorded `test.run` event; null when the session had already ended (MCP only). */
  readonly seq: number | null;
}

// ---------------------------------------------------------------------------------------------
// Terminals

/** POST /api/sessions/:id/terminals -> 201 TerminalInfo */
export const CreateTerminalRequest = z.object({
  kind: TerminalKind,
  cols: z.number().int().min(10).max(1000).optional(),
  rows: z.number().int().min(2).max(500).optional(),
});
export type CreateTerminalRequest = z.infer<typeof CreateTerminalRequest>;

/**
 * Whether Fledge records the commands typed in a shell tab. `pending` until the shell reports in,
 * `active` once it has, `unavailable` when the shell could not be integrated (only file changes
 * are seen then). Null for agent terminals, whose commands come from the agent's own hooks.
 */
export type CommandCapture = "pending" | "active" | "unavailable";

export interface TerminalInfo {
  readonly id: string;
  readonly sessionId: string;
  readonly kind: TerminalKind;
  readonly title: string;
  readonly pid: number;
  readonly cols: number;
  readonly rows: number;
  readonly status: "running" | "exited";
  readonly exitCode: number | null;
  readonly createdAt: string;
  readonly commandCapture: CommandCapture | null;
}

/** GET /api/sessions/:id/terminals (terminals live in memory; a server restart ends them) */
export interface ListTerminalsResponse {
  readonly terminals: ReadonlyArray<TerminalInfo>;
}

// ---------------------------------------------------------------------------------------------
// Live interview rooms (the candidate's side; docs/room-protocol.md, docs/api.md "Rooms")

/** POST /api/room/join -> 200 RoomView. Contacts the service named here, or FLEDGE_ROOM_SERVICE. */
export const RoomJoinRequest = z.object({
  /** As the candidate typed it; normalised and checked before anything is sent. */
  code: z.string().min(1).max(64),
  /** Shown to the interviewers in the waiting room. 1 to 64 characters, no control characters. */
  displayName: DisplayName,
  /** A rooms service origin for this join only (`https://host[:port]`, or `http://` on loopback). */
  service: z.string().min(1).max(300).optional(),
});
export type RoomJoinRequest = z.infer<typeof RoomJoinRequest>;

/** POST /api/room/consent -> RoomView. The hash of the descriptor the screen showed. */
export const RoomConsentRequest = z.object({ descriptorHash: Hex64 });
export type RoomConsentRequest = z.infer<typeof RoomConsentRequest>;

/** POST /api/room/decline and POST /api/room/leave -> RoomView. */
export const RoomReasonRequest = z.object({ reason: z.string().max(500).nullable().optional() });
export type RoomReasonRequest = z.infer<typeof RoomReasonRequest>;

/**
 * Where the candidate is, from no room to a finished one:
 * - `idle`: no room. `POST /api/room/join` starts one.
 * - `joining`: the join call to the service is in flight.
 * - `connecting`: joined; opening the room connection for the first time.
 * - `waiting`: in the waiting room; only the company name is known (`company`).
 * - `consent`: admitted. `consent` holds the descriptor to show; null for a moment until it arrives.
 * - `starting`: the candidate consented; Fledge is creating the workspace and the session.
 * - `live`: sharing. Events go to the room as they are recorded.
 * - `paused`: sharing paused. Only hashes go to the room until the candidate resumes.
 * - `ending`: the room ended; Fledge is sending the rest of the log and waiting for the certificate.
 * - `ended`: over. `ended` says how and why.
 */
export const ROOM_PHASES = ["idle", "joining", "connecting", "waiting", "consent", "starting", "live", "paused", "ending", "ended"] as const;
export type RoomPhase = (typeof ROOM_PHASES)[number];

/** The connection to the rooms service. `reconnecting` waits `nextAttemptAt` before trying again. */
export interface RoomConnectionView {
  readonly status: "none" | "connecting" | "open" | "reconnecting" | "closed";
  /** Failed attempts since the last good connection. */
  readonly attempt: number;
  readonly nextAttemptAt: string | null;
  /** The WebSocket close code of the last connection, when it closed. */
  readonly lastCloseCode: number | null;
}

export interface RoomConsentView {
  /** Null when the service sent a descriptor this version of Fledge cannot read (see `refused`). */
  readonly descriptor: ConsentDescriptor | null;
  /** The hash to send back with `POST /api/room/consent`; Fledge recomputed it. */
  readonly descriptorHash: string | null;
  readonly receivedAt: string;
  /** Why Fledge will not let the candidate consent to this descriptor; null when it can. */
  readonly refused: string | null;
  /** Things to tell the candidate before they decide, in plain words. */
  readonly warnings: ReadonlyArray<string>;
}

/** A question from an interviewer. `seq` is its `room.question` event; null if it was not recorded. */
export interface RoomQuestionView {
  readonly messageId: string;
  readonly from: Participant;
  readonly text: string;
  readonly sentAt: string;
  readonly seq: number | null;
}

/** A snippet to read and copy. Fledge never applies it. */
export interface RoomSnippetView extends RoomQuestionView {
  readonly language: string | null;
}

export interface RoomTimerView {
  /** When the interviewer's countdown reaches zero; null when they cleared it. Reaching zero does nothing. */
  readonly endsAt: string | null;
  readonly from: Participant;
  readonly sentAt: string;
}

/** An interviewer listed the workspace files or opened one, and what they got. */
export interface RoomFileViewView {
  readonly view: "tree" | "file";
  /** Null for the file list. */
  readonly path: string | null;
  readonly by: Participant;
  /** `ok`, or why nothing was sent: `not_found`, `not_shared`, `secret`, `too_large`, `binary`, `paused`, `disabled`. */
  readonly status: string;
  readonly at: string;
  readonly seq: number | null;
}

export interface RoomRosterChangeView {
  readonly change: "joined" | "left";
  readonly participant: Participant;
  readonly rosterVersion: number;
  readonly at: string;
}

export interface RoomWitnessView {
  readonly sessionId: string;
  /** The last event recorded in the room's session. */
  readonly lastSeq: number | null;
  /** Events 0 to this were sent (content or, while paused, a hash). */
  readonly sentThroughSeq: number | null;
  /** Events 0 to this have a receipt from the witness. */
  readonly receiptsThroughSeq: number | null;
  /** Events sent only as hashes while paused whose content goes on resume or at the end. */
  readonly contentPending: number;
  readonly certificate: { readonly status: "complete" | "broken"; readonly eventCount: number; readonly issuedAt: string } | null;
}

/** How the room ended. `reason` is the service's, or one of Fledge's own for rooms that never started. */
export interface RoomEndView {
  readonly reason: EndReason | "denied" | "declined" | "left_waiting" | "stopped" | "lost";
  readonly by: Participant | null;
  readonly at: string;
  /** Plain words for the screen. */
  readonly message: string;
}

export interface RoomErrorView {
  readonly code: string;
  readonly message: string;
  readonly at: string;
}

/** GET /api/room, and every push on /ws/room. One room at a time. */
export interface RoomView {
  readonly phase: RoomPhase;
  /**
   * The service a join uses when it names none (`FLEDGE_ROOM_SERVICE`), so a join screen can show
   * it; null when unset. Present in every phase. Knowing it contacts nothing.
   */
  readonly defaultService: string | null;
  /** The service joined through; `keysPinned` says whether this copy of Fledge knows its witness keys. */
  readonly service: {
    readonly origin: string;
    /** From the consent descriptor; null before it arrives. */
    readonly name: string | null;
    readonly keysPinned: boolean;
    /** Why its published keys could not be fetched; null when they were. */
    readonly keysProblem: string | null;
  } | null;
  readonly interviewId: string | null;
  readonly participantId: string | null;
  readonly displayName: string | null;
  /** All a waiting candidate learns: the company's name. */
  readonly company: { readonly name: string } | null;
  /** The room's state as the service last said. */
  readonly serviceState: RoomState | null;
  readonly consent: RoomConsentView | null;
  /** Who is in the room. Shown from admission; acknowledged to the service from consent on. */
  readonly roster: { readonly version: number; readonly participants: ReadonlyArray<RosterEntry>; readonly acknowledgedVersion: number | null } | null;
  /** People who joined or left since consent, oldest first. */
  readonly rosterChanges: ReadonlyArray<RoomRosterChangeView>;
  readonly timer: RoomTimerView | null;
  readonly questions: ReadonlyArray<RoomQuestionView>;
  readonly snippets: ReadonlyArray<RoomSnippetView>;
  readonly fileViews: ReadonlyArray<RoomFileViewView>;
  /** Set while sharing is paused. */
  readonly pause: { readonly since: string; readonly eventsWhilePaused: number } | null;
  readonly connection: RoomConnectionView;
  /** The room's Fledge session and how far the witness has it; null before consent. */
  readonly witness: RoomWitnessView | null;
  readonly session: { readonly id: string; readonly workspaceRoot: string } | null;
  readonly ended: RoomEndView | null;
  readonly lastError: RoomErrorView | null;
  readonly updatedAt: string;
}

/** Server -> client on /ws/room: the whole room view, first on connect, then after every change. */
export type RoomStreamMessage = { readonly type: "room"; readonly room: RoomView };

// ---------------------------------------------------------------------------------------------
// WebSockets

/** Server -> client on /ws/sessions/:id/events?afterSeq=N */
export type EventStreamMessage =
  /** One appended event, in seq order. Backlog after `afterSeq` arrives first. */
  | { readonly type: "event"; readonly event: FledgeEvent }
  /** The backlog is sent; everything after this is live. */
  | { readonly type: "ready"; readonly lastSeq: number | null };

/** Client -> server on /ws/terminals/:terminalId */
export const TerminalClientMessage = z.discriminatedUnion("type", [
  z.object({ type: z.literal("input"), data: z.string().max(1_000_000) }),
  z.object({
    type: z.literal("resize"),
    cols: z.number().int().min(10).max(1000),
    rows: z.number().int().min(2).max(500),
  }),
]);
export type TerminalClientMessage = z.infer<typeof TerminalClientMessage>;

/** Server -> client on /ws/terminals/:terminalId */
export type TerminalServerMessage =
  /** Sent once on connect: recent output to repaint the screen (up to 256 KB). */
  | { readonly type: "snapshot"; readonly data: string; readonly terminal: TerminalInfo }
  | { readonly type: "output"; readonly data: string }
  | { readonly type: "exit"; readonly exitCode: number; readonly signal: number | null };

/** WebSocket close codes the server uses beyond the standard ones. */
export const WS_CLOSE = {
  unauthorized: 4401,
  notFound: 4404,
  badMessage: 4400,
} as const;
