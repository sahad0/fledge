// An in-memory rooms service for tests: one interview, the reference WitnessLedger for witnessing,
// and an interviewer driven by method calls. It follows docs/room-protocol.md and the behaviour of
// the Python service (fledge-cloud rooms/room.py) closely enough to run a whole interview in CI.
// It listens on 127.0.0.1 only.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

import {
  hashConsent,
  normalizeJoinCode,
  parseRoomMessage,
  ROOM_WS_PROTOCOL,
  WitnessLedger,
  type CandidateInbound,
  type CandidateOutbound,
  type CompanyVerification,
  type ConsentDescriptor,
  type EndReason,
  type FledgeEvent,
  type Participant,
  type WitnessCertificate,
  type WitnessPublicKey,
  type WitnessReceipt,
} from "@fledge/core";
import { WebSocketServer, type WebSocket } from "ws";

export interface FakeKey {
  readonly keyId: string;
  readonly seed: Uint8Array;
  readonly record: WitnessPublicKey;
}

export interface FakeRoomOptions {
  readonly code: string;
  readonly company: string;
  readonly signer: FakeKey;
  /** Builds the descriptor for the current roster; tests override fields through it. */
  readonly descriptor: (base: ConsentDescriptor) => ConsentDescriptor;
  readonly serviceName?: string;
  /** What the service says it checked about the company; a DNS-verified domain by default. */
  readonly verification?: CompanyVerification;
}

type Sent = { readonly type: string; readonly body: any };

export class FakeRoomService {
  readonly interviewId = "iv_fake1";
  readonly candidateId = "p_cand";
  readonly interviewer: Participant = { id: "p_int1", role: "interviewer", displayName: "Dana Okafor" };
  readonly token = "T".repeat(43);
  /** Every frame the candidate sent, in order, parsed. */
  readonly received: Sent[] = [];
  /** Event content the interviewers saw (the feed). */
  readonly feed: FledgeEvent[] = [];
  readonly fileResults: Sent[] = [];
  readonly joinRequests: unknown[] = [];
  readonly keyRequests: number[] = [];
  /** Added to the service's clock, to make a backlog arrive "late" without waiting. */
  clockSkewMs = 0;
  /** While true, the WebSocket upgrade is refused, so the candidate stays offline. */
  refuseConnections = false;
  /** Frames sent to the candidate verbatim (tests of refusal). */
  extraOnWelcome: string[] = [];
  /** Failures inside the fake itself; a test should find none. */
  readonly errors: string[] = [];
  /** When set, the first candidate frame it matches is lost with the connection (then it clears). */
  dropWhen: ((sent: Sent) => boolean) | null = null;
  /** Frames lost that way. */
  readonly dropped: Sent[] = [];
  #dead = new WeakSet<WebSocket>();
  /** The id of the candidate message being answered; receipts replies carry it as `re`, as the Python service does. */
  #re: string | undefined;
  #queue: Promise<void> = Promise.resolve();

  readonly #options: FakeRoomOptions;
  #server!: Server;
  #wss!: WebSocketServer;
  #socket: WebSocket | null = null;
  #id = 0;
  #requestId = 0;
  #state: "created" | "waiting" | "live" | "paused" | "ended" = "created";
  #admitted = false;
  #roster: Participant[] = [];
  #rosterVersion = 1;
  #descriptor: ConsentDescriptor | null = null;
  #descriptorHash: string | null = null;
  #ledger: WitnessLedger | null = null;
  #session: string | null = null;
  #endedAt: string | null = null;
  #endReason: EndReason | null = null;
  #endedBy: Participant | null = null;
  #certificate: WitnessCertificate | null = null;
  #waiters: Array<{ match: (sent: Sent) => boolean; resolve: (sent: Sent) => void }> = [];

  constructor(options: FakeRoomOptions) {
    this.#options = options;
  }

