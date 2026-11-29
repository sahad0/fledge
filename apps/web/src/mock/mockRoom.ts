// A scripted live interview room for mock mode, so the room screens can be built and reviewed
// without a rooms service. It walks through the real phases on timers: joining, the waiting room,
// admission, a consent request that changes when someone joins, the live room with a question, a
// snippet, file views and roster changes, and the end with a certificate. Dev controls drop the
// connection or end the room for any reason.
import type {
  ApiErrorCode,
  CompanyVerification,
  ConsentDescriptor,
  EventData,
  EventType,
  Participant,
  ReportTrust,
  RoomEndView,
  RoomFileViewView,
  RoomJoinRequest,
  RoomPhase,
  RoomQuestionView,
  RoomRosterChangeView,
  RoomSnippetView,
  RoomTimerView,
  RoomView,
  RosterEntry,
} from "@fledge/core";

import { ApiError } from "../api/errors.ts";
import { normalizeJoinCode } from "../lib/room.ts";

/** What the room needs from the rest of the mock: a session to record into. */
export interface MockRoomHost {
  /** Creates the interview's session with its workspace; returns its id and folder. */
  startSession(descriptor: ConsentDescriptor): { id: string; workspaceRoot: string };
  append(sessionId: string, type: EventType, data: EventData): { seq: number; ts: string };
  lastSeq(sessionId: string): number;
  endSession(sessionId: string, reason: string): void;
  onEvent(listener: (sessionId: string) => void): () => void;
}

/** Milliseconds between the script's steps. Tests shorten nothing; they use fake timers. */
export const MOCK_ROOM_SCRIPT = {
  connect: 500,
  admit: 2500,
  descriptor: 500,
  someoneJoinsDuringConsent: 8000,
  verificationChanges: 4000,
  start: 800,
  question: 3000,
  snippet: 7000,
  fileList: 11000,
  fileRead: 12000,
  secretFile: 13000,
  colleagueJoins: 16000,
  observerLeaves: 30000,
  reconnect: 6000,
  certificate: 1500,
} as const;

export const MOCK_ROOM_CODES = {
  missing: "FLG-000-000",
  denied: "FLG-DEN-1ED",
  refused: "FLG-REF-VSE",
  /** The company verified by hand by the service's operator, no domain. */
  manual: "FLG-MAN-0A1",
  /** Verified by hand, with the domain the operator checked. */
  manualDomain: "FLG-MAN-D0M",
  /** Nobody has verified the company. */
  unverified: "FLG-NEW-C0D",
  /** A DNS-verified company through a service whose keys this copy of Fledge has built in. */
  pinned: "FLG-P1N-NED",
  /** The verification changes while the consent sheet is open (DNS, then unverified). */
  verificationChanges: "FLG-VER-CHG",
} as const;

/** Every other code: a DNS-verified company through a service this copy of Fledge does not know. */
type CompanyCase = "dns" | "manual" | "manualDomain" | "unverified" | "changes";

const VERIFIED_AT = "2026-10-15T12:00:00.000Z";
const verificationFor = (company: CompanyCase, version: number): CompanyVerification => {
  switch (company) {
    case "manual":
      return { status: "verified", method: "manual", domain: null, verifiedAt: VERIFIED_AT };
    case "manualDomain":
      return { status: "verified", method: "manual", domain: "acme-robotics.com", verifiedAt: VERIFIED_AT };
    case "unverified":
      return { status: "unverified" };
    case "changes":
      return version > 1 ? { status: "unverified" } : { status: "verified", method: "dns", domain: "acme-robotics.com", verifiedAt: VERIFIED_AT };
    case "dns":
      return { status: "verified", method: "dns", domain: "acme-robotics.com", verifiedAt: VERIFIED_AT };
  }
};

const SERVICE_NAME = "Fledge Rooms (sample)";
const HASH = (n: number) => n.toString(16).padStart(2, "0").repeat(32);

const fail = (code: ApiErrorCode, message: string, status: number): never => {
  throw new ApiError(code, message, status);
};

