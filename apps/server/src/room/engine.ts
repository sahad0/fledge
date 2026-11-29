// The candidate's side of a live interview room (docs/room-protocol.md): join with a code, wait,
// show the consent descriptor, and on consent start a fresh Fledge session and stream its log to
// the rooms service, which witnesses it. One room at a time.
//
// Invariants:
// - Nothing about rooms contacts any host until the user starts a join, and then only the service
//   they chose.
// - Nothing from the session leaves the machine before the user consents: there is no session
//   before consent, and events flow only after `consent.give`.
// - No message from the service acts on the machine. The engine accepts only the 15 candidate
//   inbound types; snippets are shown, never applied; file requests are answered under 9.2 and
//   each one is recorded in the log.
import { EventEmitter } from "node:events";

import {
  canonicalJson,
  checkDescriptorSanitizing,
  descriptorOriginMatches,
  eventInput,
  hashConsent,
  normalizeJoinCode,
  parseRoomMessage,
  parseServiceOrigin,
  PINNED_WITNESS_KEYS,
  ROOM_LIMITS,
  ROOM_PROTOCOL_VERSION,
  ROOM_WS_PROTOCOL,
  rosterChanges,
  utf8Length,
  type CandidateInbound,
  type CandidateOutbound,
  type ConsentDescriptor,
  type EndReason,
  type EventDataByType,
  type EventInput,
  type FledgeEvent,
  type JoinResponse,
  type Json,
  type Participant,
  type RoomConsentView,
  type RoomEndView,
  type RoomFileViewView,
  type RoomJoinRequest,
  type RoomPhase,
  type RoomQuestionView,
  type RoomRosterChangeView,
  type RoomSnippetView,
  type RoomState,
  type RoomTimerView,
  type RoomView,
  type RosterEntry,
  type SessionDetail,
  type CreateSessionRequest,
  type WitnessCertificate,
  type WitnessKeySet,
  type WitnessReceipt,
} from "@fledge/core";
import WebSocket from "ws";

import { ApiError } from "../errors.ts";
import type { Store } from "../store.ts";
import { fetchKeySet, postJoin, type Fetch } from "./client.ts";
import { listSharedFiles, readSharedFile, type FileReadAnswer } from "./files.ts";
import { createInterviewWorkspace, plannedInterviewFolder } from "./workspace.ts";

/** What the engine needs from the rest of the server. */
export interface RoomHost {
  readonly store: Store;
  readonly practiceDir: string;
  readonly version: string;
  createSession(request: CreateSessionRequest): Promise<SessionDetail>;
  /** Final ground-truth pass, kills terminals, appends `session.end` with this reason. */
  endSession(id: string, reason: string): Promise<SessionDetail>;
  /** Ground-truth pass only, so work done before the end is recorded before `room.ended`. */
  reconcile(id: string): Promise<unknown>;
}

export interface RoomEngineOptions {
  readonly fetch?: Fetch;
  /** Waits between reconnection attempts; the last repeats. Spec 6.5: 1, 2, 4, 8, 16, then 30 s. */
  readonly backoffMs?: ReadonlyArray<number>;
  /** ± this fraction of random jitter on each wait. */
  readonly jitter?: number;
  /** Silence after which the connection counts as dead (spec 6.4: 45 s). */
  readonly deadAfterMs?: number;
  /** Events sent without a receipt for this long: the connection is presumed broken and reopened. */
  readonly receiptTimeoutMs?: number;
  readonly tickMs?: number;
}

const DEFAULT_BACKOFF = [1_000, 2_000, 4_000, 8_000, 16_000, 30_000];
/** Close codes after which the app does not reconnect (spec 6.5). */
const NO_RECONNECT = new Set([4401, 4403, 4404, 4410, 4422]);
/** Frame size the WebSocket layer accepts at all; the parser then applies the 256 KiB rule. */
const SOCKET_MAX_PAYLOAD = 1024 * 1024;
/** Reconnections tried to deliver a decline or a waiting-room leave before giving up. */
const FAREWELL_ATTEMPTS = 6;
/** How long to wait for the service to answer a decline or a waiting-room leave before closing. */
const FAREWELL_WAIT_MS = 10_000;
const ENVELOPE_SLACK = 512;

type Body<T extends CandidateInbound["type"]> = Extract<CandidateInbound, { type: T }>["body"];

interface Room {
  readonly origin: string;
  readonly displayName: string;
  keySet: WitnessKeySet | null;
  keysProblem: string | null;
  join: JoinResponse | null;
  phase: RoomPhase;
  serviceName: string | null;
  serviceState: RoomState | null;
  consent: RoomConsentView | null;
  roster: { version: number; participants: RosterEntry[] } | null;
  acknowledgedVersion: number | null;
  /** The participants the candidate last agreed to or acknowledged; changes are measured from here. */
  acknowledged: Participant[] | null;
  rosterChanges: RoomRosterChangeView[];
  timer: RoomTimerView | null;
  questions: RoomQuestionView[];
  snippets: RoomSnippetView[];
  fileViews: RoomFileViewView[];
  connection: { status: "none" | "connecting" | "open" | "reconnecting" | "closed"; attempt: number; nextAttemptAt: string | null; lastCloseCode: number | null };
  session: { id: string; workspaceRoot: string; consentHash: string } | null;
  /** The service has the room bound to our session (welcome said so, or a receipt or roster came). */
  consentConfirmed: boolean;
  /** This connection may stream: welcome processed (or consent just given on it). */
  synced: boolean;
  /** Next seq to send on this connection. */
  cursor: number;
  /** Receipts held for seqs 0 to receiptNext - 1. */
  receiptNext: number;
  /** Every receipt received, as canonical JSON by seq (a receipt never changes). */
  receipts: Map<number, string>;
  lastReceiptProgress: number;
  /**
   * Seqs the service has only as a digest. Their content is owed until a `receipts` reply to the
   * `events` message carrying it arrives (matched by `re`); until then it is sent again on every
   * new connection, on resume or at the end. Sending alone never settles it.
   */
  digestOnly: Set<number>;
  /** On this connection: `events` message id -> owed seqs whose content it carried. */
  contentSent: Map<string, number[]>;
  /** On this connection: owed seqs whose content is sent and not yet confirmed. */
  contentInFlight: Set<number>;
  /** The connection (generation) `leave` was last sent on; it is sent again on a new one until the room has ended. */
  leaveSentOn: number | null;
  /** A decline or waiting-room leave the service has not yet confirmed (by ending the room or closing normally). */
  farewell: { type: "consent.decline" | "leave"; body: { reason: string | null } } | null;
  /** The candidate's choice. */
  paused: boolean;
  /** Seq of the `room.paused` event that began the current pause. */
  pausedSeq: number | null;
  pausedAt: number | null;
  /** What the service believes, on this connection. */
  servicePaused: boolean;
  /** The room has ended (either side): everything goes as content, then `session.final`. */
  ending: boolean;
  leavePending: boolean;
  finalSent: boolean;
  certificate: WitnessCertificate | null;
  ended: RoomEndView | null;
  lastError: { code: string; message: string; at: string } | null;
}