  get origin(): string {
    return `http://127.0.0.1:${(this.#server.address() as AddressInfo).port}`;
  }
  get state() {
    return this.#state;
  }
  get ledger(): WitnessLedger | null {
    return this.#ledger;
  }
  get certificate(): WitnessCertificate | null {
    return this.#certificate;
  }
  get descriptor(): ConsentDescriptor | null {
    return this.#descriptor;
  }
  get connected(): boolean {
    return this.#socket !== null;
  }
  now(): string {
    return new Date(Date.now() + this.clockSkewMs).toISOString();
  }

  async start(): Promise<this> {
    this.#server = createServer((req, res) => void this.#http(req, res));
    this.#wss = new WebSocketServer({ noServer: true, handleProtocols: (protocols) => (protocols.has(ROOM_WS_PROTOCOL) ? ROOM_WS_PROTOCOL : false) });
    this.#server.on("upgrade", (req, socket, head) => {
      if (this.refuseConnections || req.url !== "/v1/room") {
        socket.end("HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
        return;
      }
      this.#wss.handleUpgrade(req, socket, head, (ws) => this.#attach(ws));
    });
    await new Promise<void>((resolve) => this.#server.listen(0, "127.0.0.1", resolve));
    return this;
  }

  async close(): Promise<void> {
    for (const client of this.#wss.clients) client.terminate();
    this.#wss.close();
    this.#server.closeAllConnections();
    await new Promise<void>((resolve) => this.#server.close(() => resolve()));
  }

  // HTTP ----------------------------------------------------------------------------------------

  async #http(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const reply = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (req.method === "GET" && req.url === "/.well-known/fledge-witness-keys.json") {
      this.keyRequests.push(Date.now());
      reply(200, { format: "fledge.witness-keys", v: 1, service: this.#options.serviceName ?? "Fake Rooms", keys: [this.#options.signer.record] });
      return;
    }
    if (req.method === "POST" && req.url === "/v1/join") {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      this.joinRequests.push(body);
      const code = normalizeJoinCode(String(body.code));
      if (!code.ok) return reply(400, { error: { code: "code_malformed", message: "not a code", retryAfterMs: null } });
      if (code.code !== this.#options.code || this.#state === "ended") {
        return reply(404, { error: { code: "code_invalid", message: "That code does not work.", retryAfterMs: null } });
      }
      this.#roster = [{ id: this.candidateId, role: "candidate", displayName: body.displayName }];
      const port = (this.#server.address() as AddressInfo).port;
      return reply(200, {
        interviewId: this.interviewId,
        participantId: this.candidateId,
        token: this.token,
        tokenExpiresAt: "2099-01-01T00:00:00.000Z",
        wsUrl: `ws://127.0.0.1:${port}/v1/room`,
        preview: { companyName: this.#options.company },
      });
    }
    reply(404, { error: { code: "bad_request", message: "no route", retryAfterMs: null } });
  }

  // WebSocket -----------------------------------------------------------------------------------

  #attach(ws: WebSocket): void {
    this.#socket?.close(4409);
    this.#socket = ws;
    // One message at a time, in order, as the spec requires (6.6).
    ws.on("message", (data) => {
      this.#queue = this.#queue.then(() => this.#onFrame(ws, String(data))).catch((error) => {
        this.errors.push(String(error));
      });
    });
    ws.on("close", () => {
      if (this.#socket !== ws) return;
      this.#socket = null;
      if (this.#state !== "ended") this.#ledger?.disconnected(this.now());
    });
  }

  #frame(type: string, body: unknown, re?: string): string {
    return JSON.stringify({ v: 1, type, id: `s${++this.#id}`, ...(re === undefined ? {} : { re }), body });
  }

  /** Sends to the candidate; returns false when it is offline. */
  send(type: CandidateInbound["type"] | string, body: unknown, re?: string): boolean {
    if (this.#socket === null || this.#dead.has(this.#socket)) return false;
    this.#socket.send(this.#frame(type, body, re));
    return true;
  }

  #receipts(receipts: WitnessReceipt[]): void {
    this.send("receipts", { receipts }, this.#re);
  }

  sendRaw(text: string): void {
    this.#socket?.send(text);
  }

  #error(code: string, message: string, fatal: boolean, extra: { seq?: number | null } = {}) {
    this.send("error", { code, message, fatal, retryAfterMs: null, seq: extra.seq ?? null });
  }

  #rosterBody() {
    return { version: this.#rosterVersion, participants: this.#roster.map((p) => ({ ...p, connected: true })) };
  }

  async #issueDescriptor(): Promise<void> {
    const base: ConsentDescriptor = {
      v: 1,
      kind: "fledge.consent",
      interviewId: this.interviewId,
      service: { name: this.#options.serviceName ?? "Fake Rooms", origin: this.origin.replace("http://", "https://"), witnessKeyIds: [this.#options.signer.keyId] },
      company: {
        name: this.#options.company,
        verification: this.#options.verification ?? { status: "verified", method: "dns", domain: "acme-robotics.example", verifiedAt: "2026-10-15T12:00:00.000Z" },
      },
      participants: this.#roster,
      shared: { events: true, workspaceFiles: true },
      retentionDays: 30,
      task: { title: "Fix the refund rounding bug", summary: "Refunds over 100 are off by a penny. Fix it, with a test.", timeLimitMinutes: 45 },
      agentPolicy: { summary: "Any coding agent you would use at work.", allowed: null },
      issuedAt: this.now(),
    };
    this.#descriptor = this.#options.descriptor(base);
    this.#descriptorHash = await hashConsent(this.#descriptor);
  }

  async #onFrame(ws: WebSocket, text: string): Promise<void> {
    // A cut connection delivers nothing more, even frames already on their way.
    if (this.#dead.has(ws)) return;
    const parsed = parseRoomMessage("fromCandidate", text);
    if (!parsed.ok) throw new Error(`fake service refused a candidate frame: ${parsed.code} ${parsed.detail}`);
    const message = parsed.message as CandidateOutbound;
    const sent = { type: message.type, body: message.body as any };
    const cut = this.dropWhen;
    if (cut !== null && cut(sent)) {
      // The network fails just as this frame is on its way: it and everything after it is lost.
      this.dropWhen = null;
      this.dropped.push(sent);
      this.#dead.add(ws);
      ws.terminate();
      return;
    }
    this.received.push(sent);
    this.#re = message.id;
    for (const waiter of [...this.#waiters]) {
      if (waiter.match(sent)) {
        this.#waiters.splice(this.#waiters.indexOf(waiter), 1);
        waiter.resolve(sent);
      }
    }
    const now = this.now();
    switch (message.type) {
      case "hello": {
        if (message.body.token !== this.token) {
          this.#error("unauthorized", "bad token", true);
          ws.close(4401);
          return;
        }
        const ledger = this.#ledger;
        if (ledger !== null && this.#state !== "ended") ledger.reconnected(now);
        if (!this.#admitted && this.#state === "created") this.#state = "waiting";
        this.send("welcome", {
          interviewId: this.interviewId,
          participantId: this.candidateId,
          role: "candidate",
          state: this.#state,
          roster: this.#admitted ? this.#rosterBody() : { version: this.#rosterVersion, participants: [] },
          serverTime: now,
          heartbeatSeconds: 15,
          witness: {
            session: this.#session,
            nextSeq: ledger?.nextSeq ?? 0,
            headHash: ledger?.headHash ?? null,
            receiptHead: ledger?.receiptHead ?? null,
            broken: ledger?.isBroken ?? false,
          },
          consentHash: this.#session === null ? null : this.#descriptorHash,
        });
        this.send("ping", { serverTime: now });
        for (const extra of this.extraOnWelcome.splice(0)) this.sendRaw(extra);
        if (!this.#admitted) this.send("admission", { status: "waiting", reason: null });
        else if (this.#session === null && this.#state !== "ended") {
          this.send("admission", { status: "admitted", reason: null });
          this.send("consent.request", { descriptor: this.#descriptor, descriptorHash: this.#descriptorHash });
        } else if (this.#session !== null) {
          this.send("roster", this.#rosterBody());
        }
        if (this.#state === "ended") {
          this.send("room.ended", { reason: this.#endReason, by: this.#endedBy, endedAt: this.#endedAt });
          if (this.#certificate !== null) this.send("certificate", { certificate: this.#certificate });
        }
        return;
      }
      case "consent.give": {
        if (message.body.descriptorHash !== this.#descriptorHash) {
          this.#error("consent_mismatch", "not the current descriptor", false);
          this.send("consent.request", { descriptor: this.#descriptor, descriptorHash: this.#descriptorHash });
          return;
        }
        if (this.#ledger !== null) return;
        this.#session = message.body.session;
        this.#ledger = new WitnessLedger({ interviewId: this.interviewId, session: this.#session, service: this.#options.serviceName ?? "Fake Rooms", signer: this.#options.signer });
        for (const person of this.#roster) this.#ledger.participantJoined(person, now);
        this.#ledger.recordConsent(this.#descriptorHash, now);
        this.#state = "live";
        this.send("state", { state: "live", since: now, pausedSince: null });
        this.send("roster", this.#rosterBody());
        return;
      }
      case "consent.decline":
        this.#end("candidate_left", this.#roster[0] ?? null);
        return;
      case "events": {
        if (this.#ledger === null) return this.#error("consent_required", "Consent first.", false);
        if (this.#certificate !== null) return this.#error("room_ended", "certified", true);
        const receipts: WitnessReceipt[] = [];
        for (const event of message.body.events) {
          const outcome = await this.#ledger.acceptEvent(event, now, 0);
          if (outcome.kind === "witnessed" || outcome.kind === "duplicate" || outcome.kind === "content_verified") {
            receipts.push(outcome.receipt);
            // Interviewers see content unless paused; a paused backlog's content once it arrives.
            if ((outcome.kind === "witnessed" && this.#state !== "paused") || outcome.kind === "content_verified") this.feed.push(event);
            continue;
          }
          if (receipts.length > 0) this.#receipts(receipts.splice(0));
          if (outcome.kind === "gap") return this.#error("seq_gap", "gap", false, { seq: outcome.expectedSeq });
          if (outcome.kind === "fork" || outcome.kind === "chain_broken") return this.#error(outcome.kind, "witnessing stopped", true, { seq: outcome.seq });
          return this.#error(outcome.kind === "broken" ? "witness_broken" : "wrong_session", outcome.kind, outcome.kind === "broken");
        }
        if (receipts.length > 0) this.#receipts(receipts);
        return;
      }
      case "digests": {
        if (this.#ledger === null) return this.#error("consent_required", "Consent first.", false);
        if (this.#state !== "paused") return this.#error("forbidden", "digests only while paused", false);
        const receipts: WitnessReceipt[] = [];
        for (const digest of message.body.digests) {
          const outcome = await this.#ledger.acceptDigest(digest, now, 0);
          if (outcome.kind === "witnessed" || outcome.kind === "duplicate") receipts.push(outcome.receipt);
          else return this.#error(outcome.kind === "gap" ? "seq_gap" : "fork", outcome.kind, outcome.kind !== "gap");
        }
        this.#receipts(receipts);
        return;
      }
      case "receipts.request": {
        const receipts = this.#ledger?.receipts(message.body.fromSeq) ?? [];
        for (let index = 0; index < receipts.length; index += 256) this.#receipts(receipts.slice(index, index + 256));
        return;
      }
      case "share.pause":
        if (this.#state !== "live") return;
        this.#ledger!.pause(now);
        this.#state = "paused";
        this.send("state", { state: "paused", since: now, pausedSince: now });
        return;
      case "share.resume":
        if (this.#state !== "paused") return;
        this.#ledger!.resume(now);
        this.#state = "live";
        this.send("state", { state: "live", since: now, pausedSince: null });
        return;
      case "leave":
        if (!this.#admitted) {
          ws.close(1000);
          return;
        }
        this.#end("candidate_left", this.#roster[0] ?? null);
        return;
      case "session.final": {
        if (this.#state !== "ended" || this.#ledger === null) return this.#error("forbidden", "not ended", false);
        if (this.#certificate !== null) {
          this.send("certificate", { certificate: this.#certificate });
          return;
        }
        if (message.body.headSeq === this.#ledger.nextSeq - 1 && message.body.headHash === this.#ledger.headHash) {
          this.#certificate = await this.#ledger.certify({ endedAt: this.#endedAt!, endReason: this.#endReason!, issuedAt: now });
          this.send("certificate", { certificate: this.#certificate });
        }
        return;
      }
      case "files.list.result":
      case "files.read.result":
        this.fileResults.push(sent);
        return;
      default:
        return;
    }
  }

  #end(reason: EndReason, by: Participant | null): void {
    if (this.#state === "ended") return;
    this.#state = "ended";
    this.#endedAt = this.now();
    this.#endReason = reason;
    this.#endedBy = by;
    this.send("room.ended", { reason, by, endedAt: this.#endedAt });
  }

  // The interviewer -----------------------------------------------------------------------------

  async admit(): Promise<void> {
    this.#admitted = true;
    this.#roster = [...this.#roster, this.interviewer];
    this.#rosterVersion += 1;
    await this.#issueDescriptor();
    this.send("admission", { status: "admitted", reason: null });
    this.send("consent.request", { descriptor: this.#descriptor, descriptorHash: this.#descriptorHash });
  }

  deny(reason: string): void {
    this.send("admission", { status: "denied", reason });
    this.#error("forbidden", "You were not admitted.", true);
    this.#socket?.close(4403);
  }

  /** Someone joins the room: a new roster version the candidate must acknowledge. */
  async addParticipant(participant: Participant): Promise<void> {
    this.#roster = [...this.#roster, participant];
    this.#rosterVersion += 1;
    this.#ledger?.participantJoined(participant, this.now());
    if (this.#session === null) {
      await this.#issueDescriptor();
      this.send("consent.request", { descriptor: this.#descriptor, descriptorHash: this.#descriptorHash });
    } else this.send("roster", this.#rosterBody());
  }

  #relayed() {
    return { messageId: `r${++this.#requestId}`, from: this.interviewer, sentAt: this.now() };
  }

  question(text: string): void {
    this.send("question", { ...this.#relayed(), text });
  }
  snippet(text: string, language: string | null): void {
    this.send("snippet", { ...this.#relayed(), text, language });
  }
  timer(endsAt: string | null): void {
    this.send("timer", { ...this.#relayed(), endsAt });
  }

  async listFiles(): Promise<Sent> {
    const requestId = `f${++this.#requestId}`;
    const answered = this.waitFor((sent) => sent.type === "files.list.result" && sent.body.requestId === requestId);
    this.send("files.list", { requestId, by: this.interviewer });
    return answered;
  }

  async readFile(path: string): Promise<Sent> {
    const requestId = `f${++this.#requestId}`;
    const answered = this.waitFor((sent) => sent.type === "files.read.result" && sent.body.requestId === requestId);
    this.send("files.read", { requestId, by: this.interviewer, path });
    return answered;
  }

  end(): void {
    this.#end("interviewer_ended", this.interviewer);
  }

  /** Cuts the candidate's connection as a network failure would. */
  drop(): void {
    this.#socket?.terminate();
  }

  waitFor(match: (sent: Sent) => boolean, timeoutMs = 15_000): Promise<Sent> {
    const found = this.received.find(match);
    if (found !== undefined) return Promise.resolve(found);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("fake service: timed out waiting for a candidate frame")), timeoutMs);
      this.#waiters.push({
        match,
        resolve: (sent) => {
          clearTimeout(timer);
          resolve(sent);
        },
      });
    });
  }
}
