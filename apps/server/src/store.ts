import { EventEmitter } from "node:events";
import { homedir } from "node:os";
import { basename } from "node:path";
import type { DatabaseSync } from "node:sqlite";

import {
  sanitizeData,
  scrubPaths,
  upgradeTask,
  type AgentUse,
  type CandidateNote,
  type EventData,
  type EventInput,
  type FledgeEvent,
  type SessionDetail,
  type SessionSummary,
  type Task,
  type UnhashedEvent,
  type BundleWitness,
  type WitnessCertificate,
  type WitnessKeySet,
  type WitnessReceipt,
} from "@fledge/core";
import { findChainBreak, hashEvent } from "@fledge/core/node";

import { transaction } from "./db.ts";
import { sessionEnded, sessionNotFound } from "./errors.ts";

const DEFAULT_LIST_LIMIT = 50;
const MAX_LIST_LIMIT = 500;
const DEFAULT_EVENTS_LIMIT = 500;
const MAX_EVENTS_LIMIT = 2_000;

interface SessionRow {
  id: string;
  title: string;
  workspace_root: string;
  provider: string | null;
  model: string | null;
  created_at: string;
  ended_at: string | null;
  has_gap: number;
  start_head: string | null;
  head_sha: string | null;
  task_json: string | null;
  hook_token: string;
  branch: string | null;
  event_count: number;
  last_seq: number | null;
  first_activity_at: string | null;
  agents_json: string | null;
}

interface EventRow {
  session: string;
  seq: number;
  ts: string;
  source: FledgeEvent["source"];
  type: FledgeEvent["type"];
  provider: string | null;
  data: string;
  prev: string | null;
  hash: string;
}

interface NoteRow {
  id: string;
  session: string;
  seq: number | null;
  text: string;
  created_at: string;
  updated_at: string;
}