const now = () => new Date().toISOString();

export class RoomEngine extends EventEmitter<{ change: [RoomView] }> {
  readonly #host: RoomHost;
  readonly #defaultService: string | null;
  readonly #fetch: Fetch;
  readonly #backoff: ReadonlyArray<number>;
  readonly #jitter: number;
  readonly #deadAfterMs: number;
  readonly #receiptTimeoutMs: number;
  #room: Room | null = null;
  #socket: WebSocket | null = null;
  #generation = 0;
  #messageId = 0;
  #lastHeard = 0;
  #reconnectTimer: NodeJS.Timeout | null = null;
  #ticker: NodeJS.Timeout;
  #queue: Promise<unknown> = Promise.resolve();
  #emitScheduled = false;
  #closed = false;

  constructor(host: RoomHost, defaultService: string | null, options: RoomEngineOptions = {}) {
    super();
    this.setMaxListeners(0);
    this.#host = host;
    this.#defaultService = defaultService;
    this.#fetch = options.fetch ?? fetch;
    this.#backoff = options.backoffMs ?? DEFAULT_BACKOFF;
    this.#jitter = options.jitter ?? 0.2;
    this.#deadAfterMs = options.deadAfterMs ?? ROOM_LIMITS.deadAfterSeconds * 1000;
    this.#receiptTimeoutMs = options.receiptTimeoutMs ?? 60_000;
    this.#ticker = setInterval(() => this.#tick(), options.tickMs ?? 1_000);
    this.#ticker.unref();
    host.store.on("event", (event) => this.#onEvent(event));
  }

  // Public actions ---------------------------------------------------------------------------

  view(): RoomView {
    return buildView(this.#room, this.#host.store, this.#defaultService);
  }

  /** The session the active room records into, if any; it cannot be ended or deleted behind the room's back. */
  get activeSessionId(): string | null {
    const room = this.#room;
    return room !== null && room.phase !== "ended" ? (room.session?.id ?? null) : null;
  }

  async join(request: RoomJoinRequest): Promise<RoomView> {
    if (this.#room !== null && this.#room.phase !== "ended") {
      throw new ApiError(409, "room_busy", "You are already in an interview room. Leave it first.");
    }
    const code = normalizeJoinCode(request.code);
    if (!code.ok) throw new ApiError(400, "room_code_malformed", `That is not a join code (${code.reason}). Codes look like FLG-7K2-QXM.`);
    const named = request.service ?? this.#defaultService;
    if (named === null) {
      throw new ApiError(400, "room_service_missing", "No rooms service is set. Give one with the join, or start Fledge with FLEDGE_ROOM_SERVICE.");
    }
    const origin = parseServiceOrigin(named);
    if (origin === null) {
      throw new ApiError(400, "room_service_invalid", "A rooms service is an https:// address with no path, or http:// on localhost, 127.0.0.1 or [::1].");
    }
    this.#closeSocket(1000);
    const room = newRoom(origin, request.displayName);
    this.#room = room;
    this.#changed();
    try {
      const [joined, keys] = await Promise.all([
        postJoin(this.#fetch, origin, { code: code.code, displayName: request.displayName, client: { name: "fledge", version: this.#host.version } }),
        fetchKeySet(this.#fetch, origin),
      ]);
      if (this.#room !== room) throw new ApiError(409, "room_busy", "Another join replaced this one.");
      room.join = joined;
      room.keySet = keys.keySet;
      room.keysProblem = keys.problem;
      room.phase = "connecting";
    } catch (error) {
      if (this.#room === room) this.#room = null;
      this.#changed();
      throw error;
    }
    this.#connect();
    this.#changed();
    return this.view();
  }

  consent(descriptorHash: string): Promise<RoomView> {
    return this.#serial(() => this.#consent(descriptorHash));
  }

  decline(reason: string | null): Promise<RoomView> {
    return this.#serial(async () => {
      const room = this.#requireRoom();
      if (room.phase !== "consent") throw wrongPhase(room.phase, "decline");
      this.#sayFarewell(room, "consent.decline", reason, { reason: "declined", by: null, at: now(), message: "You declined. Nothing was shared and the room has ended." });
      return this.view();
    });
  }

  pause(): Promise<RoomView> {
    return this.#serial(async () => {
      const room = this.#requireRoom();
      if (room.phase !== "live" || room.session === null) throw wrongPhase(room.phase, "pause");
      const [event] = this.#append(room, [this.#input(room, "room.paused", {})]);
      room.paused = true;
      room.pausedSeq = event?.seq ?? null;
      room.pausedAt = Date.now();
      room.phase = "paused";
      this.#flush();
      this.#changed();
      return this.view();
    });
  }

  resume(): Promise<RoomView> {
    return this.#serial(async () => {
      const room = this.#requireRoom();
      if (room.phase !== "paused" || room.session === null) throw wrongPhase(room.phase, "resume");
      const pausedMs = Date.now() - (room.pausedAt ?? Date.now());
      const eventsWhilePaused = Math.max(0, this.#lastSeq(room) - (room.pausedSeq ?? this.#lastSeq(room)));
      room.paused = false;
      room.phase = "live";
      // share.resume and the backlog go first (flush), then room.resumed itself.
      this.#flush();
      this.#append(room, [this.#input(room, "room.resumed", { pausedMs, eventsWhilePaused })]);
      room.pausedSeq = null;
      room.pausedAt = null;
      this.#changed();
      return this.view();
    });
  }

  /** Leaves the waiting room, or ends the interview for everyone (`candidate_left`). */
  leave(reason: string | null): Promise<RoomView> {
    return this.#serial(async () => {
      const room = this.#requireRoom();
      if (room.phase === "ended" || room.phase === "idle") throw wrongPhase(room.phase, "leave");
      if (room.phase === "ending") return this.view();
      if (room.session === null) {
        const waiting = room.phase === "waiting" || room.phase === "connecting" || room.phase === "joining";
        this.#sayFarewell(room, "leave", reason, {
          reason: waiting ? "left_waiting" : "candidate_left",
          by: null,
          at: now(),
          message: waiting ? "You left the waiting room." : "You left before consenting. Nothing was shared and the room has ended.",
        });
        return this.view();
      }
      if (room.phase === "starting") throw wrongPhase(room.phase, "leave");
      room.leavePending = true;
      this.#sendLeaveIfDue();
      await this.#endLocally(room, "candidate_left", this.#self(room));
      return this.view();
    });
  }

  /** Clears a finished room, or stops waiting for a certificate that has not come. */
  dismiss(): Promise<RoomView> {
    return this.#serial(async () => {
      const room = this.#room;
      if (room === null) return this.view();
      if (room.phase !== "ended" && room.phase !== "ending") throw wrongPhase(room.phase, "dismiss");
      this.#closeSocket(1000);
      this.#room = null;
      this.#changed();
      return this.view();
    });
  }

  /** The user deleted sessions: forget a room recording into one of them. */
  forgetSessions(ids: ReadonlyArray<string>): void {
    const room = this.#room;
    if (room?.session !== null && room?.session !== undefined && ids.includes(room.session.id)) {
      if (room.phase !== "ended") this.#send("leave", { reason: "The candidate deleted the session." });
      this.#closeSocket(1000);
      this.#room = null;
      this.#changed();
    }
  }

  /** The candidate ended the room's session from the session screen: that is leaving the room. */
  async endingSession(id: string): Promise<boolean> {
    const room = this.#room;
    if (room?.session?.id !== id || room.ending || room.phase === "ended") return false;
    await this.leave("The candidate ended the session.");
    return true;
  }

  close(): void {
    this.#closed = true;
    clearInterval(this.#ticker);
    if (this.#reconnectTimer !== null) clearTimeout(this.#reconnectTimer);
    this.#closeSocket(1001);
  }

  // Consent ----------------------------------------------------------------------------------

  async #consent(descriptorHash: string): Promise<RoomView> {
    const room = this.#requireRoom();
    if (room.phase !== "consent" || room.consent === null || room.consent.descriptor === null || room.join === null) {
      throw wrongPhase(room.phase, "consent");
    }
    if (room.consent.refused !== null) throw new ApiError(409, "room_consent_refused", room.consent.refused);
    if (descriptorHash !== room.consent.descriptorHash) {
      throw new ApiError(409, "room_consent_mismatch", "The room sent a newer consent descriptor. Read it again before agreeing.");
    }
    const descriptor = room.consent.descriptor;
    const store = this.#host.store;
    const folder = plannedInterviewFolder(this.#host.practiceDir, descriptor, new Date());
    const sanitizing = checkDescriptorSanitizing(descriptor, { workspaceRoot: folder, home: store.scrubHome });
    if (!sanitizing.ok) {
      room.consent = { ...room.consent, refused: sanitizingRefusal(sanitizing.changed) };
      this.#changed();
      throw new ApiError(409, "room_consent_refused", room.consent.refused!);
    }
    room.phase = "starting";
    this.#changed();

    let session: SessionDetail;
    try {
      const workspaceRoot = await createInterviewWorkspace(this.#host.practiceDir, folder, descriptor);
      session = await this.#host.createSession({ workspaceRoot, title: `${descriptor.company.name}: ${descriptor.task.title}`.slice(0, 200) });
    } catch (error) {
      room.phase = "consent";
      this.#error(room, "workspace", `Fledge could not set up the interview workspace: ${(error as Error).message}`);
      this.#changed();
      throw error;
    }
    store.createRoomSession({
      session: session.id,
      interviewId: room.join.interviewId,
      serviceOrigin: room.origin,
      serviceName: descriptor.service.name,
      keySet: room.keySet,
      createdAt: now(),
    });
    room.session = { id: session.id, workspaceRoot: session.workspaceRoot, consentHash: descriptorHash };
    // seq 0 is session.start; seq 1 records the consent. Nothing is sent yet.
    const [joined] = this.#append(room, [
      this.#input(room, "room.joined", {
        interviewId: room.join.interviewId,
        service: descriptor.service.name,
        participantId: room.join.participantId,
        consentHash: descriptorHash,
        consent: descriptor as unknown as Json,
      }),
    ]);
    if (joined === undefined || joined.seq !== 1 || canonicalJson(joined.data.consent ?? null) !== canonicalJson(descriptor)) {
      // Should not happen (the descriptor passed the sanitising check). Nothing has been sent.
      this.#stop(room, "Fledge could not record the consent descriptor exactly as it was hashed, so it shared nothing.");
      return this.view();
    }
    room.acknowledged = descriptor.participants.map(participantOnly);
    room.phase = "live";
    room.cursor = 0;
    if (this.#socketOpen()) {
      this.#send("consent.give", { descriptorHash, session: session.id });
      room.synced = true;
      this.#flush();
    }
    this.#changed();
    return this.view();
  }

  /** Checks a descriptor before it is shown. Returns why consent is impossible, or null. */
  async #reviewDescriptor(room: Room, descriptor: ConsentDescriptor, sentHash: string): Promise<{ refused: string | null; hash: string; warnings: string[] }> {
    const hash = await hashConsent(descriptor);
    const warnings: string[] = [];
    let refused: string | null = null;
    const join = room.join!;
    if (hash !== sentHash) refused = "The descriptor does not match the hash the service sent with it, so Fledge cannot tell what you would agree to.";
    else if (descriptor.interviewId !== join.interviewId) refused = "The descriptor names a different interview from the one you joined.";
    else if (!descriptorOriginMatches(descriptor.service.origin, room.origin)) {
      refused = `The descriptor says the service is ${descriptor.service.origin}, but you joined through ${room.origin}.`;
    } else if (!descriptor.participants.some((p) => p.id === join.participantId && p.role === "candidate")) {
      refused = "The descriptor does not list you as the candidate.";
    } else {
      const check = checkDescriptorSanitizing(descriptor, {
        workspaceRoot: plannedInterviewFolder(this.#host.practiceDir, descriptor, new Date()),
        home: this.#host.store.scrubHome,
      });
      if (!check.ok) refused = sanitizingRefusal(check.changed);
    }
    const pinned = new Set(PINNED_WITNESS_KEYS.map((key) => key.keyId));
    if (!descriptor.service.witnessKeyIds.every((id) => pinned.has(id))) {
      warnings.push(
        `This copy of Fledge does not know ${descriptor.service.name}'s witness keys. Its signatures will be checked with keys fetched from ${room.origin}, and your report will say the log was signed by a service Fledge does not know.`,
      );
    }
    const published = new Set((room.keySet?.keys ?? []).map((key) => key.keyId));
    if (room.keySet === null) warnings.push(`The service's witness keys could not be fetched: ${room.keysProblem ?? "unknown reason"}.`);
    else if (!descriptor.service.witnessKeyIds.every((id) => published.has(id))) {
      warnings.push("The service says it will sign with keys it has not published, so its signatures may not verify.");
    }
    return { refused, hash, warnings };
  }

  // Connection -------------------------------------------------------------------------------

  #connect(): void {
    const room = this.#room;
    if (room === null || room.join === null || this.#closed) return;
    const generation = ++this.#generation;
    room.connection = { ...room.connection, status: room.connection.attempt > 0 ? "reconnecting" : "connecting", nextAttemptAt: null };
    room.synced = false;
    room.finalSent = false;
    // Nothing sent on an earlier connection counts as delivered unless the service confirmed it.
    room.contentSent.clear();
    room.contentInFlight.clear();
    const socket = new WebSocket(room.join.wsUrl, ROOM_WS_PROTOCOL, { handshakeTimeout: 15_000, maxPayload: SOCKET_MAX_PAYLOAD });
    this.#socket = socket;
    socket.on("open", () => {
      if (generation !== this.#generation) return;
      this.#lastHeard = Date.now();
      room.connection = { ...room.connection, status: "open" };
      // The token goes only here, never in a URL (spec 5.6).
      this.#send("hello", { protocol: ROOM_PROTOCOL_VERSION, role: "candidate", token: room.join!.token, client: { name: "fledge", version: this.#host.version } });
      this.#changed();
    });
    socket.on("message", (data, isBinary) => {
      if (generation !== this.#generation) return;
      this.#lastHeard = Date.now();
      if (isBinary) {
        this.#send("error", { code: "bad_message", message: "Binary frames are not part of the protocol.", fatal: true, retryAfterMs: null, seq: null });
        socket.close(4400);
        return;
      }
      const text = String(data);
      void this.#serial(() => this.#receive(text)).catch((error) => {
        console.error(error);
        this.#error(room, "internal", `Fledge failed on a room message: ${(error as Error).message}`);
      });
    });
    socket.on("error", (error) => {
      if (generation !== this.#generation) return;
      this.#error(room, "connection", error.message);
    });
    socket.on("close", (code) => {
      if (generation !== this.#generation) return;
      this.#socket = null;
      room.synced = false;
      room.connection = { ...room.connection, lastCloseCode: code };
      if (room.farewell !== null && !this.#closed && room.phase === "ended") {
        // A decline or a waiting-room leave the service may not have heard. A normal close or a
        // refusal means it did (or that nothing more can be said); a broken connection means ask again.
        if (code === 1000 || NO_RECONNECT.has(code) || room.connection.attempt >= FAREWELL_ATTEMPTS) {
          room.farewell = null;
          room.connection = { ...room.connection, status: "closed" };
        } else {
          this.#scheduleReconnect(room);
        }
      } else if (room.phase === "ended" || this.#closed) {
        room.connection = { ...room.connection, status: "closed" };
      } else if (NO_RECONNECT.has(code)) {
        room.connection = { ...room.connection, status: "closed" };
        this.#finishAfterRefusal(room, code);
      } else {
        this.#scheduleReconnect(room);
      }
      this.#changed();
    });
  }

  #scheduleReconnect(room: Room): void {
    const step = this.#backoff[Math.min(room.connection.attempt, this.#backoff.length - 1)] ?? 30_000;
    const wait = Math.max(0, Math.round(step * (1 + this.#jitter * (2 * Math.random() - 1))));
    room.connection = { ...room.connection, status: "reconnecting", attempt: room.connection.attempt + 1, nextAttemptAt: new Date(Date.now() + wait).toISOString() };
    if (this.#reconnectTimer !== null) clearTimeout(this.#reconnectTimer);
    this.#reconnectTimer = setTimeout(() => {
      this.#reconnectTimer = null;
      if (this.#room === room && (room.phase !== "ended" || room.farewell !== null)) this.#connect();
    }, wait);
    this.#reconnectTimer.unref();
  }

  /** The service closed with a code that means "do not come back". */
  #finishAfterRefusal(room: Room, code: number): void {
    if (room.phase === "ending" && room.session !== null) {
      room.phase = "ended";
      room.ended = {
        reason: room.ended?.reason ?? "lost",
        by: null,
        at: now(),
        message: `The room closed the connection (${code}) before the certificate arrived. Your session is kept; its report will count as self-recorded.`,
      };
      return;
    }
    if (room.ended !== null) return;
    const message =
      code === 4403
        ? "You were not admitted to this interview."
        : code === 4422
          ? "Witnessing stopped. Your session is kept on this machine."
          : code === 4410
            ? "The interview has ended."
            : "The room no longer accepts this connection.";
    room.phase = "ended";
    room.ended = { reason: code === 4403 ? "denied" : code === 4422 ? "stopped" : "lost", by: null, at: now(), message };
  }

  #socketOpen(): boolean {
    return this.#socket !== null && this.#socket.readyState === WebSocket.OPEN;
  }

  #closeSocket(code: number): void {
    if (this.#reconnectTimer !== null) {
      clearTimeout(this.#reconnectTimer);
      this.#reconnectTimer = null;
    }
    const socket = this.#socket;
    this.#socket = null;
    this.#generation += 1;
    if (socket !== null) {
      try {
        socket.close(code);
      } catch {
        socket.terminate();
      }
    }
  }

  /** Sends one message; returns its id, or null when there is no open connection. */
  #send(type: CandidateOutbound["type"], body: unknown): string | null {
    if (!this.#socketOpen()) return null;
    const id = `c${++this.#messageId}`;
    this.#socket!.send(JSON.stringify({ v: ROOM_PROTOCOL_VERSION, type, id, body }));
    return id;
  }

  #tick(): void {
    const room = this.#room;
    if (room === null || !this.#socketOpen()) return;
    const quiet = Date.now() - this.#lastHeard;
    const waitingForReceipts = room.synced && room.cursor > room.receiptNext && Date.now() - room.lastReceiptProgress > this.#receiptTimeoutMs;
    if (quiet > this.#deadAfterMs || waitingForReceipts) {
      this.#error(room, "connection", quiet > this.#deadAfterMs ? "Nothing heard from the room; reconnecting." : "Receipts stopped arriving; reconnecting.");
      this.#socket!.terminate();
    }
  }

  // Inbound ----------------------------------------------------------------------------------

  async #receive(text: string): Promise<void> {
    const room = this.#room;
    if (room === null) return;
    const parsed = parseRoomMessage("toCandidate", text);
    if (!parsed.ok) {
      // Refused, never acted on. Reserved and unknown types are ignored; the rest closes.
      const fatal = parsed.code === "bad_message" || parsed.code === "too_large";
      this.#send("error", { code: parsed.code, message: `Refused: ${parsed.detail}`.slice(0, 500), fatal, retryAfterMs: null, seq: null });
      this.#error(room, parsed.code, `The room sent a message Fledge refused (${parsed.code}: ${parsed.detail}).`);
      if (parsed.code === "bad_message" && peekType(text) === "consent.request" && room.session === null && room.phase !== "ended") {
        room.phase = "consent";
        room.consent = {
          descriptor: null,
          descriptorHash: null,
          receivedAt: now(),
          refused: "The room asked for consent with a descriptor this version of Fledge cannot read, so it cannot show it to you. You can only leave.",
          warnings: [],
        };
        this.#changed();
        return;
      }
      if (fatal) this.#socket?.close(parsed.code === "too_large" ? 4413 : 4400);
      this.#changed();
      return;
    }
    const message = parsed.message;
    switch (message.type) {
      case "ping":
        this.#send("pong", { serverTime: message.body.serverTime, clientTime: now() });
        return;
      case "welcome":
        return this.#onWelcome(room, message.body);
      case "error":
        return this.#onError(room, message.body);
      case "roster":
        return this.#onRoster(room, message.body);
      case "state":
        room.serviceState = message.body.state;
        if (message.body.state === "ended") room.leavePending = false;
        if (room.session !== null && (message.body.state === "live" || message.body.state === "paused")) room.consentConfirmed = true;
        this.#changed();
        return;
      case "admission":
        return this.#onAdmission(room, message.body);
      case "consent.request":
        return this.#onConsentRequest(room, message.body);
      case "receipts":
        return this.#onReceipts(room, message.body.receipts, message.re ?? null);
      case "question":
      case "snippet":
      case "timer":
        return this.#onDrop(room, message);
      case "files.list":
      case "files.read":
        return this.#onFiles(room, message);
      case "room.ended":
        return this.#onRoomEnded(room, message.body);
      case "certificate":
        return this.#onCertificate(room, message.body.certificate);
    }
  }

  #onWelcome(room: Room, body: Body<"welcome">): void {
    const join = room.join!;
    room.connection = { ...room.connection, status: "open", attempt: 0, nextAttemptAt: null };
    room.serviceState = body.state;
    if (room.farewell !== null) {
      // Reconnected only to say a decline or leave again, unless the room already took it.
      if (body.state === "ended") this.#farewellDone(room);
      else this.#send(room.farewell.type, room.farewell.body);
      return;
    }
    if (room.phase === "ended") return;
    if (body.participantId !== join.participantId || body.interviewId !== join.interviewId || body.role !== "candidate") {
      this.#error(room, "welcome", "The room welcomed someone other than this candidate.");
      this.#closeSocket(1000);
      this.#finish(room, { reason: "lost", by: null, at: now(), message: "The room answered for a different participant, so Fledge disconnected." });
      return;
    }
    if (body.roster.participants.length > 0) room.roster = { version: body.roster.version, participants: [...body.roster.participants] };
    if (room.phase === "connecting") room.phase = "waiting";
    room.servicePaused = body.state === "paused";
    const witness = body.witness;
    if (room.session === null || witness === null) {
      this.#changed();
      return;
    }
    if (witness.session === null) {
      // The service never bound our consent: give it again, then stream from the start.
      this.#send("consent.give", { descriptorHash: room.session.consentHash, session: room.session.id });
      room.cursor = 0;
      room.digestOnly.clear();
    } else if (witness.session !== room.session.id) {
      this.#stop(room, "The room is bound to a different session from the one on this machine.");
      return;
    } else {
      room.consentConfirmed = true;
      if (witness.broken) {
        this.#stop(room, "The witness has stopped witnessing this interview.");
        return;
      }
      const head = witness.nextSeq === 0 ? null : this.#event(room, witness.nextSeq - 1);
      if (witness.nextSeq > 0 && (head === null || head.hash !== witness.headHash)) {
        this.#stop(room, `The witness holds a different event ${witness.nextSeq - 1} from the one in this log. This should never happen; nothing more is shared.`);
        return;
      }
      room.cursor = witness.nextSeq;
      // Digests the service never witnessed are sent again from the cursor; those it did still
      // owe their content, whatever was sent on the lost connection.
      for (const seq of room.digestOnly) if (seq >= witness.nextSeq) room.digestOnly.delete(seq);
      if (room.receiptNext < witness.nextSeq) this.#send("receipts.request", { fromSeq: room.receiptNext });
    }
    room.synced = true;
    room.lastReceiptProgress = Date.now();
    this.#sendLeaveIfDue();
    this.#flush();
    this.#changed();
  }

  #onError(room: Room, body: Body<"error">): void {
    this.#error(room, body.code, body.message);
    switch (body.code) {
      case "seq_gap":
        if (body.seq !== null && room.session !== null) {
          room.cursor = Math.min(room.cursor, body.seq);
          this.#flush();
        }
        break;
      case "fork":
      case "chain_broken":
      case "witness_broken":
        this.#stop(room, `The witness stopped (${body.code}): ${body.message}`);
        return;
      default:
        break;
    }
    this.#changed();
  }

  #onAdmission(room: Room, body: Body<"admission">): void {
    if (room.session !== null || room.phase === "ended") return;
    if (body.status === "waiting") room.phase = "waiting";
    else if (body.status === "admitted") {
      if (room.phase !== "consent") room.phase = "consent";
    } else {
      this.#finish(room, { reason: "denied", by: null, at: now(), message: body.reason === null ? "You were not admitted." : `You were not admitted: ${body.reason}` });
      return;
    }
    this.#changed();
  }

  async #onConsentRequest(room: Room, body: Body<"consent.request">): Promise<void> {
    if (room.phase === "ended" || room.ending) return;
    if (room.session !== null) {
      if (room.consentConfirmed) return; // the room already holds our consent; nothing to redo
      // Our consent did not reach the service before it changed the descriptor (someone joined or
      // left). Nothing was witnessed. End that session here and ask the candidate again.
      const old = room.session.id;
      room.session = null;
      room.synced = false;
      room.cursor = 0;
      room.receiptNext = 0;
      room.receipts.clear();
      room.acknowledged = null;
      await this.#host.endSession(old, "room_consent_superseded").catch(() => undefined);
      this.#error(room, "consent_superseded", "The room changed what it asked you to agree to before your consent reached it. Your earlier session was ended; read the new request.");
    }
    const review = await this.#reviewDescriptor(room, body.descriptor, body.descriptorHash);
    room.phase = "consent";
    room.serviceName = body.descriptor.service.name;
    room.roster = {
      version: room.roster?.version ?? 0,
      participants: body.descriptor.participants.map((p) => ({ ...p, connected: room.roster?.participants.find((r) => r.id === p.id)?.connected ?? true })),
    };
    room.consent = { descriptor: body.descriptor, descriptorHash: review.hash, receivedAt: now(), refused: review.refused, warnings: review.warnings };
    this.#changed();
  }

  #onRoster(room: Room, body: Body<"roster">): void {
    room.roster = { version: body.version, participants: [...body.participants] };
    if (room.session === null) {
      this.#changed();
      return;
    }
    room.consentConfirmed = true;
    const current = body.participants.map(participantOnly);
    const { joined, left } = rosterChanges(room.acknowledged ?? [], current);
    const at = now();
    const changes: RoomRosterChangeView[] = [
      ...joined.map((participant) => ({ change: "joined" as const, participant, rosterVersion: body.version, at })),
      ...left.map((participant) => ({ change: "left" as const, participant, rosterVersion: body.version, at })),
    ];
    // Recorded before the acknowledgement, so the log shows everyone the candidate accepted.
    if (changes.length > 0 && this.#sessionOpen(room)) {
      this.#append(
        room,
        changes.map((change) => this.#input(room, "room.participant", { change: change.change, participant: change.participant, rosterVersion: change.rosterVersion })),
      );
    }
    room.rosterChanges.push(...changes);
    room.acknowledged = current;
    room.acknowledgedVersion = body.version;
    this.#send("roster.ack", { version: body.version });
    this.#changed();
  }

  #onReceipts(room: Room, receipts: ReadonlyArray<WitnessReceipt>, re: string | null): void {
    const session = room.session;
    if (session === null) return;
    // The service's answer to an `events` message that carried owed content: that content has
    // arrived. Only this settles it; having sent it does not.
    const carried = re === null ? undefined : room.contentSent.get(re);
    if (carried !== undefined) {
      room.contentSent.delete(re!);
      const answered = new Set(receipts.map((receipt) => receipt.seq));
      for (const seq of carried) {
        room.contentInFlight.delete(seq);
        if (answered.has(seq)) room.digestOnly.delete(seq);
      }
    }
    const store = this.#host.store;
    const stored = room.receipts;
    const fresh: WitnessReceipt[] = [];
    for (const receipt of receipts) {
      if (receipt.session !== session.id || receipt.interviewId !== room.join!.interviewId) {
        this.#error(room, "receipt", `The witness sent a receipt for another session (seq ${receipt.seq}); ignored.`);
        continue;
      }
      const event = this.#event(room, receipt.seq);
      if (event === null) {
        this.#error(room, "receipt", `The witness sent a receipt for event ${receipt.seq}, which this log does not have; ignored.`);
        continue;
      }
      if (event.hash !== receipt.eventHash || event.prev !== receipt.prev) {
        this.#stop(room, `The witness signed for a different event ${receipt.seq} from the one in this log. Nothing more is shared.`);
        return;
      }
      const earlier = stored.get(receipt.seq);
      const canonical = canonicalJson(receipt);
      if (earlier !== undefined) {
        if (earlier !== canonical) {
          this.#stop(room, `The witness sent two different receipts for event ${receipt.seq}. Nothing more is shared.`);
          return;
        }
        continue;
      }
      stored.set(receipt.seq, canonical);
      fresh.push(receipt);
    }
    if (fresh.length > 0) store.addRoomReceipts(session.id, fresh);
    const before = room.receiptNext;
    while (stored.has(room.receiptNext)) room.receiptNext += 1;
    if (room.receiptNext > before) room.lastReceiptProgress = Date.now();
    room.consentConfirmed = true;
    this.#flush();
    this.#maybeFinished(room);
    this.#changed();
  }

  #onDrop(room: Room, message: Extract<CandidateInbound, { type: "question" | "snippet" | "timer" }>): void {
    if (room.session === null || !this.#sessionOpen(room)) {
      this.#error(room, "ignored", `The room sent a ${message.type} while nothing is being recorded; it was ignored.`);
      this.#changed();
      return;
    }
    const body = message.body;
    if (message.type === "question") {
      const [event] = this.#append(room, [this.#input(room, "room.question", { messageId: message.body.messageId, from: participantOnly(body.from), text: message.body.text })]);
      room.questions.push({ messageId: message.body.messageId, from: participantOnly(body.from), text: message.body.text, sentAt: message.body.sentAt, seq: event?.seq ?? null });
    } else if (message.type === "snippet") {
      // Shown with a copy button. Never written to a file, a terminal or the clipboard by Fledge.
      const { messageId, text, language, sentAt } = message.body;
      const [event] = this.#append(room, [this.#input(room, "room.snippet", { messageId, from: participantOnly(body.from), text, language })]);
      room.snippets.push({ messageId, from: participantOnly(body.from), text, language, sentAt, seq: event?.seq ?? null });
    } else {
      const { messageId, endsAt, sentAt } = message.body;
      this.#append(room, [this.#input(room, "room.timer", { messageId, from: participantOnly(body.from), endsAt })]);
      room.timer = { endsAt, from: participantOnly(body.from), sentAt };
    }
    this.#changed();
  }

  async #onFiles(room: Room, message: Extract<CandidateInbound, { type: "files.list" | "files.read" }>): Promise<void> {
    const { requestId } = message.body;
    const by = participantOnly(message.body.by);
    const path = message.type === "files.read" ? message.body.path : null;
    const descriptor = room.consent?.descriptor ?? null;
    const recording = room.session !== null && this.#sessionOpen(room);
    let status: FileReadAnswer["status"];
    let list: Awaited<ReturnType<typeof listSharedFiles>> | null = null;
    let read: FileReadAnswer | null = null;
    if (!recording || room.ending || descriptor === null || room.session === null) status = "disabled";
    else if (!descriptor.shared.workspaceFiles) status = "disabled";
    else if (room.paused) status = "paused";
    else if (message.type === "files.list") {
      list = await listSharedFiles(room.session.workspaceRoot);
      status = list.status;
    } else {
      read = await readSharedFile(room.session.workspaceRoot, path!);
      status = read.status;
    }
    // Recorded first, whatever the answer, so the log shows who looked at what and when.
    let seq: number | null = null;
    if (recording) {
      const [event] = this.#append(room, [this.#input(room, "room.file_viewed", { view: path === null ? "tree" : "file", path, by, status })]);
      seq = event?.seq ?? null;
      room.fileViews.push({ view: path === null ? "tree" : "file", path, by, status, at: now(), seq });
    }
    if (message.type === "files.list") {
      const ok = list !== null;
      this.#send("files.list.result", { requestId, status: ok ? "ok" : status, entries: list?.entries ?? [], truncated: list?.truncated ?? false });
    } else {
      this.#send("files.read.result", { requestId, path, status, size: read?.size ?? null, content: read?.status === "ok" ? read.content : null });
    }
    this.#changed();
  }

  async #onRoomEnded(room: Room, body: Body<"room.ended">): Promise<void> {
    if (room.session === null) {
      const reasons: Record<EndReason, string> = {
        interviewer_ended: "The interviewer ended the interview before it started. Nothing was shared.",
        candidate_left: "The room ended. Nothing was shared.",
        expired: "The interview expired before it started. Nothing was shared.",
        service_ended: "The interview was cancelled. Nothing was shared.",
      };
      if (room.farewell !== null) this.#farewellDone(room);
      else if (room.ended === null) this.#finish(room, { reason: body.reason, by: body.by, at: body.endedAt, message: reasons[body.reason] });
      else this.#closeSocket(1000);
      return;
    }
    room.serviceState = "ended";
    room.leavePending = false;
    if (!room.ending) await this.#endLocally(room, body.reason, body.by === null ? null : participantOnly(body.by), body.endedAt);
    this.#flush();
    this.#changed();
  }

  #onCertificate(room: Room, certificate: WitnessCertificate): void {
    const session = room.session;
    if (session === null || certificate.session !== session.id || certificate.interviewId !== room.join!.interviewId) {
      this.#error(room, "certificate", "The room sent a certificate for another session; ignored.");
      this.#changed();
      return;
    }
    room.certificate = certificate;
    this.#host.store.setRoomCertificate(session.id, certificate);
    if (room.receiptNext < certificate.eventCount) this.#send("receipts.request", { fromSeq: room.receiptNext });
    this.#maybeFinished(room);
    this.#changed();
  }

  // The end ----------------------------------------------------------------------------------

  /** Records the end in the log and closes the session; the rest of the log then goes as content. */
  async #endLocally(room: Room, reason: EndReason, by: Participant | null, endedAt = now()): Promise<void> {
    const session = room.session!;
    room.ending = true;
    room.phase = "ending";
    room.ended = { reason, by, at: endedAt, message: endMessage(reason, by) };
    this.#changed();
    if (this.#sessionOpen(room)) {
      await this.#host.reconcile(session.id).catch(() => undefined);
      if (this.#sessionOpen(room)) this.#append(room, [this.#input(room, "room.ended", { reason, by })]);
      await this.#host.endSession(session.id, "room_ended");
    }
    this.#flush();
  }

  #sendLeaveIfDue(): void {
    const room = this.#room;
    if (room === null || !room.leavePending || !room.synced) return;
    if (room.serviceState === "ended") {
      room.leavePending = false;
      return;
    }
    // Owed until the room has ended: once per connection, so a leave lost with a connection goes again.
    if (room.leaveSentOn === this.#generation) return;
    if (this.#send("leave", { reason: null }) !== null) room.leaveSentOn = this.#generation;
  }

  #maybeFinished(room: Room): void {
    const certificate = room.certificate;
    if (certificate === null || room.phase === "ended") return;
    if (room.receiptNext < certificate.eventCount) return;
    room.phase = "ended";
    const base = room.ended ?? { reason: certificate.endReason, by: null, at: certificate.endedAt, message: endMessage(certificate.endReason, null) };
    room.ended = {
      ...base,
      message:
        certificate.status === "complete"
          ? `${base.message} The witness certified ${certificate.eventCount} events.`
          : `${base.message} The witness stopped at event ${certificate.broken?.seq ?? "?"}, so the report will count as self-recorded.`,
    };
    this.#closeSocket(1000);
    room.connection = { ...room.connection, status: "closed" };
  }

  /** Witnessing cannot go on. Stop sharing, keep the local session as it is, tell the UI. */
  #stop(room: Room, message: string): void {
    this.#error(room, "stopped", message);
    room.phase = "ended";
    room.ended = { reason: "stopped", by: null, at: now(), message: `${message} Your session is kept on this machine.` };
    this.#closeSocket(1000);
    room.connection = { ...room.connection, status: "closed" };
    this.#changed();
  }

  /**
   * Ends the room here at once, but keeps the connection until the service confirms it heard
   * (it ends the room or closes normally). A connection lost first is reopened to say it again.
   */
  #sayFarewell(room: Room, type: "consent.decline" | "leave", reason: string | null, ended: RoomEndView): void {
    room.phase = "ended";
    room.ended = ended;
    if (room.join === null) {
      this.#finish(room, ended);
      return;
    }
    room.farewell = { type, body: { reason } };
    this.#send(type, room.farewell.body);
    const timer = setTimeout(() => {
      if (this.#room === room && room.farewell !== null && this.#socketOpen()) {
        room.farewell = null;
        this.#closeSocket(1000);
        room.connection = { ...room.connection, status: "closed" };
        this.#changed();
      }
    }, FAREWELL_WAIT_MS);
    timer.unref();
    this.#changed();
  }

  /** The service confirmed the farewell: stop. */
  #farewellDone(room: Room): void {
    room.farewell = null;
    this.#closeSocket(1000);
    room.connection = { ...room.connection, status: "closed" };
    this.#changed();
  }

  #finish(room: Room, ended: RoomEndView): void {
    room.phase = "ended";
    room.ended = ended;
    this.#closeSocket(1000);
    room.connection = { ...room.connection, status: "closed" };
    this.#changed();
  }

  // Streaming --------------------------------------------------------------------------------

  #onEvent(event: FledgeEvent): void {
    const room = this.#room;
    if (room?.session?.id !== event.session) return;
    this.#flush();
    this.#changed();
  }

  /**
   * Sends what is due, in seq order: content while live and after the end, digests for events
   * recorded while paused. Pausing and resuming are sent at the right point in the stream.
   * Honours the batch, frame and in-flight limits.
   */
  #flush(): void {
    const room = this.#room;
    if (room === null || room.session === null || !room.synced || !this.#socketOpen() || room.phase === "ended") return;
    const store = this.#host.store;
    const sessionId = room.session.id;

    if (!room.ending && !room.paused && room.servicePaused) {
      this.#send("share.resume", {});
      room.servicePaused = false;
    }
    if ((room.ending || (!room.paused && !room.servicePaused)) && room.digestOnly.size > 0) {
      // The paused backlog's content, now that sharing is back on or the room has ended. It stays
      // owed until the service answers the message that carried it (#onReceipts); on a new
      // connection it is sent again.
      const seqs = [...room.digestOnly].filter((seq) => !room.contentInFlight.has(seq)).sort((a, b) => a - b);
      const events = seqs.map((seq) => this.#event(room, seq)).filter((event): event is FledgeEvent => event !== null);
      for (const batch of batches(events)) {
        if (batch.length === 0) break;
        const id = this.#send("events", { events: batch });
        if (id === null) break;
        const carried = batch.map((event) => event.seq);
        room.contentSent.set(id, carried);
        for (const seq of carried) room.contentInFlight.add(seq);
      }
    }

    for (;;) {
      if (!room.ending && room.paused && !room.servicePaused && room.pausedSeq !== null && room.cursor > room.pausedSeq) {
        this.#send("share.pause", {});
        room.servicePaused = true;
      }
      const inFlight = room.cursor - room.receiptNext;
      const allowance = ROOM_LIMITS.inFlight - inFlight;
      if (allowance <= 0) break;
      const page = store.getEvents(sessionId, room.cursor - 1, Math.min(ROOM_LIMITS.batch, allowance)).events;
      if (page.length === 0) break;
      const digest = (event: FledgeEvent) => !room.ending && room.paused && room.pausedSeq !== null && event.seq > room.pausedSeq;
      const mode = digest(page[0]!);
      const run: FledgeEvent[] = [];
      for (const event of page) {
        if (digest(event) !== mode) break;
        run.push(event);
      }
      if (mode) {
        if (!room.servicePaused) break; // share.pause goes first, above
        const digests = run.map((event) => ({ seq: event.seq, prev: event.prev, hash: event.hash }));
        this.#send("digests", { digests });
        for (const event of run) room.digestOnly.add(event.seq);
        room.cursor = run.at(-1)!.seq + 1;
      } else {
        const [first] = batches(run);
        if (first === undefined) break;
        if (first.length === 0) {
          this.#stop(room, `Event ${run[0]!.seq} is too large to send in one message.`);
          return;
        }
        this.#send("events", { events: first });
        room.cursor = first.at(-1)!.seq + 1;
      }
      // Nothing was waiting for a receipt before this send: the wait starts now.
      if (inFlight === 0) room.lastReceiptProgress = Date.now();
    }

    // The log is complete and every event has gone: certify.
    if (room.ending && !room.finalSent && !this.#sessionOpen(room) && room.digestOnly.size === 0) {
      const last = store.getEvents(sessionId, room.cursor - 1, 1).events;
      const head = this.#event(room, room.cursor - 1);
      if (last.length === 0 && head !== null) {
        this.#send("session.final", { headSeq: head.seq, headHash: head.hash });
        room.finalSent = true;
      }
    }
  }

  // Helpers ----------------------------------------------------------------------------------

  #serial<T>(work: () => Promise<T>): Promise<T> {
    const next = this.#queue.then(work, work);
    this.#queue = next.catch(() => undefined);
    return next;
  }

  #requireRoom(): Room {
    if (this.#room === null) throw new ApiError(409, "room_wrong_phase", "You are not in an interview room.");
    return this.#room;
  }

  #self(room: Room): Participant {
    return { id: room.join!.participantId, role: "candidate", displayName: room.displayName };
  }

  #input<T extends keyof EventDataByType>(room: Room, type: T, data: EventDataByType[T]): EventInput {
    return eventInput(type, { session: room.session!.id, ts: now(), source: "room", provider: null, data });
  }

  #append(room: Room, inputs: EventInput[]): FledgeEvent[] {
    return this.#host.store.append(room.session!.id, inputs);
  }

  #sessionOpen(room: Room): boolean {
    return room.session !== null && this.#host.store.getSession(room.session.id)?.status === "recording";
  }

  #event(room: Room, seq: number): FledgeEvent | null {
    if (room.session === null || seq < 0) return null;
    return this.#host.store.getEvents(room.session.id, seq - 1, 1).events.find((event) => event.seq === seq) ?? null;
  }

  #lastSeq(room: Room): number {
    return room.session === null ? -1 : (this.#host.store.getSession(room.session.id)?.lastSeq ?? -1);
  }

  #error(room: Room, code: string, message: string): void {
    room.lastError = { code, message: message.slice(0, 500), at: now() };
  }

  #changed(): void {
    if (this.#emitScheduled) return;
    this.#emitScheduled = true;
    setImmediate(() => {
      this.#emitScheduled = false;
      this.emit("change", this.view());
    });
  }
}