const now = () => new Date().toISOString();
const person = (id: string, role: Participant["role"], displayName: string): Participant => ({ id, role, displayName });

const DANA = person("p_dana", "interviewer", "Dana Okafor");
const LEE = person("p_lee", "observer", "Lee Park");
const PRIYA = person("p_priya", "interviewer", "Priya Shah-Lindqvist");

export const MOCK_QUESTION =
  "Before you change the rounding: can you walk me through why refunds over 100 come out a penny short? I'd like to hear how you would confirm the cause before fixing it, and whether the same bug could affect partial refunds.";
export const MOCK_SNIPPET = "// A quick check you could add to the tests\nassert.equal(refund(100.05, 0.5), 50.03);\nassert.equal(refund(0.1 + 0.2, 1), 0.3);";

type Listener = (view: RoomView) => void;

export class MockRoom {
  readonly #host: MockRoomHost;
  readonly #listeners = new Set<Listener>();
  readonly #timers = new Set<ReturnType<typeof setTimeout>>();
  #unsubscribe: (() => void) | null = null;

  #phase: RoomPhase = "idle";
  #origin = "";
  #displayName = "";
  #variant: "normal" | "denied" | "refused" = "normal";
  #company: CompanyCase = "dns";
  #pinned = false;
  #self: Participant = person("p_you", "candidate", "You");
  #descriptor: ConsentDescriptor | null = null;
  #descriptorVersion = 0;
  #consentReceivedAt = now();
  #roster: { version: number; participants: RosterEntry[] } | null = null;
  #acknowledged: number | null = null;
  #rosterChanges: RoomRosterChangeView[] = [];
  #timer: RoomTimerView | null = null;
  #questions: RoomQuestionView[] = [];
  #snippets: RoomSnippetView[] = [];
  #fileViews: RoomFileViewView[] = [];
  #pause: { since: string; fromSeq: number } | null = null;
  #pauses = 0;
  #connection: RoomView["connection"] = { status: "none", attempt: 0, nextAttemptAt: null, lastCloseCode: null };
  #disconnects = 0;
  #session: { id: string; workspaceRoot: string } | null = null;
  #sentThrough: number | null = null;
  #ended: RoomEndView | null = null;
  #certificate: NonNullable<RoomView["witness"]>["certificate"] = null;
  #lastError: RoomView["lastError"] = null;
  #rooms = new Set<string>();
  #trust = new Map<string, ReportTrust>();

  constructor(host: MockRoomHost) {
    this.#host = host;
  }

  // Reading -----------------------------------------------------------------------------------

  subscribe(listener: Listener): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** The report trust the mock gives a session recorded in a mock room; null for any other. */
  trustFor(sessionId: string): ReportTrust | null {
    return this.#trust.get(sessionId) ?? null;
  }

