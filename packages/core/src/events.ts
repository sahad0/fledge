import { z } from "zod";

// Event schema v1. Analysis reads these shapes, so changing one is a schema version bump.

export const EVENT_TYPES = [
  "session.start",
  "session.end",
  "prompt.submitted",
  "agent.response",
  "tool.call",
  "tool.result",
  "file.edit",
  "command.run",
  "test.run",
  "git.commit",
  // Live room events (Fledge for Teams), written by the candidate app; scoring ignores them.
  "room.joined",
  "room.participant",
  "room.question",
  "room.snippet",
  "room.timer",
  "room.paused",
  "room.resumed",
  "room.file_viewed",
  "room.ended",
] as const;
export const EventType = z.enum(EVENT_TYPES);
export type EventType = z.infer<typeof EventType>;

/** `room`: something that happened in a live interview room, as the candidate app received it. */
export const EventSource = z.enum(["agent", "user", "system", "recorder", "room"]);
export type EventSource = z.infer<typeof EventSource>;

export type Json = string | number | boolean | null | Json[] | { [key: string]: Json };
export const Json: z.ZodType<Json> = z.lazy(() =>
  z.union([z.string(), z.number(), z.boolean(), z.null(), z.array(Json), z.record(z.string(), Json)]),
);
export type EventData = { [key: string]: Json };

/** One entry of a session's append-only log. `hash` covers every other field, `prev` chains it. */
export const FledgeEvent = z.object({
  v: z.literal(1),
  session: z.string(),
  seq: z.number().int().nonnegative(),
  ts: z.string(),
  source: EventSource,
  type: EventType,
  /** The agent tool that produced the event, such as `claude`; null when none did. */
  provider: z.string().nullable(),
  data: z.record(z.string(), Json),
  /** Hash of the previous event in the session; null for the first. */
  prev: z.string().nullable(),
  hash: z.string(),
});
export type FledgeEvent = z.infer<typeof FledgeEvent>;

export type UnhashedEvent = Omit<FledgeEvent, "hash">;

/** What a writer supplies; the store assigns `v`, `seq`, `prev` and `hash`. */
export interface EventInput {
  readonly session: string;
  readonly ts: string;
  readonly source: EventSource;
  readonly type: EventType;
  readonly provider: string | null;
  readonly data: EventData;
}

export const ToolKind = z.enum(["search", "web", "approval", "subagent", "plan", "other"]);
export type ToolKind = z.infer<typeof ToolKind>;

export const EditActor = z.enum(["agent", "human"]);
export type EditActor = z.infer<typeof EditActor>;

/** `user`: the candidate ran it by hand in a shell tab. */
export const TestOrigin = z.enum(["agent", "app", "mcp", "user"]);
export type TestOrigin = z.infer<typeof TestOrigin>;

/** `user`: committed by hand in a shell tab; `detected`: seen by git, nobody on record ran it. */
export const CommitOrigin = z.enum(["agent", "detected", "user"]);
export type CommitOrigin = z.infer<typeof CommitOrigin>;

// Typed views of `data` per event type, for writers. Readers (analysis) treat data as loose JSON.
export interface EventDataByType {
  "session.start": {
    title: string;
    workspaceRoot: string;
    provider: string | null;
    model: string | null;
    task: Json;
    headSha: string | null;
  };
  "session.end": { reason: string };
  "prompt.submitted": { itemId: string | null; text: string; chars: number; intent: string };
  "agent.response": { itemId: string | null; text: string; chars: number; phase: string | null };
  /** `terminalId`: the Fledge terminal that produced the call (launches and Claude hooks). */
  "tool.call": { itemId: string | null; tool: string; kind: ToolKind; input: Json; terminalId?: string };
  "tool.result": {
    itemId: string | null;
    tool: string;
    status: string;
    durationMs: number | null;
    output: Json;
    approval?: { decision: string; latencyMs: number | null };
  };
  "file.edit": {
    itemId: string | null;
    path: string;
    additions: number | null;
    deletions: number | null;
    diff: string | null;
    actor: EditActor;
  };
  "command.run": {
    itemId: string | null;
    command: string;
    exitCode: number | null;
    failed: boolean;
    durationMs: number | null;
    output: string;
    terminalId?: string;
  };
  "test.run": {
    itemId: string | null;
    command: string;
    passed: number | null;
    failed: number | null;
    ok: boolean;
    runner: string;
    origin: TestOrigin;
    terminalId?: string;
  };
  "git.commit": {
    sha: string;
    message: string;
    filesChanged: number | null;
    origin: CommitOrigin;
    terminalId?: string;
  };
  // Live room events. docs/room-protocol.md says when the candidate app writes each one.
  /** Consent given and the room went live. `consent` is the descriptor shown; its hash is `consentHash`. */
  "room.joined": {
    interviewId: string;
    service: string;
    participantId: string;
    consentHash: string;
    consent: Json;
  };
  /** Someone joined or left the room, as the candidate's roster showed it. */
  "room.participant": {
    change: "joined" | "left";
    participant: RoomActorData;
    rosterVersion: number;
  };
  "room.question": { messageId: string; from: RoomActorData; text: string };
  /** Text offered to the candidate; never applied by the app. */
  "room.snippet": { messageId: string; from: RoomActorData; text: string; language: string | null };
  /** `endsAt` in the room service's clock; null when the timer was cleared. */
  "room.timer": { messageId: string; from: RoomActorData; endsAt: string | null };
  "room.paused": Record<string, never>;
  "room.resumed": { pausedMs: number; eventsWhilePaused: number };
  /** An interviewer viewed the file tree (`path` null) or one file. `status` is what they got. */
  "room.file_viewed": { view: "tree" | "file"; path: string | null; by: RoomActorData; status: string };
  "room.ended": { reason: string; by: RoomActorData | null };
}

/** A room participant as recorded in a room event. */
export interface RoomActorData {
  id: string;
  role: "candidate" | "interviewer" | "observer";
  displayName: string;
}

/** Event types that record the live room rather than the work. Scoring ignores them. */
export const ROOM_EVENT_TYPES = EVENT_TYPES.filter((type) => type.startsWith("room."));

export const isRoomEvent = (event: { readonly type: string }): boolean => event.type.startsWith("room.");

/** Builds a typed event input; the data is checked against `EventDataByType` at compile time. */
export function eventInput<T extends EventType>(
  type: T,
  fields: Omit<EventInput, "type" | "data"> & { data: EventDataByType[T] },
): EventInput {
  return { ...fields, type, data: fields.data as unknown as EventData };
}