// ----------------------------------------------------------------------------------------------

function newRoom(origin: string, displayName: string): Room {
  return {
    origin,
    displayName,
    keySet: null,
    keysProblem: null,
    join: null,
    phase: "joining",
    serviceName: null,
    serviceState: null,
    consent: null,
    roster: null,
    acknowledgedVersion: null,
    acknowledged: null,
    rosterChanges: [],
    timer: null,
    questions: [],
    snippets: [],
    fileViews: [],
    connection: { status: "none", attempt: 0, nextAttemptAt: null, lastCloseCode: null },
    session: null,
    consentConfirmed: false,
    synced: false,
    cursor: 0,
    receiptNext: 0,
    receipts: new Map(),
    lastReceiptProgress: Date.now(),
    digestOnly: new Set(),
    contentSent: new Map(),
    contentInFlight: new Set(),
    leaveSentOn: null,
    farewell: null,
    paused: false,
    pausedSeq: null,
    pausedAt: null,
    servicePaused: false,
    ending: false,
    leavePending: false,
    finalSent: false,
    certificate: null,
    ended: null,
    lastError: null,
  };
}

const participantOnly = (participant: Participant): Participant => ({ id: participant.id, role: participant.role, displayName: participant.displayName });

const wrongPhase = (phase: RoomPhase, action: string) => new ApiError(409, "room_wrong_phase", `Cannot ${action} while the room is ${phase}.`);

