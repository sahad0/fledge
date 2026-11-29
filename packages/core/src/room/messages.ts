// Room protocol v1: every WebSocket message between the candidate app, the rooms service and the
// interviewers' browsers, plus the HTTP join call. docs/room-protocol.md describes the same
// contract in prose and is the reference for the Python service; keep the two in step.
//
// Invariant: no message the candidate app accepts can run a command, write a file or read outside
// the workspace. The app accepts only the types in CANDIDATE_INBOUND_TYPES and refuses all others.
import { z } from "zod";

import { FledgeEvent } from "../events.ts";
import { ConsentDescriptor, DisplayName, IsoTime, Participant, ParticipantRole, RoomId } from "./consent.ts";
import { isAllowedRoomSocketUrl } from "./origin.ts";
import { EndReason, Hex64, WitnessCertificate, WitnessReceipt } from "./witness.ts";

export const ROOM_PROTOCOL_VERSION = 1;
/** WebSocket subprotocol both ends negotiate. */
export const ROOM_WS_PROTOCOL = "fledge.room.v1";

// Limits -----------------------------------------------------------------------------------------

export const ROOM_LIMITS = {
  /** Largest message from the candidate app, in UTF-8 bytes (a file's content fits). */
  candidateMessageBytes: 4 * 1024 * 1024,
  /** Largest `events` message; the app splits bigger batches. */
  eventsMessageBytes: 1024 * 1024,
  /** Largest message from an interviewer or observer. */
  staffMessageBytes: 64 * 1024,
  /** Largest message the service sends to the candidate app. */
  toCandidateBytes: 256 * 1024,
  /** Events or digests in one message. */
  batch: 256,
  /** Events or digests sent and not yet acknowledged by a receipt. */
  inFlight: 1024,
  /** Files bigger than this are not shared, as workspace copies keep only their hash. */
  fileBytes: 1024 * 1024,
  /** Entries in one file list. */
  fileListEntries: 20_000,
  questionChars: 2_000,
  /** The same as one event text field, so a snippet is recorded whole. */
  snippetChars: 16 * 1024,
  heartbeatSeconds: 15,
  /** Silence after which either end treats the connection as dead. */
  deadAfterSeconds: 45,
  /** Time the service waits for `session.final` after the room ends before it certifies anyway. */
  finalGraceSeconds: 600,
} as const;

// Envelope ---------------------------------------------------------------------------------------

/** A room token: at least 256 random bits as base64url, so 43 to 256 characters. */
export const RoomToken = z.string().regex(/^[A-Za-z0-9_-]{43,256}$/);

export const MessageId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);

/** Every message: `{ v: 1, type, id, re?, body }`. `id` is unique per sender per connection. */
export const Envelope = z.object({
  v: z.literal(ROOM_PROTOCOL_VERSION),
  type: z.string().min(1).max(64),
  id: MessageId,
  /** The `id` of the message this one answers. */
  re: MessageId.optional(),
  body: z.record(z.string(), z.unknown()),
});
export type Envelope = z.infer<typeof Envelope>;

const message = <T extends string, B extends z.ZodType>(type: T, body: B) =>
  z.object({
    v: z.literal(ROOM_PROTOCOL_VERSION),
    type: z.literal(type),
    id: MessageId,
    re: MessageId.optional(),
    body,
  });

// Shared shapes ----------------------------------------------------------------------------------

export const ROOM_STATES = ["created", "waiting", "live", "paused", "ended"] as const;
export const RoomState = z.enum(ROOM_STATES);
export type RoomState = z.infer<typeof RoomState>;

export const RosterEntry = Participant.extend({ connected: z.boolean() });
export type RosterEntry = z.infer<typeof RosterEntry>;

export const Roster = z.object({
  /** Goes up by one on every change. */
  version: z.number().int().min(1),
  participants: z.array(RosterEntry).max(50),
});

export const EventDigest = z.object({
  seq: z.number().int().min(0),
  prev: Hex64.nullable(),
  hash: Hex64,
});