const toNote = (row: NoteRow): CandidateNote => ({
  id: row.id,
  sessionId: row.session,
  seq: row.seq,
  text: row.text,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

export interface SnapshotEntry {
  readonly hash: string;
  readonly size: number;
  /** Null when the file was too large to keep. */
  readonly content: Uint8Array | null;
}
export type Snapshot = Map<string, SnapshotEntry>;
export type SnapshotKind = "start" | "last";

/** A session recorded in a live interview room (docs/room-protocol.md). */
export interface RoomSessionRecord {
  readonly session: string;
  readonly interviewId: string;
  /** The service the candidate joined through, as an origin. */
  readonly serviceOrigin: string;
  /** The service's name from the consent descriptor. */
  readonly serviceName: string;
  /** The service's published witness keys as fetched when joining; null if the fetch failed. */
  readonly keySet: WitnessKeySet | null;
  readonly certificate: WitnessCertificate | null;
  readonly createdAt: string;
}

export interface NewSession {
  readonly id: string;
  readonly title: string;
  readonly workspaceRoot: string;
  readonly provider: string | null;
  readonly model: string | null;
  readonly createdAt: string;
  readonly task: Task | null;
  readonly startHead: string | null;
  readonly branch: string | null;
  readonly hookToken: string;
}

const SESSION_COLUMNS = `
  s.id, s.title, s.workspace_root, s.provider, s.model, s.created_at, s.ended_at, s.has_gap,
  s.start_head, s.head_sha, s.task_json, s.hook_token, s.branch,
  (SELECT COUNT(*) FROM events e WHERE e.session = s.id) AS event_count,
  (SELECT MAX(seq) FROM events e WHERE e.session = s.id) AS last_seq,
  (SELECT ts FROM events e WHERE e.session = s.id AND e.type NOT IN ('session.start', 'session.end')
    AND e.type NOT LIKE 'room.%' ORDER BY seq LIMIT 1) AS first_activity_at,
  (SELECT json_group_array(json_array(p, a, l)) FROM (
    SELECT e.provider AS p,
      MIN(CASE WHEN e.type = 'tool.call' AND json_extract(e.data, '$.tool') LIKE 'launch:%' THEN NULL ELSE e.seq END) AS a,
      MIN(CASE WHEN e.type = 'tool.call' AND json_extract(e.data, '$.tool') LIKE 'launch:%' THEN e.seq END) AS l
    FROM events e
    WHERE e.session = s.id AND e.provider IS NOT NULL AND e.provider <> ''
      AND e.type NOT IN ('session.start', 'session.end') AND e.type NOT LIKE 'room.%'
    GROUP BY e.provider)) AS agents_json
`;

const clampLimit = (limit: number | undefined, fallback: number, max: number) =>
  Math.min(Math.max(1, Math.floor(limit ?? fallback)), max);

/** The same answer as `agentsInLog` over the session's events, from the SQL in SESSION_COLUMNS. */
export function agentsFromRow(json: string | null): AgentUse[] {
  const rows = json === null ? [] : (JSON.parse(json) as Array<[string, number | null, number | null]>);
  return rows
    .map(([provider, acted, launched]) => ({ provider, acted: acted !== null, seq: Math.min(acted ?? Infinity, launched ?? Infinity) }))
    .sort((a, b) => a.seq - b.seq)
    .map(({ provider, acted }) => ({ provider, acted }));
}

function toDetail(row: SessionRow): SessionDetail {
  const task = row.task_json === null ? null : upgradeTask(JSON.parse(row.task_json));
  return {
    id: row.id,
    title: row.title,
    workspaceRoot: row.workspace_root,
    workspaceName: basename(row.workspace_root),
    provider: row.provider,
    agents: agentsFromRow(row.agents_json),
    model: row.model,
    createdAt: row.created_at,
    firstActivityAt: row.first_activity_at,
    endedAt: row.ended_at,
    status: row.ended_at === null ? "recording" : "ended",
    eventCount: row.event_count,
    lastSeq: row.last_seq,
    hasGap: row.has_gap !== 0,
    startHeadSha: row.start_head,
    taskId: task?.id ?? null,
    taskTitle: task?.title ?? null,
    task,
    branch: row.branch,
  };
}

export function toSummary(detail: SessionDetail): SessionSummary {
  const { task: _task, branch: _branch, ...summary } = detail;
  return summary;
}

function toEvent(row: EventRow): FledgeEvent {
  return {
    v: 1,
    session: row.session,
    seq: row.seq,
    ts: row.ts,
    source: row.source,
    type: row.type,
    provider: row.provider,
    data: JSON.parse(row.data) as EventData,
    prev: row.prev,
    hash: row.hash,
  };
}

/**
 * The append-only, hash-chained event log and the bookkeeping beside it. Emits `event` with each
 * appended event after its transaction commits.
 */
export class Store extends EventEmitter<{ event: [FledgeEvent] }> {
  readonly #db: DatabaseSync;
  readonly #home: string | null;

  constructor(db: DatabaseSync, home: string | null = homedir()) {
    super();
    this.setMaxListeners(0);
    this.#db = db;
    this.#home = home;
  }

  /**
   * Deletes sessions and everything stored with them in one transaction. Events can be deleted only
   * here: the trigger allows it while the session is listed in deleting_sessions.
   */
  deleteSessions(ids: ReadonlyArray<string>): void {
    transaction(this.#db, () => {
      for (const id of ids) {
        this.#db.prepare("INSERT INTO deleting_sessions (session) VALUES (?)").run(id);
        for (const table of ["events", "recorded_items", "snapshots", "notes", "room_receipts", "room_sessions"]) {
          this.#db.prepare(`DELETE FROM ${table} WHERE session = ?`).run(id);
        }
        this.#db.prepare("DELETE FROM sessions WHERE id = ?").run(id);
        this.#db.prepare("DELETE FROM deleting_sessions WHERE session = ?").run(id);
      }
    });
    this.#purge();
  }

  /**
   * Removes deleted bytes from the files on disk. secure_delete zeroes freed space from now on;
   * VACUUM rewrites the file, so pages freed before secure_delete was on cannot keep old content
   * either; the truncating checkpoint then empties the write-ahead log, which still holds earlier
   * versions of the pages. VACUUM costs one rewrite of the database, small once ended sessions
   * have dropped their file copies, so it runs after every deletion.
   */
  #purge(): void {
    this.#db.exec("VACUUM");
    this.#emptyLog();
  }

  /** Empties the write-ahead log, which keeps earlier versions of changed pages until a checkpoint. */
  #emptyLog(): void {
    const result = this.#db.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get() as { busy: number } | undefined;
    // Another connection reading the database can hold the log open; it truncates on its next checkpoint.
    if (result !== undefined && result.busy !== 0) console.warn("Fledge: the write-ahead log is in use; it will be emptied later.");
  }

  allSessionIds(): string[] {
    return (this.#db.prepare("SELECT id FROM sessions").all() as Array<{ id: string }>).map((row) => row.id);
  }

  /** Keeps the hashes of a session's workspace snapshots and drops the file copies. */
  dropSnapshotContent(sessionId: string): void {
    this.#db.prepare("UPDATE snapshots SET content = NULL WHERE session = ?").run(sessionId);
  }

  close(): void {
    this.#db.close();
  }

  /** Creates the session and its `session.start` event together. */
  createSession(input: NewSession, startData: EventData): SessionDetail {
    const event = transaction(this.#db, () => {
      this.#db
        .prepare(
          `INSERT INTO sessions (id, title, workspace_root, provider, model, created_at, start_head,
             head_sha, task_json, hook_token, branch)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          input.id,
          input.title,
          input.workspaceRoot,
          input.provider,
          input.model,
          input.createdAt,
          input.startHead,
          input.startHead,
          input.task === null ? null : JSON.stringify(input.task),
          input.hookToken,
          input.branch,
        );
      return this.#appendInTransaction({
        session: input.id,
        ts: input.createdAt,
        source: "recorder",
        type: "session.start",
        provider: input.provider,
        data: startData,
      });
    });
    this.emit("event", event);
    return this.requireSession(input.id);
  }

  getSession(id: string): SessionDetail | null {
    const row = this.#db
      .prepare(`SELECT ${SESSION_COLUMNS} FROM sessions s WHERE s.id = ?`)
      .get(id) as SessionRow | undefined;
    return row === undefined ? null : toDetail(row);
  }

  requireSession(id: string): SessionDetail {
    const session = this.getSession(id);
    if (session === null) throw sessionNotFound(id);
    return session;
  }

  listSessions(limit?: number): SessionSummary[] {
    const rows = this.#db
      .prepare(
        `SELECT ${SESSION_COLUMNS} FROM sessions s ORDER BY s.created_at DESC, s.id DESC LIMIT ?`,
      )
      .all(clampLimit(limit, DEFAULT_LIST_LIMIT, MAX_LIST_LIMIT)) as unknown as SessionRow[];
    return rows.map((row) => toSummary(toDetail(row)));
  }

  sessionIdForHookToken(token: string): string | null {
    const row = this.#db.prepare("SELECT id FROM sessions WHERE hook_token = ?").get(token) as
      | { id: string }
      | undefined;
    return row?.id ?? null;
  }

  hookToken(sessionId: string): string {
    const row = this.#db.prepare("SELECT hook_token FROM sessions WHERE id = ?").get(sessionId) as
      | { hook_token: string }
      | undefined;
    if (row === undefined) throw sessionNotFound(sessionId);
    return row.hook_token;
  }

  // Callers hold a transaction: seq allocation and the chain link must see the same last row.
  #appendInTransaction(input: EventInput): FledgeEvent {
    const root = this.#db.prepare("SELECT workspace_root FROM sessions WHERE id = ?").get(input.session) as
      | { workspace_root: string }
      | undefined;
    const last = this.#db
      .prepare("SELECT seq, hash FROM events WHERE session = ? ORDER BY seq DESC LIMIT 1")
      .get(input.session) as { seq: number; hash: string } | undefined;
    const unhashed: UnhashedEvent = {
      v: 1,
      session: input.session,
      seq: last === undefined ? 0 : last.seq + 1,
      ts: input.ts,
      source: input.source,
      type: input.type,
      provider: input.provider,
      // Hygiene runs before hashing, so the hash covers exactly what is stored: absolute paths
      // (which name the OS user) become <workspace> and ~, then secrets are redacted.
      data: sanitizeData(root === undefined ? input.data : scrubPaths(input.data, root.workspace_root, this.#home)),
      prev: last?.hash ?? null,
    };
    const event: FledgeEvent = { ...unhashed, hash: hashEvent(unhashed) };
    this.#db
      .prepare(
        `INSERT INTO events (session, seq, v, ts, source, type, provider, data, prev, hash)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        event.session,
        event.seq,
        event.v,
        event.ts,
        event.source,
        event.type,
        event.provider,
        JSON.stringify(event.data),
        event.prev,
        event.hash,
      );
    return event;
  }

  #isOpen(sessionId: string): boolean {
    const row = this.#db.prepare("SELECT ended_at FROM sessions WHERE id = ?").get(sessionId) as
      | { ended_at: string | null }
      | undefined;
    if (row === undefined) throw sessionNotFound(sessionId);
    return row.ended_at === null;
  }

  /** Claims an idempotency key; false when it was already taken. */
  #claim(sessionId: string, key: string): boolean {
    const claimed = this.#db
      .prepare(
        `INSERT INTO recorded_items (key, session, recorded_at) VALUES (?, ?, ?)
         ON CONFLICT (key) DO NOTHING RETURNING key`,
      )
      .get(key, sessionId, new Date().toISOString());
    return claimed !== undefined;
  }

  /**
   * Appends events to one open session in one transaction and claims `claimKeys` with them (such
   * as commit keys). Throws `session_ended` once the session is closed.
   */
  append(
    sessionId: string,
    inputs: ReadonlyArray<EventInput>,
    claimKeys: ReadonlyArray<string> = [],
  ): FledgeEvent[] {
    if (inputs.some((input) => input.session !== sessionId)) {
      throw new Error("append: every event must belong to the given session");
    }
    const events = transaction(this.#db, () => {
      if (!this.#isOpen(sessionId)) throw sessionEnded(sessionId);
      for (const key of claimKeys) this.#claim(sessionId, key);
      return inputs.map((input) => this.#appendInTransaction(input));
    });
    for (const event of events) this.emit("event", event);
    return events;
  }

  /**
   * Like `append`, but only when `key` was not claimed before, so a replay of the same input
   * writes nothing twice. Null when the key was already claimed or the session has ended.
   */
  appendOnce(
    sessionId: string,
    key: string,
    inputs: ReadonlyArray<EventInput>,
    claimKeys: ReadonlyArray<string> = [],
  ): FledgeEvent[] | null {
    const events = transaction(this.#db, () => {
      if (!this.#isOpen(sessionId)) return null;
      if (!this.#claim(sessionId, key)) return null;
      for (const extra of claimKeys) this.#claim(sessionId, extra);
      return inputs.map((input) => this.#appendInTransaction(input));
    });
    for (const event of events ?? []) this.emit("event", event);
    return events;
  }

  isRecorded(key: string): boolean {
    return this.#db.prepare("SELECT 1 FROM recorded_items WHERE key = ?").get(key) !== undefined;
  }

  /** Whether the session already logged this commit; an abbreviated sha matches the full one. */
  hasCommit(sessionId: string, sha: string): boolean {
    const prefix = `commit:${sessionId}:`;
    const row = this.#db
      .prepare(
        `SELECT 1 FROM recorded_items
         WHERE session = ? AND substr(key, 1, ?) = ?
           AND (instr(?, lower(substr(key, ?))) = 1 OR instr(lower(substr(key, ?)), ?) = 1)
         LIMIT 1`,
      )
      .get(
        sessionId,
        prefix.length,
        prefix,
        sha.toLowerCase(),
        prefix.length + 1,
        prefix.length + 1,
        sha.toLowerCase(),
      );
    return row !== undefined;
  }

  commitKey(sessionId: string, sha: string): string {
    return `commit:${sessionId}:${sha.toLowerCase()}`;
  }

  /** Closes the session with a `session.end` event. Ending an ended session returns it as is. */
  endSession(id: string, reason: string): SessionDetail {
    const session = this.requireSession(id);
    if (session.status === "ended") return session;
    const endedAt = new Date().toISOString();
    const event = transaction(this.#db, () => {
      const appended = this.#appendInTransaction({
        session: id,
        ts: endedAt,
        source: "recorder",
        type: "session.end",
        provider: session.provider,
        data: { reason },
      });
      this.#db.prepare("UPDATE sessions SET ended_at = ? WHERE id = ?").run(endedAt, id);
      return appended;
    });
    this.emit("event", event);
    return this.requireSession(id);
  }

  markGap(id: string): void {
    this.#db.prepare("UPDATE sessions SET has_gap = 1 WHERE id = ?").run(id);
  }

  getEvents(
    sessionId: string,
    afterSeq?: number,
    limit?: number,
  ): { events: FledgeEvent[]; nextAfterSeq: number | null } {
    this.requireSession(sessionId);
    const pageSize = clampLimit(limit, DEFAULT_EVENTS_LIMIT, MAX_EVENTS_LIMIT);
    const rows = this.#db
      .prepare(
        `SELECT session, seq, ts, source, type, provider, data, prev, hash FROM events
         WHERE session = ? AND seq > ? ORDER BY seq ASC LIMIT ?`,
      )
      .all(sessionId, afterSeq ?? -1, pageSize + 1) as unknown as EventRow[];
    const events = rows.slice(0, pageSize).map(toEvent);
    return {
      events,
      nextAfterSeq: rows.length > pageSize ? (events.at(-1)?.seq ?? null) : null,
    };
  }

  allEvents(sessionId: string): FledgeEvent[] {
    const rows = this.#db
      .prepare(
        `SELECT session, seq, ts, source, type, provider, data, prev, hash FROM events
         WHERE session = ? ORDER BY seq ASC`,
      )
      .all(sessionId) as unknown as EventRow[];
    return rows.map(toEvent);
  }

  verifyChain(sessionId: string): { checked: number; firstBrokenSeq: number | null } {
    this.requireSession(sessionId);
    const events = this.allEvents(sessionId);
    return { checked: events.length, firstBrokenSeq: findChainBreak(events) };
  }

  headSha(sessionId: string): string | null {
    const row = this.#db.prepare("SELECT head_sha FROM sessions WHERE id = ?").get(sessionId) as
      | { head_sha: string | null }
      | undefined;
    return row?.head_sha ?? null;
  }

  setHeadSha(sessionId: string, sha: string | null): void {
    this.#db.prepare("UPDATE sessions SET head_sha = ? WHERE id = ?").run(sha, sessionId);
  }

  getSnapshot(sessionId: string, kind: SnapshotKind): Snapshot {
    const rows = this.#db
      .prepare("SELECT path, hash, size, content FROM snapshots WHERE session = ? AND kind = ?")
      .all(sessionId, kind) as unknown as Array<{
      path: string;
      hash: string;
      size: number;
      content: Uint8Array | null;
    }>;
    return new Map(rows.map((row) => [row.path, { hash: row.hash, size: row.size, content: row.content }]));
  }

  replaceSnapshot(sessionId: string, kind: SnapshotKind, snapshot: Snapshot): void {
    transaction(this.#db, () => {
      this.#db.prepare("DELETE FROM snapshots WHERE session = ? AND kind = ?").run(sessionId, kind);
      const insert = this.#db.prepare(
        "INSERT INTO snapshots (session, kind, path, hash, size, content) VALUES (?, ?, ?, ?, ?, ?)",
      );
      for (const [path, entry] of snapshot) {
        insert.run(sessionId, kind, path, entry.hash, entry.size, entry.content);
      }
    });
  }

  /** Updates one path of a snapshot; `null` records that the file does not exist. */
  setSnapshotEntry(sessionId: string, kind: SnapshotKind, path: string, entry: SnapshotEntry | null): void {
    if (entry === null) {
      this.#db
        .prepare("DELETE FROM snapshots WHERE session = ? AND kind = ? AND path = ?")
        .run(sessionId, kind, path);
      return;
    }
    this.#db
      .prepare(
        `INSERT INTO snapshots (session, kind, path, hash, size, content) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (session, kind, path) DO UPDATE SET
           hash = excluded.hash, size = excluded.size, content = excluded.content`,
      )
      .run(sessionId, kind, path, entry.hash, entry.size, entry.content);
  }

  hasEvent(sessionId: string, seq: number): boolean {
    return this.#db.prepare("SELECT 1 FROM events WHERE session = ? AND seq = ?").get(sessionId, seq) !== undefined;
  }

  listNotes(sessionId: string): CandidateNote[] {
    const rows = this.#db
      .prepare("SELECT * FROM notes WHERE session = ? ORDER BY created_at ASC, rowid ASC")
      .all(sessionId) as unknown as NoteRow[];
    return rows.map(toNote);
  }

  getNote(sessionId: string, noteId: string): CandidateNote | null {
    const row = this.#db.prepare("SELECT * FROM notes WHERE session = ? AND id = ?").get(sessionId, noteId) as
      | NoteRow
      | undefined;
    return row === undefined ? null : toNote(row);
  }

  insertNote(note: CandidateNote): CandidateNote {
    this.#db
      .prepare("INSERT INTO notes (id, session, seq, text, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(note.id, note.sessionId, note.seq, note.text, note.createdAt, note.updatedAt);
    return note;
  }

  updateNote(note: CandidateNote): CandidateNote {
    this.#db
      .prepare("UPDATE notes SET seq = ?, text = ?, updated_at = ? WHERE session = ? AND id = ?")
      .run(note.seq, note.text, note.updatedAt, note.sessionId, note.id);
    // secure_delete has zeroed the old text in the page; the log still holds the page as it was.
    this.#emptyLog();
    return note;
  }

  deleteNote(sessionId: string, noteId: string): void {
    this.#db.prepare("DELETE FROM notes WHERE session = ? AND id = ?").run(sessionId, noteId);
    this.#emptyLog();
  }

  /** The home folder event paths are scrubbed against (`~`); null when none. */
  get scrubHome(): string | null {
    return this.#home;
  }

  // Live interview rooms ----------------------------------------------------------------------

  createRoomSession(record: Omit<RoomSessionRecord, "certificate">): void {
    this.#db
      .prepare(
        `INSERT INTO room_sessions (session, interview_id, service_origin, service_name, key_set, certificate, created_at)
         VALUES (?, ?, ?, ?, ?, NULL, ?)`,
      )
      .run(
        record.session,
        record.interviewId,
        record.serviceOrigin,
        record.serviceName,
        record.keySet === null ? null : JSON.stringify(record.keySet),
        record.createdAt,
      );
  }

  getRoomSession(sessionId: string): RoomSessionRecord | null {
    const row = this.#db.prepare("SELECT * FROM room_sessions WHERE session = ?").get(sessionId) as
      | { session: string; interview_id: string; service_origin: string; service_name: string; key_set: string | null; certificate: string | null; created_at: string }
      | undefined;
    if (row === undefined) return null;
    return {
      session: row.session,
      interviewId: row.interview_id,
      serviceOrigin: row.service_origin,
      serviceName: row.service_name,
      keySet: row.key_set === null ? null : (JSON.parse(row.key_set) as WitnessKeySet),
      certificate: row.certificate === null ? null : (JSON.parse(row.certificate) as WitnessCertificate),
      createdAt: row.created_at,
    };
  }

  setRoomKeySet(sessionId: string, keySet: WitnessKeySet): void {
    this.#db.prepare("UPDATE room_sessions SET key_set = ? WHERE session = ?").run(JSON.stringify(keySet), sessionId);
  }

  setRoomCertificate(sessionId: string, certificate: WitnessCertificate): void {
    this.#db.prepare("UPDATE room_sessions SET certificate = ? WHERE session = ?").run(JSON.stringify(certificate), sessionId);
  }

  /** Stores receipts; a seq already stored keeps its first receipt (a receipt never changes). */
  addRoomReceipts(sessionId: string, receipts: ReadonlyArray<WitnessReceipt>): void {
    transaction(this.#db, () => {
      const insert = this.#db.prepare("INSERT INTO room_receipts (session, seq, receipt) VALUES (?, ?, ?) ON CONFLICT DO NOTHING");
      for (const receipt of receipts) insert.run(sessionId, receipt.seq, JSON.stringify(receipt));
    });
  }

  roomReceipts(sessionId: string): WitnessReceipt[] {
    const rows = this.#db.prepare("SELECT receipt FROM room_receipts WHERE session = ? ORDER BY seq").all(sessionId) as Array<{ receipt: string }>;
    return rows.map((row) => JSON.parse(row.receipt) as WitnessReceipt);
  }

  /** A room session's bundle section; null for a session recorded outside a room. */
  roomWitness(sessionId: string): BundleWitness | null {
    const room = this.getRoomSession(sessionId);
    if (room === null) return null;
    return { format: "fledge.witness", v: 1, receipts: this.roomReceipts(sessionId), certificate: room.certificate };
  }

  /** Every service key set fetched while joining a room on this machine, newest first, one per origin. */
  knownRoomKeySets(): Array<{ origin: string; keySet: WitnessKeySet }> {
    const rows = this.#db
      .prepare("SELECT service_origin, key_set FROM room_sessions WHERE key_set IS NOT NULL ORDER BY created_at DESC")
      .all() as Array<{ service_origin: string; key_set: string }>;
    const seen = new Set<string>();
    const out: Array<{ origin: string; keySet: WitnessKeySet }> = [];
    for (const row of rows) {
      if (seen.has(row.service_origin)) continue;
      seen.add(row.service_origin);
      out.push({ origin: row.service_origin, keySet: JSON.parse(row.key_set) as WitnessKeySet });
    }
    return out;
  }

  getSnapshotEntry(sessionId: string, kind: SnapshotKind, path: string): SnapshotEntry | null {
    const row = this.#db
      .prepare("SELECT hash, size, content FROM snapshots WHERE session = ? AND kind = ? AND path = ?")
      .get(sessionId, kind, path) as { hash: string; size: number; content: Uint8Array | null } | undefined;
    return row ?? null;
  }
}