const sanitizingRefusal = (changed: ReadonlyArray<string>) =>
  `Fledge would have to change this descriptor to record it (${changed.join(", ")}: it looks like a secret or a path on this machine), so the log could not show what you agreed to. Ask the interviewer to change it.`;

function endMessage(reason: EndReason, by: Participant | null): string {
  switch (reason) {
    case "interviewer_ended":
      return `${by?.displayName ?? "The interviewer"} ended the interview.`;
    case "candidate_left":
      return "You left the interview.";
    case "expired":
      return "The interview reached its expiry time.";
    case "service_ended":
      return "The rooms service ended the interview.";
  }
}

function peekType(text: string): string | null {
  try {
    const value = JSON.parse(text) as { type?: unknown };
    return typeof value.type === "string" ? value.type : null;
  } catch {
    return null;
  }
}

/** Splits events into `events` messages: at most 256 each and within the 1 MiB frame limit. An empty batch means one event alone is too large. */
function batches(events: ReadonlyArray<FledgeEvent>): FledgeEvent[][] {
  const out: FledgeEvent[][] = [];
  let current: FledgeEvent[] = [];
  let bytes = ENVELOPE_SLACK;
  for (const event of events) {
    const size = utf8Length(JSON.stringify(event)) + 1;
    if (size + ENVELOPE_SLACK > ROOM_LIMITS.eventsMessageBytes) {
      if (current.length > 0) out.push(current);
      out.push([]);
      return out;
    }
    if (current.length === ROOM_LIMITS.batch || bytes + size > ROOM_LIMITS.eventsMessageBytes) {
      out.push(current);
      current = [];
      bytes = ENVELOPE_SLACK;
    }
    current.push(event);
    bytes += size;
  }
  if (current.length > 0) out.push(current);
  return out;
}

