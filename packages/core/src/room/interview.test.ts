// One simulated interview through an in-memory relay: the candidate app records events, a fake
// rooms service witnesses them with the reference ledger, an interviewer watches, and at the end
// a bundle's witness section verifies offline, then fails once tampered with.
import { describe, expect, it } from "vitest";

import type { EventData, EventSource, EventType, FledgeEvent } from "../events.ts";
import { hashEvent } from "../node.ts";
import { ConsentDescriptor, hashConsent, type Participant } from "./consent.ts";
import { generateJoinCode, normalizeJoinCode } from "./joinCode.ts";
import { WitnessLedger } from "./ledger.ts";
import { parseRoomMessage, type CandidateInbound, type CandidateOutbound, type StaffInbound } from "./messages.ts";
import { assessTrust } from "./trust.ts";
import { consentDescriptor, testKeys } from "./vectors.ts";
import type { BundleWitness, WitnessCertificate, WitnessReceipt } from "./witness.ts";

const T0 = Date.parse("2026-11-02T09:00:00.000Z");

class Clock {
  seconds = 0;
  now = () => new Date(T0 + Math.round(this.seconds * 1000)).toISOString();
  advance = (seconds: number) => {
    this.seconds += seconds;
  };
}

let ids = 0;
const nextId = () => `m${++ids}`;
const wire = (type: string, body: unknown, re?: string) => JSON.stringify({ v: 1, type, id: nextId(), ...(re ? { re } : {}), body });

/** The candidate's side: a hash-chained log, and only the room features the protocol allows. */
class CandidateApp {
  readonly events: FledgeEvent[] = [];
  readonly receipts = new Map<number, WitnessReceipt>();
  readonly refused: string[] = [];
  readonly shown: string[] = [];
  certificate: WitnessCertificate | null = null;
  online = true;
  paused = false;
  pausedAt: number | null = null;
  pausedCount = 0;
  consented = false;
  /** Seqs sent only as digests, whose content goes on resume. */
  readonly backlog: number[] = [];
  service!: FakeService;

  readonly session: string;
  readonly clock: Clock;

  constructor(session: string, clock: Clock) {
    this.session = session;
    this.clock = clock;
  }

  record(type: EventType, source: EventSource, data: EventData, provider: string | null = null): FledgeEvent {
    const unhashed = {
      v: 1 as const,
      session: this.session,
      seq: this.events.length,
      ts: this.clock.now(),
      source,
      type,
      provider,
      data,
      prev: this.events.at(-1)?.hash ?? null,
    };
    const event = { ...unhashed, hash: hashEvent(unhashed) };
    this.events.push(event);
    return event;
  }

  /** Records and shares one event: content when live, a digest when paused, nothing when offline. */
  async emit(type: EventType, source: EventSource, data: EventData, provider: string | null = null) {
    const event = this.record(type, source, data, provider);
    if (!this.consented || !this.online) return;
    if (this.paused) {
      this.backlog.push(event.seq);
      this.pausedCount += 1;
      await this.send("digests", { digests: [{ seq: event.seq, prev: event.prev, hash: event.hash }] });
    } else {
      await this.send("events", { events: [event] });
    }
  }

  /** Owed content in flight: message id -> seqs. Content stays owed until the answer to that message. */
  readonly contentSent = new Map<string, number[]>();

  async send(type: CandidateOutbound["type"], body: unknown, carries: number[] = []) {
    if (!this.online) return;
    const id = nextId();
    if (carries.length > 0) this.contentSent.set(id, carries);
    await this.service.fromCandidate(JSON.stringify({ v: 1, type, id, body }));
  }

  async pause() {
    await this.emit("room.paused", "room", {});
    this.paused = true;
    this.pausedAt = this.clock.seconds;
    this.pausedCount = 0;
    await this.send("share.pause", {});
  }

  async resume() {
    this.paused = false;
    await this.send("share.resume", {});
    // Sending the backlog does not settle it: it stays owed until the service answers (spec 10).
    const backlog = [...this.backlog];
    if (backlog.length > 0) await this.send("events", { events: backlog.map((seq) => this.events[seq]) }, backlog);
    await this.emit("room.resumed", "room", { pausedMs: Math.round((this.clock.seconds - this.pausedAt!) * 1000), eventsWhilePaused: this.pausedCount });
  }