  view(): RoomView {
    const base = {
      defaultService: null,
      updatedAt: now(),
    };
    if (this.#phase === "idle") {
      return {
        ...base,
        phase: "idle",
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
      };
    }
    const joined = this.#phase !== "joining";
    const lastSeq = this.#session === null ? null : this.#host.lastSeq(this.#session.id);
    const live = this.#phase === "live" || this.#phase === "paused";
    const refused = this.#variant === "refused";
    const consent =
      this.#descriptor === null
        ? null
        : {
            descriptor: this.#descriptor,
            descriptorHash: HASH(this.#descriptorVersion),
            receivedAt: this.#consentReceivedAt,
            refused: refused ? REFUSAL : null,
            warnings: refused || this.#pinned ? [] : [UNKNOWN_KEYS(this.#origin)],
          };
    return {
      ...base,
      phase: this.#phase,
      service: { origin: this.#origin, name: this.#descriptor === null ? null : SERVICE_NAME, keysPinned: this.#pinned, keysProblem: null },
      interviewId: joined ? "iv_sample" : null,
      participantId: joined ? this.#self.id : null,
      displayName: this.#displayName,
      company: joined ? { name: "Acme Robotics Ltd" } : null,
      serviceState: this.#phase === "waiting" || this.#phase === "consent" ? "waiting" : live ? (this.#phase === "paused" ? "paused" : "live") : this.#ended !== null ? "ended" : null,
      consent,
      roster: this.#roster === null ? null : { version: this.#roster.version, participants: this.#roster.participants.map((entry) => ({ ...entry })), acknowledgedVersion: this.#acknowledged },
      rosterChanges: [...this.#rosterChanges],
      timer: this.#timer,
      questions: [...this.#questions],
      snippets: [...this.#snippets],
      fileViews: [...this.#fileViews],
      pause: this.#pause === null || lastSeq === null ? null : { since: this.#pause.since, eventsWhilePaused: Math.max(0, lastSeq - this.#pause.fromSeq) },
      connection: { ...this.#connection },
      witness:
        this.#session === null
          ? null
          : {
              sessionId: this.#session.id,
              lastSeq,
              sentThroughSeq: this.#sentThrough,
              receiptsThroughSeq: this.#sentThrough,
              contentPending: this.#pause === null || lastSeq === null ? 0 : Math.max(0, lastSeq - this.#pause.fromSeq),
              certificate: this.#certificate,
            },
      session: this.#session,
      ended: this.#ended,
      lastError: this.#lastError,
    };
  }

  // Actions -----------------------------------------------------------------------------------

  async join(request: RoomJoinRequest): Promise<RoomView> {
    if (this.#phase !== "idle" && this.#phase !== "ended") fail("room_busy", "You are already in an interview room. Leave it first.", 409);
    const code = normalizeJoinCode(request.code);
    if (!code.ok) fail("room_code_malformed", `That is not a join code (${code.reason}). Codes look like FLG-7K2-QXM.`, 400);
    const service = request.service ?? null;
    if (service === null) fail("room_service_missing", "No rooms service is set. Give one with the join, or start Fledge with FLEDGE_ROOM_SERVICE.", 400);
    const origin = service!.trim().replace(/\/+$/, "");
    if (!/^https:\/\/[^/\s]+$/.test(origin) && !/^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(origin)) {
      fail("room_service_invalid", "A rooms service is an https:// address with no path, or http:// on localhost, 127.0.0.1 or [::1].", 400);
    }
    await wait(300);
    if (origin.includes("offline")) fail("room_service_error", `Could not reach the rooms service at ${origin}: fetch failed`, 502);
    if (code.ok && code.code === MOCK_ROOM_CODES.missing) fail("room_code_invalid", "That code does not work. Check it with the person who sent it.", 404);
    this.#reset();
    this.#variant = code.ok && code.code === MOCK_ROOM_CODES.denied ? "denied" : code.ok && code.code === MOCK_ROOM_CODES.refused ? "refused" : "normal";
    const typed = code.ok ? code.code : "";
    this.#company =
      typed === MOCK_ROOM_CODES.manual
        ? "manual"
        : typed === MOCK_ROOM_CODES.manualDomain
          ? "manualDomain"
          : typed === MOCK_ROOM_CODES.unverified
            ? "unverified"
            : typed === MOCK_ROOM_CODES.verificationChanges
              ? "changes"
              : "dns";
    this.#pinned = typed === MOCK_ROOM_CODES.pinned;
    this.#origin = origin;
    this.#displayName = request.displayName;
    this.#self = person("p_you", "candidate", request.displayName);
    this.#phase = "connecting";
    this.#connection = { status: "connecting", attempt: 0, nextAttemptAt: null, lastCloseCode: null };
    this.#after(MOCK_ROOM_SCRIPT.connect, () => {
      this.#phase = "waiting";
      this.#connection = { status: "open", attempt: 0, nextAttemptAt: null, lastCloseCode: null };
      this.#changed();
      this.#after(MOCK_ROOM_SCRIPT.admit, () => this.#admit());
    });
    this.#changed();
    return this.view();
  }

  async consent(descriptorHash: string): Promise<RoomView> {
    await wait(150);
    if (this.#phase !== "consent" || this.#descriptor === null) fail("room_wrong_phase", `Cannot consent while the room is ${this.#phase}.`, 409);
    if (this.#variant === "refused") fail("room_consent_refused", REFUSAL, 409);
    if (descriptorHash !== HASH(this.#descriptorVersion)) fail("room_consent_mismatch", "The room sent a newer consent descriptor. Read it again before agreeing.", 409);
    this.#clearTimers();
    this.#phase = "starting";
    this.#changed();
    this.#after(MOCK_ROOM_SCRIPT.start, () => this.#goLive());
    return this.view();
  }

  async decline(): Promise<RoomView> {
    await wait(150);
    if (this.#phase !== "consent") fail("room_wrong_phase", `Cannot decline while the room is ${this.#phase}.`, 409);
    this.#finish({ reason: "declined", by: null, at: now(), message: "You declined. Nothing was shared and the room has ended." });
    return this.view();
  }

  async pause(): Promise<RoomView> {
    await wait(150);
    const session = this.#session;
    if (this.#phase !== "live" || session === null) fail("room_wrong_phase", `Cannot pause while the room is ${this.#phase}.`, 409);
    const event = this.#host.append(session!.id, "room.paused", {});
    this.#sentThrough = event.seq;
    this.#pause = { since: event.ts, fromSeq: event.seq };
    this.#pauses += 1;
    this.#phase = "paused";
    this.#changed();
    return this.view();
  }

  async resume(): Promise<RoomView> {
    await wait(150);
    const session = this.#session;
    if (this.#phase !== "paused" || session === null || this.#pause === null) fail("room_wrong_phase", `Cannot resume while the room is ${this.#phase}.`, 409);
    const pausedMs = Date.now() - Date.parse(this.#pause!.since);
    const eventsWhilePaused = Math.max(0, this.#host.lastSeq(session!.id) - this.#pause!.fromSeq);
    this.#pause = null;
    this.#phase = "live";
    this.#host.append(session!.id, "room.resumed", { pausedMs, eventsWhilePaused });
    this.#changed();
    return this.view();
  }

  async leave(): Promise<RoomView> {
    await wait(150);
    if (this.#phase === "idle" || this.#phase === "ended") fail("room_wrong_phase", `Cannot leave while the room is ${this.#phase}.`, 409);
    if (this.#phase === "ending") return this.view();
    if (this.#session === null) {
      const waiting = this.#phase === "waiting" || this.#phase === "connecting" || this.#phase === "joining";
      this.#finish({
        reason: waiting ? "left_waiting" : "candidate_left",
        by: null,
        at: now(),
        message: waiting ? "You left the waiting room." : "You left before consenting. Nothing was shared and the room has ended.",
      });
      return this.view();
    }
    this.#endLive({ reason: "candidate_left", by: this.#self, at: now(), message: "You left the interview." });
    return this.view();
  }

  async dismiss(): Promise<RoomView> {
    await wait(100);
    if (this.#phase === "idle") return this.view();
    if (this.#phase !== "ended" && this.#phase !== "ending") fail("room_wrong_phase", `Cannot dismiss while the room is ${this.#phase}.`, 409);
    this.#reset();
    this.#changed();
    return this.view();
  }

  // Dev controls ------------------------------------------------------------------------------

  /** The connection drops; Fledge keeps recording and reconnects after a few seconds. */
  dropConnection(): void {
    if (this.#phase === "idle" || this.#phase === "ended") return;
    this.#disconnects += 1;
    this.#connection = { status: "reconnecting", attempt: 1, nextAttemptAt: new Date(Date.now() + MOCK_ROOM_SCRIPT.reconnect).toISOString(), lastCloseCode: 1006 };
    this.#lastError = { code: "connection", message: "Nothing heard from the room; reconnecting.", at: now() };
    this.#changed();
    this.#after(MOCK_ROOM_SCRIPT.reconnect, () => {
      this.#connection = { status: "open", attempt: 0, nextAttemptAt: null, lastCloseCode: 1006 };
      if (this.#session !== null && this.#pause === null) this.#sentThrough = this.#host.lastSeq(this.#session.id);
      this.#changed();
    });
  }

  /** The room ends from the other side, for any reason the screens must handle. */
  endFromRoom(reason: RoomEndView["reason"]): void {
    if (this.#phase === "idle" || this.#phase === "ended") return;
    const messages: Record<RoomEndView["reason"], string> = {
      interviewer_ended: `${DANA.displayName} ended the interview.`,
      candidate_left: "You left the interview.",
      expired: "The interview reached its expiry time.",
      service_ended: "The rooms service ended the interview.",
      denied: "You were not admitted.",
      declined: "You declined. Nothing was shared and the room has ended.",
      left_waiting: "You left the waiting room.",
      stopped: "The witness stopped (fork): it holds a different event from the one in this log. Your session is kept on this machine.",
      lost: "The room no longer accepts this connection.",
    };
    const ended: RoomEndView = { reason, by: reason === "interviewer_ended" ? DANA : null, at: now(), message: messages[reason] };
    const fromService = reason === "interviewer_ended" || reason === "expired" || reason === "service_ended" || reason === "candidate_left";
    if (this.#session !== null && fromService) {
      this.#endLive(ended);
      return;
    }
    this.#finish(ended);
  }

  /** Someone else joins the live room. */
  addColleague(): void {
    this.#rosterChange("joined", PRIYA);
  }

  // Script ------------------------------------------------------------------------------------

  #admit(): void {
    if (this.#phase !== "waiting") return;
    if (this.#variant === "denied") {
      this.#finish({ reason: "denied", by: null, at: now(), message: "You were not admitted: the interview slot was given to another candidate." });
      return;
    }
    this.#phase = "consent";
    this.#roster = { version: 1, participants: [{ ...this.#self, connected: true }, { ...DANA, connected: true }] };
    this.#changed();
    this.#after(MOCK_ROOM_SCRIPT.descriptor, () => {
      this.#issueDescriptor([this.#self, DANA]);
      if (this.#variant === "normal" && this.#company === "changes") {
        // The service's statement about the company changes while the sheet is open.
        this.#after(MOCK_ROOM_SCRIPT.verificationChanges, () => {
          if (this.#phase === "consent") this.#issueDescriptor([this.#self, DANA]);
        });
      } else if (this.#variant === "normal" && this.#company === "dns" && !this.#pinned) {
        // Rooms that show one company state hold still, so the sheet can be read and compared.
        this.#after(MOCK_ROOM_SCRIPT.someoneJoinsDuringConsent, () => {
          if (this.#phase !== "consent") return;
          this.#roster = { version: 2, participants: [...(this.#roster?.participants ?? []), { ...LEE, connected: true }] };
          this.#issueDescriptor([this.#self, DANA, LEE]);
        });
      }
    });
  }

  #issueDescriptor(participants: Participant[]): void {
    this.#descriptorVersion += 1;
    this.#consentReceivedAt = now();
    this.#descriptor = {
      v: 1,
      kind: "fledge.consent",
      interviewId: "iv_sample",
      service: { name: SERVICE_NAME, origin: this.#origin.replace(/^http:/, "https:"), witnessKeyIds: ["5a1e0c3d9b7f2e41"] },
      company: { name: "Acme Robotics Ltd", verification: verificationFor(this.#company, this.#descriptorVersion) },
      participants,
      shared: { events: true, workspaceFiles: true },
      retentionDays: 30,
      task: {
        title: "Fix the refund rounding bug",
        summary: "Refunds over 100 are off by a penny. Find out why and fix it, with a test that would have caught it.",
        timeLimitMinutes: 45,
      },
      agentPolicy: { summary: "Any coding agent you would use at work. Say which one you use.", allowed: null },
      issuedAt: now(),
    };
    this.#changed();
  }

  #goLive(): void {
    if (this.#phase !== "starting" || this.#descriptor === null) return;
    const session = this.#host.startSession(this.#descriptor);
    this.#session = session;
    this.#rooms.add(session.id);
    this.#host.append(session.id, "room.joined", {
      interviewId: "iv_sample",
      service: SERVICE_NAME,
      participantId: this.#self.id,
      consentHash: HASH(this.#descriptorVersion),
      consent: this.#descriptor as unknown as EventData,
    });
    this.#sentThrough = this.#host.lastSeq(session.id);
    this.#phase = "live";
    this.#acknowledged = this.#roster?.version ?? null;
    this.#unsubscribe = this.#host.onEvent((id) => {
      if (id !== this.#session?.id) return;
      if (this.#pause === null && this.#connection.status === "open" && this.#phase !== "ended") this.#sentThrough = this.#host.lastSeq(id);
      this.#changed();
    });
    const endsAt = new Date(Date.now() + 45 * 60_000).toISOString();
    this.#timer = { endsAt, from: DANA, sentAt: now() };
    this.#host.append(session.id, "room.timer", { messageId: "m_timer", from: DANA, endsAt });
    this.#changed();

    const S = MOCK_ROOM_SCRIPT;
    this.#after(S.question, () => this.#drop("question"));
    this.#after(S.snippet, () => this.#drop("snippet"));
    this.#after(S.fileList, () => this.#fileView(null, "ok"));
    this.#after(S.fileRead, () => this.#fileView("src/refunds.js", "ok"));
    this.#after(S.secretFile, () => this.#fileView(".env", "secret"));
    this.#after(S.colleagueJoins, () => this.#rosterChange("joined", PRIYA));
    this.#after(S.observerLeaves, () => this.#rosterChange("left", LEE));
  }

  #drop(kind: "question" | "snippet"): void {
    const session = this.#session;
    if (session === null || (this.#phase !== "live" && this.#phase !== "paused")) return;
    const messageId = `m_${kind}_${this.#questions.length + this.#snippets.length + 1}`;
    if (kind === "question") {
      const event = this.#host.append(session.id, "room.question", { messageId, from: DANA, text: MOCK_QUESTION });
      this.#questions.push({ messageId, from: DANA, text: MOCK_QUESTION, sentAt: event.ts, seq: event.seq });
    } else {
      const event = this.#host.append(session.id, "room.snippet", { messageId, from: DANA, text: MOCK_SNIPPET, language: "js" });
      this.#snippets.push({ messageId, from: DANA, text: MOCK_SNIPPET, language: "js", sentAt: event.ts, seq: event.seq });
    }
    this.#changed();
  }

  #fileView(path: string | null, status: string): void {
    const session = this.#session;
    if (session === null || (this.#phase !== "live" && this.#phase !== "paused")) return;
    const answered = this.#phase === "paused" ? "paused" : status;
    const event = this.#host.append(session.id, "room.file_viewed", { view: path === null ? "tree" : "file", path, by: DANA, status: answered });
    this.#fileViews.push({ view: path === null ? "tree" : "file", path, by: DANA, status: answered, at: event.ts, seq: event.seq });
    this.#changed();
  }

  #rosterChange(change: "joined" | "left", who: Participant): void {
    const session = this.#session;
    if (session === null || this.#roster === null || (this.#phase !== "live" && this.#phase !== "paused")) return;
    const present = this.#roster.participants.some((entry) => entry.id === who.id);
    if ((change === "joined") === present) return;
    const version = this.#roster.version + 1;
    this.#roster = {
      version,
      participants: change === "joined" ? [...this.#roster.participants, { ...who, connected: true }] : this.#roster.participants.filter((entry) => entry.id !== who.id),
    };
    const event = this.#host.append(session.id, "room.participant", { change, participant: who, rosterVersion: version });
    this.#rosterChanges.push({ change, participant: who, rosterVersion: version, at: event.ts });
    this.#acknowledged = version;
    this.#changed();
  }

  #endLive(ended: RoomEndView): void {
    const session = this.#session!;
    this.#clearTimers();
    this.#phase = "ending";
    this.#ended = ended;
    this.#host.append(session.id, "room.ended", { reason: ended.reason, by: ended.by });
    this.#host.endSession(session.id, "room_ended");
    this.#changed();
    this.#after(MOCK_ROOM_SCRIPT.certificate, () => {
      const lastSeq = this.#host.lastSeq(session.id);
      this.#sentThrough = lastSeq;
      this.#pause = null;
      this.#certificate = { status: "complete", eventCount: lastSeq + 1, issuedAt: now() };
      this.#trust.set(session.id, this.#roomTrust(lastSeq));
      this.#phase = "ended";
      this.#ended = { ...ended, message: `${ended.message} The witness certified ${lastSeq + 1} events.` };
      this.#connection = { ...this.#connection, status: "closed" };
      this.#changed();
    });
  }

  #roomTrust(lastSeq: number): ReportTrust {
    const caveats: string[] = [];
    if (this.#pauses > 0) {
      caveats.push(
        `Live sharing was paused ${this.#pauses === 1 ? "1 time" : `${this.#pauses} times`} for 1 min 12 s in all. The witness still received the hash of each of the 4 events recorded meanwhile, but interviewers did not see them live.`,
      );
    }
    if (this.#disconnects > 0) {
      caveats.push(
        "2 events reached the witness more than 30 s after it was recorded (up to 41 s), for example after the candidate was offline. Their content could have been prepared before the witness saw it.",
        `The candidate's connection to the room dropped ${this.#disconnects === 1 ? "1 time" : `${this.#disconnects} times`}.`,
      );
    }
    caveats.push("1 closing event after the room ended (such as the session end) were not witnessed.");
    return {
      level: "witnessed-unknown-service",
      reasons: [
        `Signed by a rooms service this copy of Fledge does not know: ${this.#origin}, calling itself "${SERVICE_NAME}". Its keys are not built into Fledge; they were fetched from that service.`,
        `The signatures show only that whoever runs that service received events 0 to ${lastSeq - 1} when the receipts say and that none changed since. Anyone can run such a service, the candidate included, so this is no stronger than a self-recorded log unless you know and trust who runs it.`,
      ],
      caveats,
      failure: null,
      signedBy: { service: SERVICE_NAME, pinned: false, origin: this.#origin },
    };
  }

  #finish(ended: RoomEndView): void {
    this.#clearTimers();
    this.#phase = "ended";
    this.#ended = ended;
    this.#connection = { ...this.#connection, status: "closed" };
    this.#changed();
  }

  #reset(): void {
    this.#clearTimers();
    this.#unsubscribe?.();
    this.#unsubscribe = null;
    this.#phase = "idle";
    this.#descriptor = null;
    this.#descriptorVersion = 0;
    this.#roster = null;
    this.#acknowledged = null;
    this.#rosterChanges = [];
    this.#timer = null;
    this.#questions = [];
    this.#snippets = [];
    this.#fileViews = [];
    this.#pause = null;
    this.#pauses = 0;
    this.#disconnects = 0;
    this.#connection = { status: "none", attempt: 0, nextAttemptAt: null, lastCloseCode: null };
    this.#session = null;
    this.#sentThrough = null;
    this.#ended = null;
    this.#certificate = null;
    this.#lastError = null;
  }

  #after(ms: number, step: () => void): void {
    const timer = setTimeout(() => {
      this.#timers.delete(timer);
      step();
    }, ms);
    this.#timers.add(timer);
  }

  #clearTimers(): void {
    for (const timer of this.#timers) clearTimeout(timer);
    this.#timers.clear();
  }

  #changed(): void {
    const view = this.view();
    for (const listener of this.#listeners) listener(view);
  }
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const REFUSAL =
  "Fledge would have to change this descriptor to record it (task.summary: it looks like a secret or a path on this machine), so the log could not show what you agreed to. Ask the interviewer to change it.";

const UNKNOWN_KEYS = (origin: string) =>
  `This copy of Fledge does not know ${SERVICE_NAME}'s witness keys. Its signatures will be checked with keys fetched from ${origin}, and your report will say the log was signed by a service Fledge does not know.`;