const RequestId = MessageId;
/** Workspace-relative, forward slashes, no `.` or `..` segment, no leading slash or drive. */
export const WorkspacePath = z
  .string()
  .min(1)
  .max(1024)
  .refine(
    (path) =>
      !path.startsWith("/") &&
      !path.includes("\\") &&
      !path.includes("\0") &&
      !/^[A-Za-z]:/.test(path) &&
      path.split("/").every((part) => part !== "" && part !== "." && part !== ".." && part !== ".git"),
    "not a workspace-relative path",
  );

export const FILE_READ_STATUSES = [
  "ok",
  "not_found",
  "not_shared",
  "secret",
  "too_large",
  "binary",
  "paused",
  "disabled",
] as const;

// Errors -----------------------------------------------------------------------------------------

export const ROOM_ERROR_CODES = [
  "bad_message",
  "unknown_type",
  "reserved_type",
  "forbidden",
  "unauthorized",
  "not_found",
  "room_ended",
  "too_large",
  "rate_limited",
  "not_live",
  "consent_required",
  "consent_mismatch",
  "wrong_session",
  "seq_gap",
  "fork",
  "chain_broken",
  "witness_broken",
  "superseded",
  "heartbeat_timeout",
  "candidate_present",
  "internal",
] as const;
export const RoomErrorCode = z.enum(ROOM_ERROR_CODES);
export type RoomErrorCode = z.infer<typeof RoomErrorCode>;

/** WebSocket close codes for fatal errors. Others close with 1000 (done) or 1011 (internal). */
export const ROOM_CLOSE_CODES = {
  bad_message: 4400,
  unauthorized: 4401,
  forbidden: 4403,
  not_found: 4404,
  heartbeat_timeout: 4408,
  superseded: 4409,
  room_ended: 4410,
  too_large: 4413,
  rate_limited: 4429,
  witness_broken: 4422,
  fork: 4422,
  chain_broken: 4422,
} as const satisfies Partial<Record<RoomErrorCode, number>>;

// Messages any connection uses -------------------------------------------------------------------

export const Hello = message(
  "hello",
  z.object({
    protocol: z.literal(ROOM_PROTOCOL_VERSION),
    role: ParticipantRole,
    /** The room token from `POST /v1/join` (candidate) or from the service's signed-in API (staff). */
    token: RoomToken,
    client: z.object({ name: z.string().min(1).max(64), version: z.string().min(1).max(64) }),
  }),
);

export const Welcome = message(
  "welcome",
  z.object({
    interviewId: RoomId,
    participantId: RoomId,
    role: ParticipantRole,
    state: RoomState,
    roster: Roster,
    serverTime: IsoTime,
    heartbeatSeconds: z.number().int().min(5).max(120),
    /** Candidate only: where witnessing stands, so the app resumes from `nextSeq`. Null for staff. */
    witness: z
      .object({
        session: z.string().min(1).max(128).nullable(),
        nextSeq: z.number().int().min(0),
        headHash: Hex64.nullable(),
        receiptHead: Hex64.nullable(),
        broken: z.boolean(),
      })
      .nullable(),
    /** The descriptor hash the candidate consented to; null before consent. */
    consentHash: Hex64.nullable(),
  }),
);

export const Ping = message("ping", z.object({ serverTime: IsoTime }));
export const Pong = message("pong", z.object({ serverTime: IsoTime, clientTime: IsoTime }));

export const ErrorMessage = message(
  "error",
  z.object({
    code: RoomErrorCode,
    message: z.string().max(500),
    /** The sender closes the connection after a fatal error. */
    fatal: z.boolean(),
    retryAfterMs: z.number().int().min(0).nullable(),
    /** `seq_gap`: the seq to send next. `fork`, `chain_broken`: the seq concerned. Otherwise null. */
    seq: z.number().int().min(0).nullable(),
  }),
);

export const RosterMessage = message("roster", Roster);
export const StateMessage = message(
  "state",
  z.object({ state: RoomState, since: IsoTime, pausedSince: IsoTime.nullable() }),
);
export const RoomEnded = message(
  "room.ended",
  z.object({ reason: EndReason, by: Participant.nullable(), endedAt: IsoTime }),
);
export const CertificateMessage = message("certificate", z.object({ certificate: WitnessCertificate }));

// Service -> candidate ---------------------------------------------------------------------------