  async reconnect() {
    this.online = true;
    await this.send("hello", { protocol: 1, role: "candidate", token: "t".repeat(43), client: { name: "fledge", version: "test" } });
  }

  /** Every inbound frame goes through the v1 parser; anything else is refused and never acted on. */
  async deliver(text: string): Promise<void> {
    if (!this.online) return;
    const parsed = parseRoomMessage("toCandidate", text);
    if (!parsed.ok) {
      this.refused.push(parsed.code);
      return;
    }
    const message: CandidateInbound = parsed.message;
    switch (message.type) {
      case "welcome": {
        // Resume: send everything from the service's next seq; content for paused seqs too.
        const witness = message.body.witness;
        if (witness === null || !this.consented) return;
        if (witness.nextSeq > 0) expect(this.events[witness.nextSeq - 1]!.hash).toBe(witness.headHash);
        const missing = this.events.slice(witness.nextSeq);
        if (missing.length > 0) await this.send(this.paused ? "digests" : "events", this.paused
          ? { digests: missing.map((event) => ({ seq: event.seq, prev: event.prev, hash: event.hash })) }
          : { events: missing });
        await this.send("receipts.request", { fromSeq: 0 });
        return;
      }
      case "consent.request": {
        const descriptor = ConsentDescriptor.parse(message.body.descriptor);
        const hash = await hashConsent(descriptor);
        expect(hash).toBe(message.body.descriptorHash);
        this.shown.push(`consent: ${descriptor.company.name}, ${descriptor.participants.map((p) => p.displayName).join(", ")}`);
        // The session starts only now, so seq 0 is the first thing the witness sees.
        this.record("session.start", "system", { title: "Interview", workspaceRoot: "<workspace>", provider: "claude", model: null, task: null, headSha: null });
        this.record("room.joined", "room", { interviewId: descriptor.interviewId, service: descriptor.service.name, participantId: "p_cand", consentHash: hash, consent: descriptor });
        await this.send("consent.give", { descriptorHash: hash, session: this.session });
        this.consented = true;
        await this.send("events", { events: this.events.slice(0, 2) });
        return;
      }
      case "receipts": {
        for (const receipt of message.body.receipts) this.receipts.set(receipt.seq, receipt);
        const carried = message.re === undefined ? undefined : this.contentSent.get(message.re);
        if (carried !== undefined) {
          this.contentSent.delete(message.re!);
          const answered = new Set(message.body.receipts.map((receipt) => receipt.seq));
          for (const seq of carried) if (answered.has(seq)) this.backlog.splice(this.backlog.indexOf(seq), 1);
        }
        return;
      }
      case "question":
        this.shown.push(`question: ${message.body.text}`);
        await this.emit("room.question", "room", { messageId: message.body.messageId, from: message.body.from, text: message.body.text });
        return;
      case "snippet":
        // Shown to the candidate to copy if they choose; the app never writes it anywhere.
        this.shown.push(`snippet: ${message.body.text}`);
        await this.emit("room.snippet", "room", { messageId: message.body.messageId, from: message.body.from, text: message.body.text, language: message.body.language });
        return;
      case "room.ended":
        await this.emit("room.ended", "room", { reason: message.body.reason, by: message.body.by });
        await this.emit("session.end", "system", { reason: "room_ended" });
        await this.send("session.final", { headSeq: this.events.length - 1, headHash: this.events.at(-1)!.hash });
        return;
      case "certificate":
        this.certificate = message.body.certificate;
        return;
      default:
        return;
    }
  }

  bundleWitness(): BundleWitness {
    return {
      format: "fledge.witness",
      v: 1,
      receipts: [...this.receipts.values()].sort((a, b) => a.seq - b.seq),
      certificate: this.certificate,
    };
  }
}