function buildView(room: Room | null, store: Store, defaultService: string | null): RoomView {
  const updatedAt = now();
  if (room === null) {
    return {
      phase: "idle",
      defaultService,
      service: null,
      interviewId: null,
      participantId: null,
      displayName: null,
      company: null,
      serviceState: null,
      consent: null,
      roster: null,
      rosterChanges: [],
      timer: null,
      questions: [],
      snippets: [],
      fileViews: [],
      pause: null,
      connection: { status: "none", attempt: 0, nextAttemptAt: null, lastCloseCode: null },
      witness: null,
      session: null,
      ended: null,
      lastError: null,
      updatedAt,
    };
  }
  const pinned = new Set(PINNED_WITNESS_KEYS.map((key) => key.keyId));
  const keyIds = room.consent?.descriptor?.service.witnessKeyIds ?? room.keySet?.keys.map((key) => key.keyId) ?? [];
  const session = room.session === null ? null : store.getSession(room.session.id);
  const lastSeq = session?.lastSeq ?? null;
  return {
    phase: room.phase,
    defaultService,
    service: { origin: room.origin, name: room.serviceName, keysPinned: keyIds.length > 0 && keyIds.every((id) => pinned.has(id)), keysProblem: room.keysProblem },
    interviewId: room.join?.interviewId ?? null,
    participantId: room.join?.participantId ?? null,
    displayName: room.displayName,
    company: room.join === null ? null : { name: room.join.preview.companyName },
    serviceState: room.serviceState,
    consent: room.consent,
    roster: room.roster === null ? null : { version: room.roster.version, participants: room.roster.participants, acknowledgedVersion: room.acknowledgedVersion },
    rosterChanges: [...room.rosterChanges],
    timer: room.timer,
    questions: [...room.questions],
    snippets: [...room.snippets],
    fileViews: [...room.fileViews],
    pause:
      room.paused && room.pausedAt !== null
        ? { since: new Date(room.pausedAt).toISOString(), eventsWhilePaused: Math.max(0, (lastSeq ?? 0) - (room.pausedSeq ?? lastSeq ?? 0)) }
        : null,
    connection: { ...room.connection },
    witness:
      room.session === null
        ? null
        : {
            sessionId: room.session.id,
            lastSeq,
            sentThroughSeq: room.cursor > 0 ? room.cursor - 1 : null,
            receiptsThroughSeq: room.receiptNext > 0 ? room.receiptNext - 1 : null,
            contentPending: room.digestOnly.size,
            certificate:
              room.certificate === null ? null : { status: room.certificate.status, eventCount: room.certificate.eventCount, issuedAt: room.certificate.issuedAt },
          },
    session: room.session === null ? null : { id: room.session.id, workspaceRoot: room.session.workspaceRoot },
    ended: room.ended,
    lastError: room.lastError,
    updatedAt,
  };
}