export const Admission = message(
  "admission",
  z.object({ status: z.enum(["waiting", "admitted", "denied"]), reason: z.string().max(500).nullable() }),
);
export const ConsentRequest = message(
  "consent.request",
  z.object({ descriptor: ConsentDescriptor, descriptorHash: Hex64 }),
);
export const Receipts = message("receipts", z.object({ receipts: z.array(WitnessReceipt).min(1).max(ROOM_LIMITS.batch) }));
export const Question = message(
  "question",
  z.object({ messageId: RoomId, from: Participant, text: z.string().min(1).max(ROOM_LIMITS.questionChars), sentAt: IsoTime }),
);
/** Text for the candidate to read and, if they choose, paste themselves. The app never applies it. */
export const Snippet = message(
  "snippet",
  z.object({
    messageId: RoomId,
    from: Participant,
    text: z.string().min(1).max(ROOM_LIMITS.snippetChars),
    language: z.string().regex(/^[a-z0-9+#-]{1,32}$/).nullable(),
    sentAt: IsoTime,
  }),
);
export const Timer = message(
  "timer",
  z.object({ messageId: RoomId, from: Participant, endsAt: IsoTime.nullable(), sentAt: IsoTime }),
);
export const FilesList = message("files.list", z.object({ requestId: RequestId, by: Participant }));
export const FilesRead = message("files.read", z.object({ requestId: RequestId, by: Participant, path: WorkspacePath }));

// Candidate -> service ---------------------------------------------------------------------------

export const RosterAck = message("roster.ack", z.object({ version: z.number().int().min(1) }));
export const ConsentGive = message(
  "consent.give",
  z.object({
    descriptorHash: Hex64,
    /** The Fledge session the room is bound to. Its seq 0 is the first event sent. */
    session: z.string().min(1).max(128),
  }),
);
export const ConsentDecline = message("consent.decline", z.object({ reason: z.string().max(500).nullable() }));
export const Events = message("events", z.object({ events: z.array(FledgeEvent).min(1).max(ROOM_LIMITS.batch) }));
export const Digests = message("digests", z.object({ digests: z.array(EventDigest).min(1).max(ROOM_LIMITS.batch) }));
export const ReceiptsRequest = message("receipts.request", z.object({ fromSeq: z.number().int().min(0) }));
export const SharePause = message("share.pause", z.object({}));
export const ShareResume = message("share.resume", z.object({}));
export const Leave = message("leave", z.object({ reason: z.string().max(500).nullable() }));
export const SessionFinal = message("session.final", z.object({ headSeq: z.number().int().min(0), headHash: Hex64 }));
export const FilesListResult = message(
  "files.list.result",
  z.object({
    requestId: RequestId,
    status: z.enum(["ok", "paused", "disabled"]),
    entries: z
      .array(z.object({ path: WorkspacePath, size: z.number().int().min(0) }))
      .max(ROOM_LIMITS.fileListEntries),
    truncated: z.boolean(),
  }),
);
export const FilesReadResult = message(
  "files.read.result",
  z.object({
    requestId: RequestId,
    path: WorkspacePath,
    status: z.enum(FILE_READ_STATUSES),
    /** The file's size in bytes on disk; null when it does not exist or is not shared. */
    size: z.number().int().min(0).nullable(),
    /** The text after secret redaction; null unless `ok`. Not hashed, not witnessed. */
    content: z.string().nullable(),
  }),
);

// Interviewer or observer -> service ------------------------------------------------------------

export const Admit = message("admit", z.object({ participantId: RoomId }));
export const Deny = message("deny", z.object({ participantId: RoomId, reason: z.string().max(500).nullable() }));
export const QuestionDrop = message("question.drop", z.object({ text: z.string().min(1).max(ROOM_LIMITS.questionChars) }));
export const SnippetDrop = message(
  "snippet.drop",
  z.object({
    text: z.string().min(1).max(ROOM_LIMITS.snippetChars),
    language: z.string().regex(/^[a-z0-9+#-]{1,32}$/).nullable(),
  }),
);
export const TimerSet = message("timer.set", z.object({ endsAt: IsoTime.nullable() }));
export const RoomEnd = message("room.end", z.object({}));
export const FilesListGet = message("files.list.get", z.object({}));
export const FilesReadGet = message("files.read.get", z.object({ path: WorkspacePath }));

// Service -> interviewer or observer -------------------------------------------------------------

export const WaitingRoom = message(
  "waiting",
  z.object({
    entries: z.array(z.object({ participantId: RoomId, displayName: DisplayName, joinedAt: IsoTime })).max(50),
  }),
);
export const ConsentStatus = message(
  "consent.status",
  z.object({ status: z.enum(["pending", "given", "declined"]), descriptorHash: Hex64.nullable() }),
);
/** Events as the candidate shared them, in seq order, with their receipts when issued. */
export const Feed = message(
  "feed",
  z.object({ events: z.array(FledgeEvent).min(1).max(ROOM_LIMITS.batch), receipts: z.array(WitnessReceipt).max(ROOM_LIMITS.batch) }),
);
/** While paused: everything staff can learn, which is that events are still being recorded. */
export const FeedPaused = message(
  "feed.paused",
  z.object({ pausedSince: IsoTime, eventsWhilePaused: z.number().int().min(0), lastEventAt: IsoTime.nullable() }),
);

// Unions per direction ---------------------------------------------------------------------------

/** What the candidate app accepts. Nothing else, whatever the service sends. */
export const CandidateInbound = z.discriminatedUnion("type", [
  Welcome,
  Ping,
  ErrorMessage,
  RosterMessage,
  StateMessage,
  Admission,
  ConsentRequest,
  Receipts,
  Question,
  Snippet,
  Timer,
  FilesList,
  FilesRead,
  RoomEnded,
  CertificateMessage,
]);
export type CandidateInbound = z.infer<typeof CandidateInbound>;

export const CandidateOutbound = z.discriminatedUnion("type", [
  Hello,
  Pong,
  ErrorMessage,
  RosterAck,
  ConsentGive,
  ConsentDecline,
  Events,
  Digests,
  ReceiptsRequest,
  SharePause,
  ShareResume,
  Leave,
  SessionFinal,
  FilesListResult,
  FilesReadResult,
]);
export type CandidateOutbound = z.infer<typeof CandidateOutbound>;

export const StaffOutbound = z.discriminatedUnion("type", [
  Hello,
  Pong,
  Admit,
  Deny,
  QuestionDrop,
  SnippetDrop,
  TimerSet,
  RoomEnd,
  FilesListGet,
  FilesReadGet,
]);
export type StaffOutbound = z.infer<typeof StaffOutbound>;

export const StaffInbound = z.discriminatedUnion("type", [
  Welcome,
  Ping,
  ErrorMessage,
  RosterMessage,
  StateMessage,
  WaitingRoom,
  ConsentStatus,
  Feed,
  FeedPaused,
  Timer,
  FilesListResult,
  FilesReadResult,
  RoomEnded,
  CertificateMessage,
]);
export type StaffInbound = z.infer<typeof StaffInbound>;

const typesOf = (union: { options: ReadonlyArray<{ shape: { type: { value: string } } }> }) =>
  union.options.map((option) => option.shape.type.value);

export const CANDIDATE_INBOUND_TYPES: ReadonlyArray<string> = typesOf(CandidateInbound);
export const CANDIDATE_OUTBOUND_TYPES: ReadonlyArray<string> = typesOf(CandidateOutbound);
export const STAFF_OUTBOUND_TYPES: ReadonlyArray<string> = typesOf(StaffOutbound);
export const STAFF_INBOUND_TYPES: ReadonlyArray<string> = typesOf(StaffInbound);

/** Staff messages only an interviewer may send; an observer may send only `hello` and `pong`. */
export const INTERVIEWER_ONLY_TYPES: ReadonlyArray<string> = STAFF_OUTBOUND_TYPES.filter(
  (type) => type !== "hello" && type !== "pong",
);

/**
 * Families kept for later phases, never valid in v1: suggested edits (`edit.*`), editor control
 * grant and revoke (`editor.*`), sponsored agent token delivery (`agent.*`). A v1 candidate app
 * refuses them like any unknown type; a v1 service never sends them.
 */
export const RESERVED_TYPE_PREFIXES = ["edit.", "editor.", "agent."] as const;
export const RESERVED_TYPES = ["edit.suggest", "editor.control.grant", "editor.control.revoke", "agent.token.deliver"] as const;
export const isReservedType = (type: string): boolean => RESERVED_TYPE_PREFIXES.some((prefix) => type.startsWith(prefix));

// Parsing ----------------------------------------------------------------------------------------

export type Direction = "toCandidate" | "fromCandidate" | "toStaff" | "fromStaff";

const SCHEMAS = {
  toCandidate: CandidateInbound,
  fromCandidate: CandidateOutbound,
  toStaff: StaffInbound,
  fromStaff: StaffOutbound,
} as const;

const MAX_BYTES: Record<Direction, number> = {
  toCandidate: ROOM_LIMITS.toCandidateBytes,
  fromCandidate: ROOM_LIMITS.candidateMessageBytes,
  toStaff: ROOM_LIMITS.candidateMessageBytes,
  fromStaff: ROOM_LIMITS.staffMessageBytes,
};

export interface ParsedMessage<D extends Direction> {
  readonly ok: true;
  readonly message: z.infer<(typeof SCHEMAS)[D]>;
}
export interface RefusedMessage {
  readonly ok: false;
  readonly code: "bad_message" | "unknown_type" | "reserved_type" | "too_large";
  /** The envelope's id when it could be read, for the `re` of the error reply. */
  readonly id: string | null;
  readonly detail: string;
}

export const utf8Length = (text: string): number => new TextEncoder().encode(text).length;

/**
 * Parses one text frame for a direction. Order: size, JSON, envelope, reserved, known type, body.
 * An unknown or reserved type is refused, never acted on.
 */
export function parseRoomMessage<D extends Direction>(direction: D, text: string): ParsedMessage<D> | RefusedMessage {
  const bytes = utf8Length(text);
  if (bytes > MAX_BYTES[direction]) return { ok: false, code: "too_large", id: null, detail: `${bytes} bytes` };
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, code: "bad_message", id: null, detail: "not JSON" };
  }
  const envelope = Envelope.safeParse(raw);
  if (!envelope.success) return { ok: false, code: "bad_message", id: null, detail: "not a v1 envelope" };
  const { type, id } = envelope.data;
  if (isReservedType(type)) return { ok: false, code: "reserved_type", id, detail: type };
  const schema = SCHEMAS[direction];
  if (!typesOf(schema).includes(type)) return { ok: false, code: "unknown_type", id, detail: type };
  if (type === "events" && bytes > ROOM_LIMITS.eventsMessageBytes) {
    return { ok: false, code: "too_large", id, detail: `${bytes} bytes` };
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) return { ok: false, code: "bad_message", id, detail: parsed.error.issues[0]?.message ?? "invalid body" };
  return { ok: true, message: parsed.data as z.infer<(typeof SCHEMAS)[D]> };
}

// HTTP join --------------------------------------------------------------------------------------

/** `POST /v1/join`. The code may be typed loosely; the service normalises it like `normalizeJoinCode`. */
export const JoinRequest = z.object({
  code: z.string().min(1).max(64),
  displayName: DisplayName,
  client: z.object({ name: z.string().min(1).max(64), version: z.string().min(1).max(64) }),
});
export type JoinRequest = z.infer<typeof JoinRequest>;

export const JoinResponse = z.object({
  interviewId: RoomId,
  participantId: RoomId,
  /** Opaque, at least 256 random bits, base64url. Proves the bearer is this waiting candidate. */
  token: RoomToken,
  tokenExpiresAt: IsoTime,
  /** `wss://` URL to open next; `ws://` only on a loopback host (`isAllowedRoomSocketUrl`). */
  wsUrl: z.string().max(2048).refine(isAllowedRoomSocketUrl, "wsUrl must be wss://, or ws:// on localhost, 127.0.0.1 or [::1]"),
  /** Enough to recognise the right interview, and no more (a guessed code learns only this). */
  preview: z.object({ companyName: z.string().min(1).max(200) }),
});
export type JoinResponse = z.infer<typeof JoinResponse>;

export const JOIN_ERROR_CODES = ["code_malformed", "code_invalid", "rate_limited", "bad_request"] as const;
export const JoinError = z.object({
  error: z.object({
    code: z.enum(JOIN_ERROR_CODES),
    message: z.string(),
    retryAfterMs: z.number().int().min(0).nullable(),
  }),
});
export type JoinError = z.infer<typeof JoinError>;