/** The interviewer's browser: sees the shared feed and nothing else. */
class Interviewer {
  readonly seen: FledgeEvent[] = [];
  readonly pausedNotices: number[] = [];
  deliver(text: string) {
    const parsed = parseRoomMessage("toStaff", text);
    if (!parsed.ok) throw new Error(`staff refused ${parsed.code}`);
    const message: StaffInbound = parsed.message;
    if (message.type === "feed") this.seen.push(...message.body.events);
    if (message.type === "feed.paused") this.pausedNotices.push(message.body.eventsWhilePaused);
  }
}

/** The rooms service, minimal: relays, witnesses, never scores. */
class FakeService {
  ledger!: WitnessLedger;
  paused = false;
  pausedSince: string | null = null;
  pausedEvents = 0;
  readonly interviewer = new Interviewer();
  readonly interviewerSelf: Participant = { id: "p_int1", role: "interviewer", displayName: "Dana Okafor" };
  descriptorHash = "";

  readonly candidate: CandidateApp;
  readonly clock: Clock;
  readonly descriptor: ConsentDescriptor;
  readonly signer: { keyId: string; seed: Uint8Array };

  constructor(candidate: CandidateApp, clock: Clock, descriptor: ConsentDescriptor, signer: { keyId: string; seed: Uint8Array }) {
    this.candidate = candidate;
    this.clock = clock;
    this.descriptor = descriptor;
    this.signer = signer;
  }

  async toCandidate(type: CandidateInbound["type"], body: unknown, re?: string) {
    await this.candidate.deliver(wire(type, body, re));
  }
  toStaff(type: StaffInbound["type"], body: unknown) {
    this.interviewer.deliver(wire(type, body));
  }

  async admitAndAskConsent() {
    this.descriptorHash = await hashConsent(this.descriptor);
    await this.toCandidate("admission", { status: "admitted", reason: null });
    await this.toCandidate("consent.request", { descriptor: this.descriptor, descriptorHash: this.descriptorHash });
  }

  async fromCandidate(text: string): Promise<void> {
    const parsed = parseRoomMessage("fromCandidate", text);
    if (!parsed.ok) throw new Error(`service refused ${parsed.code}: ${parsed.detail}`);
    const message = parsed.message;
    const now = this.clock.now();
    switch (message.type) {
      case "hello":
        this.ledger?.reconnected(now);
        await this.toCandidate("welcome", {
          interviewId: this.descriptor.interviewId,
          participantId: "p_cand",
          role: "candidate",
          state: this.paused ? "paused" : "live",
          roster: { version: 1, participants: this.descriptor.participants.map((p) => ({ ...p, connected: true })) },
          serverTime: now,
          heartbeatSeconds: 15,
          witness: { session: this.candidate.session, nextSeq: this.ledger.nextSeq, headHash: this.ledger.headHash, receiptHead: this.ledger.receiptHead, broken: this.ledger.isBroken },
          consentHash: this.descriptorHash,
        });
        return;
      case "consent.give": {
        expect(message.body.descriptorHash).toBe(this.descriptorHash);
        this.ledger = new WitnessLedger({ interviewId: this.descriptor.interviewId, session: message.body.session, service: this.descriptor.service.name, signer: this.signer });
        for (const person of this.descriptor.participants) this.ledger.participantJoined(person, now);
        this.ledger.recordConsent(message.body.descriptorHash, now);
        return;
      }
      case "events": {
        const receipts: WitnessReceipt[] = [];
        const fresh: FledgeEvent[] = [];
        for (const event of message.body.events) {
          const outcome = await this.ledger.acceptEvent(event, now, 0);
          if (outcome.kind === "witnessed" || outcome.kind === "duplicate" || outcome.kind === "content_verified") receipts.push(outcome.receipt);
          else throw new Error(`witness refused event ${event.seq}: ${outcome.kind}`);
          if (outcome.kind !== "duplicate") fresh.push(event);
        }
        await this.toCandidate("receipts", { receipts }, message.id);
        if (!this.paused && fresh.length > 0) this.toStaff("feed", { events: fresh, receipts });
        return;
      }
      case "digests": {
        const receipts: WitnessReceipt[] = [];
        for (const digest of message.body.digests) {
          const outcome = await this.ledger.acceptDigest(digest, now, 0);
          if (outcome.kind !== "witnessed" && outcome.kind !== "duplicate") throw new Error(outcome.kind);
          receipts.push(outcome.receipt);
          this.pausedEvents += 1;
        }
        await this.toCandidate("receipts", { receipts }, message.id);
        this.toStaff("feed.paused", { pausedSince: this.pausedSince!, eventsWhilePaused: this.pausedEvents, lastEventAt: now });
        return;
      }
      case "receipts.request": {
        const receipts = this.ledger.receipts(message.body.fromSeq);
        for (let index = 0; index < receipts.length; index += 256) {
          await this.toCandidate("receipts", { receipts: receipts.slice(index, index + 256) }, message.id);
        }
        return;
      }
      case "share.pause":
        this.paused = true;
        this.pausedSince = now;
        this.pausedEvents = 0;
        this.ledger.pause(now);
        return;
      case "share.resume":
        this.paused = false;
        this.ledger.resume(now);
        return;
      case "session.final": {
        expect(message.body.headHash).toBe(this.ledger.headHash);
        const certificate = await this.ledger.certify({ endedAt: this.endedAt!, endReason: "interviewer_ended", issuedAt: now });
        await this.toCandidate("certificate", { certificate });
        this.toStaff("certificate", { certificate });
        return;
      }
      default:
        return;
    }
  }

  endedAt: string | null = null;

  /** Interviewer actions arrive as staff messages and are relayed as candidate messages. */
  async fromInterviewer(type: "question.drop" | "snippet.drop" | "room.end" | "edit.suggest", body: Record<string, unknown>) {
    const parsed = parseRoomMessage("fromStaff", wire(type, body));
    if (!parsed.ok) throw new Error(`service refused ${type}: ${parsed.code}`);
    const now = this.clock.now();
    if (parsed.message.type === "question.drop") {
      await this.toCandidate("question", { messageId: nextId(), from: this.interviewerSelf, text: parsed.message.body.text, sentAt: now });
    } else if (parsed.message.type === "snippet.drop") {
      await this.toCandidate("snippet", { messageId: nextId(), from: this.interviewerSelf, text: parsed.message.body.text, language: parsed.message.body.language, sentAt: now });
    } else if (parsed.message.type === "room.end") {
      this.endedAt = now;
      await this.toCandidate("room.ended", { reason: "interviewer_ended", by: this.interviewerSelf, endedAt: now });
    }
  }
}

describe("a simulated interview", () => {
  it("composes: consent, events, room messages, pause, offline, end, certificate, offline verification", async () => {
    const keys = await testKeys();
    const clock = new Clock();
    const code = generateJoinCode();
    // The candidate types the code sloppily; it still finds the interview.
    const typed = code.toLowerCase().replaceAll("-", " ").replace("0", "o");
    expect(normalizeJoinCode(typed)).toEqual({ ok: true, code });

    const candidate = new CandidateApp("sess-interview-1", clock);
    const descriptor = consentDescriptor(keys.witness.keyId, { issuedAt: clock.now() });
    const service = new FakeService(candidate, clock, descriptor, { keyId: keys.witness.keyId, seed: keys.witness.seed });
    candidate.service = service;

    // Nothing leaves before consent.
    clock.advance(10);
    await candidate.emit("prompt.submitted", "user", { itemId: null, text: "early", chars: 5, intent: "prompt" });
    expect(service.interviewer.seen).toEqual([]);
    candidate.events.length = 0;

    await service.admitAndAskConsent();
    expect(candidate.shown[0]).toBe("consent: Acme Robotics Ltd, Sam Rivera, Dana Okafor, Lee Chen");
    expect(service.interviewer.seen.map((event) => event.type)).toEqual(["session.start", "room.joined"]);

    clock.advance(30);
    await candidate.emit("prompt.submitted", "user", { itemId: "u1", text: "Fix rounding in refunds; keep the API.", chars: 38, intent: "prompt" }, "claude");
    clock.advance(40);
    await candidate.emit("file.edit", "agent", { itemId: "t1", path: "src/refunds.js", additions: 2, deletions: 1, diff: "+x", actor: "agent" }, "claude");

    clock.advance(20);
    await service.fromInterviewer("question.drop", { text: "Why not a decimal library?" });
    await service.fromInterviewer("snippet.drop", { text: "assert.equal(refund(100.05), 100.05);", language: "js" });
    // A later-phase message is refused by the service in v1, and could not reach the app anyway.
    await expect(service.fromInterviewer("edit.suggest", { path: "src/refunds.js", text: "x" })).rejects.toThrow(/reserved_type/);
    await service.toCandidate("edit.suggest" as never, { path: "src/refunds.js", text: "x" });
    expect(candidate.refused).toEqual(["reserved_type"]);
    expect(candidate.events.some((event) => event.type === "file.edit" && JSON.stringify(event.data).includes("assert.equal"))).toBe(false);

    // Pause: interviewers stop seeing content; the witness still gets every hash.
    clock.advance(10);
    await candidate.pause();
    clock.advance(30);
    await candidate.emit("test.run", "agent", { itemId: "t2", command: "npm test", passed: 3, failed: 0, ok: true, runner: "npm", origin: "agent" }, "claude");
    expect(service.interviewer.seen.some((event) => event.type === "test.run")).toBe(false);
    expect(service.interviewer.pausedNotices).toEqual([1]);
    clock.advance(60);
    await candidate.resume();
    expect(service.interviewer.seen.map((event) => event.type).slice(-2)).toEqual(["test.run", "room.resumed"]);

    // Offline for five minutes: events wait on the candidate's machine and arrive late.
    clock.advance(10);
    candidate.online = false;
    service.ledger.disconnected(clock.now());
    await candidate.emit("command.run", "user", { itemId: null, command: "git status", exitCode: 0, failed: false, durationMs: 40, output: "clean" });
    clock.advance(300);
    await candidate.reconnect();
    expect(service.ledger.nextSeq).toBe(candidate.events.length);
    // A resend of something already witnessed is acknowledged with the same receipt.
    const before = candidate.receipts.get(2);
    await candidate.send("events", { events: [candidate.events[2]] });
    expect(candidate.receipts.get(2)).toEqual(before);

    clock.advance(30);
    await candidate.emit("git.commit", "user", { sha: "abc1234", message: "Fix refund rounding", filesChanged: 2, origin: "user" });
    clock.advance(60);
    await service.fromInterviewer("room.end", {});

    expect(candidate.certificate?.status).toBe("complete");
    expect(candidate.backlog).toEqual([]);
    expect(candidate.certificate?.digestOnly).toEqual([]);
    expect(candidate.certificate?.eventCount).toBe(candidate.events.length);
    expect(candidate.receipts.size).toBe(candidate.events.length);
    expect(candidate.events.map((event) => event.type)).toEqual([
      "session.start",
      "room.joined",
      "prompt.submitted",
      "file.edit",
      "room.question",
      "room.snippet",
      "room.paused",
      "test.run",
      "room.resumed",
      "command.run",
      "git.commit",
      "room.ended",
      "session.end",
    ]);

    // The bundle's witness section verifies offline with only the public key.
    const witness = candidate.bundleWitness();
    const bundle = JSON.parse(JSON.stringify({ events: candidate.events, witness }));
    const trust = await assessTrust({ events: bundle.events, witness: bundle.witness, trustedKeys: [keys.witness.record] });
    expect(trust.level).toBe("witnessed");
    expect(trust.witness?.late.map((late) => late.seq)).toEqual([9]);
    expect(trust.caveats.join("\n")).toMatch(/1 event reached the witness more than 30 s after/);
    expect(trust.caveats.join("\n")).toMatch(/paused 1 time/);
    expect(trust.caveats.join("\n")).toMatch(/connection to the room dropped 1 time/);

    // Tampering afterwards breaks it.
    const tampered = structuredClone(bundle.events) as FledgeEvent[];
    tampered[7]!.data = { ...tampered[7]!.data, failed: 0, passed: 30 };
    const after = await assessTrust({ events: tampered, witness: bundle.witness, trustedKeys: [keys.witness.record] });
    expect(after.level).toBe("self-recorded");
    // A wrong key is not trusted either.
    const wrongKey = await assessTrust({ events: bundle.events, witness: bundle.witness, trustedKeys: [keys.other.record] });
    expect(wrongKey.witness?.failure?.code).toBe("unknown_key");
  });
});
