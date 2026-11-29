// Reference implementation of the service's witnessing: what it checks as each event or digest
// arrives, which receipt it issues, and the certificate at the end. The rooms service (Python)
// implements the same rules; docs/room-protocol.md, "Witnessing", is the normative text.
import type { FledgeEvent } from "../events.ts";
import type { Participant } from "./consent.ts";
import { eventHash } from "./crypto.ts";
import {
  receiptHash,
  signCertificate,
  signReceipt,
  type CertificateBody,
  type EndReason,
  type WitnessCertificate,
  type WitnessReceipt,
  type WitnessSigner,
} from "./witness.ts";

/** One answered ping: the service's `serverTime` echoed, the candidate's clock, and when the pong arrived. */
export interface PongSample {
  readonly serverTime: string;
  readonly clientTime: string;
  readonly receivedAt: string;
}

/** Pongs the estimate looks at, newest last. */
export const CLOCK_SAMPLES = 8;

/**
 * Candidate clock minus service clock, in whole ms: of the last 8 pongs, the one with the shortest
 * round trip gives `clientTime - (serverTime + rtt / 2)`, rounded half up (floor(x + 0.5)). 0 with
 * no pongs yet.
 */
export function estimateClockOffsetMs(samples: ReadonlyArray<PongSample>): number {
  let best: { rtt: number; offset: number } | null = null;
  for (const sample of samples.slice(-CLOCK_SAMPLES)) {
    const sent = Date.parse(sample.serverTime);
    const rtt = Date.parse(sample.receivedAt) - sent;
    const offset = Date.parse(sample.clientTime) - (sent + rtt / 2);
    if (!Number.isFinite(offset) || rtt < 0) continue;
    if (best === null || rtt < best.rtt) best = { rtt, offset };
  }
  return best === null ? 0 : Math.floor(best.offset + 0.5);
}

/** What the candidate sends while sharing is paused: enough to witness, nothing to read. */
export interface WitnessDigest {
  readonly seq: number;
  readonly prev: string | null;
  readonly hash: string;
}

export type WitnessOutcome =
  /** A new seq, witnessed; send this receipt. */
  | { readonly kind: "witnessed"; readonly receipt: WitnessReceipt }
  /** A seq already witnessed with the same hash: send the stored receipt again. */
  | { readonly kind: "duplicate"; readonly receipt: WitnessReceipt }
  /** The content of a seq witnessed earlier as a digest, and it matches. */
  | { readonly kind: "content_verified"; readonly receipt: WitnessReceipt }
  /** Ahead of the next expected seq. Nothing recorded; the candidate resends from `expectedSeq`. */
  | { readonly kind: "gap"; readonly expectedSeq: number }
  /** Not this room's session. Nothing recorded. */
  | { readonly kind: "wrong_session" }
  /** Same seq, different hash. Witnessing stops for good. */
  | { readonly kind: "fork"; readonly seq: number }
  /** The content does not hash to its hash, or `prev` is not the witnessed head. Witnessing stops. */
  | { readonly kind: "chain_broken"; readonly seq: number; readonly detail: string }
  /** Witnessing already stopped. */
  | { readonly kind: "broken" };

interface Entry {
  receipt: WitnessReceipt;
  receiptHash: string;
  /** False while only the digest has arrived. */
  contentSeen: boolean;
}

interface Pause {
  startedAt: string;
  endedAt: string | null;
  eventsWhilePaused: number;
}

interface Presence {
  id: string;
  role: Participant["role"];
  displayName: string;
  joinedAt: string;
  leftAt: string | null;
}

export interface WitnessLedgerOptions {
  readonly interviewId: string;
  /** The Fledge session id the candidate bound the room to in `consent.give`. */
  readonly session: string;
  readonly service: string;
  readonly signer: WitnessSigner;
}

export class WitnessLedger {
  readonly #options: WitnessLedgerOptions;
  readonly #entries: Entry[] = [];
  #broken: { reason: "fork" | "chain_broken"; seq: number; detail: string } | null = null;
  #consent: { hash: string; at: string } | null = null;
  #liveAt: string | null = null;
  readonly #pauses: Pause[] = [];
  readonly #disconnects: { startedAt: string; endedAt: string | null }[] = [];
  readonly #participants = new Map<string, Presence>();

  constructor(options: WitnessLedgerOptions) {
    this.#options = options;
  }

  get nextSeq(): number {
    return this.#entries.length;
  }
  get headHash(): string | null {
    return this.#entries.at(-1)?.receipt.eventHash ?? null;
  }
  get receiptHead(): string | null {
    return this.#entries.at(-1)?.receiptHash ?? null;
  }
  get isBroken(): boolean {
    return this.#broken !== null;
  }
  get isPaused(): boolean {
    return this.#pauses.at(-1)?.endedAt === null;
  }
  receipts(fromSeq = 0): WitnessReceipt[] {
    return this.#entries.slice(fromSeq).map((entry) => entry.receipt);
  }

  recordConsent(hash: string, at: string): void {
    this.#consent = { hash, at };
    this.#liveAt ??= at;
  }
  pause(at: string): void {
    if (!this.isPaused) this.#pauses.push({ startedAt: at, endedAt: null, eventsWhilePaused: 0 });
  }
  resume(at: string): void {
    const open = this.#pauses.at(-1);
    if (open !== undefined && open.endedAt === null) open.endedAt = at;
  }
  disconnected(at: string): void {
    if (this.#disconnects.at(-1)?.endedAt !== null) this.#disconnects.push({ startedAt: at, endedAt: null });
  }
  reconnected(at: string): void {
    const open = this.#disconnects.at(-1);
    if (open !== undefined && open.endedAt === null) open.endedAt = at;
  }
  participantJoined(participant: Participant, at: string): void {
    const existing = this.#participants.get(participant.id);
    if (existing === undefined) this.#participants.set(participant.id, { ...participant, joinedAt: at, leftAt: null });
    else existing.leftAt = null;
  }
  participantLeft(id: string, at: string): void {
    const existing = this.#participants.get(id);
    if (existing !== undefined) existing.leftAt = at;
  }

  /** A full event arrived. `receivedAt` is the service's clock; `clockOffsetMs` its current estimate. */
  async acceptEvent(event: FledgeEvent, receivedAt: string, clockOffsetMs: number): Promise<WitnessOutcome> {
    if (this.#broken !== null) return { kind: "broken" };
    if (event.session !== this.#options.session) return { kind: "wrong_session" };
    if (event.seq > this.nextSeq) return { kind: "gap", expectedSeq: this.nextSeq };
    const recomputed = await eventHash(event);
    if (recomputed !== event.hash) {
      return this.#break("chain_broken", event.seq, "The event's content does not match its hash.");
    }
    const existing = this.#entries[event.seq];
    if (existing !== undefined) {
      if (existing.receipt.eventHash !== event.hash) return this.#break("fork", event.seq, "A second, different event arrived for this seq.");
      if (existing.contentSeen) return { kind: "duplicate", receipt: existing.receipt };
      existing.contentSeen = true;
      return { kind: "content_verified", receipt: existing.receipt };
    }
    return this.#witness(event, "full", receivedAt, clockOffsetMs);
  }

  /** A digest arrived (sharing paused). The content follows on resume or at the end. */
  async acceptDigest(digest: WitnessDigest, receivedAt: string, clockOffsetMs: number): Promise<WitnessOutcome> {
    if (this.#broken !== null) return { kind: "broken" };
    if (digest.seq > this.nextSeq) return { kind: "gap", expectedSeq: this.nextSeq };
    const existing = this.#entries[digest.seq];
    if (existing !== undefined) {
      if (existing.receipt.eventHash !== digest.hash) return this.#break("fork", digest.seq, "A second, different hash arrived for this seq.");
      return { kind: "duplicate", receipt: existing.receipt };
    }
    return this.#witness(digest, "digest", receivedAt, clockOffsetMs);
  }

  async #witness(
    item: WitnessDigest | FledgeEvent,
    mode: "full" | "digest",
    receivedAt: string,
    clockOffsetMs: number,
  ): Promise<WitnessOutcome> {
    if (item.prev !== this.headHash) {
      return this.#break("chain_broken", item.seq, "Its prev is not the hash of the witnessed event before it.");
    }
    const receipt = await signReceipt(
      {
        v: 1,
        kind: "fledge.witness.receipt",
        interviewId: this.#options.interviewId,
        session: this.#options.session,
        seq: item.seq,
        eventHash: item.hash,
        prev: item.prev,
        mode,
        receivedAt,
        clockOffsetMs: Math.round(clockOffsetMs),
        prevReceipt: this.receiptHead,
        keyId: this.#options.signer.keyId,
      },
      this.#options.signer.seed,
    );
    this.#entries.push({ receipt, receiptHash: await receiptHash(receipt), contentSeen: mode === "full" });
    const pause = this.#pauses.at(-1);
    if (pause !== undefined && pause.endedAt === null) pause.eventsWhilePaused += 1;
    return { kind: "witnessed", receipt };
  }

  #break(reason: "fork" | "chain_broken", seq: number, detail: string): WitnessOutcome {
    this.#broken = { reason, seq, detail };
    return reason === "fork" ? { kind: "fork", seq } : { kind: "chain_broken", seq, detail };
  }

  /** Inclusive ranges of seqs whose content never arrived. */
  #digestOnly(): [number, number][] {
    const ranges: [number, number][] = [];
    for (const [seq, entry] of this.#entries.entries()) {
      if (entry.contentSeen) continue;
      const last = ranges.at(-1);
      if (last !== undefined && last[1] === seq - 1) last[1] = seq;
      else ranges.push([seq, seq]);
    }
    return ranges;
  }

  /** Signs the certificate that closes the room. Call once, after the last event or the grace period. */
  async certify(options: { endedAt: string; endReason: EndReason; issuedAt: string }): Promise<WitnessCertificate> {
    if (this.#consent === null || this.#liveAt === null) throw new Error("certify: the candidate never consented.");
    const last = this.#entries.at(-1);
    const body: CertificateBody = {
      v: 1,
      kind: "fledge.witness.certificate",
      interviewId: this.#options.interviewId,
      session: this.#options.session,
      service: this.#options.service,
      environment: "candidate-machine",
      status: this.#broken === null ? "complete" : "broken",
      broken: this.#broken,
      consentHash: this.#consent.hash,
      consentedAt: this.#consent.at,
      liveAt: this.#liveAt,
      endedAt: options.endedAt,
      endReason: options.endReason,
      eventCount: this.#entries.length,
      headSeq: last?.receipt.seq ?? null,
      headHash: last?.receipt.eventHash ?? null,
      receiptHead: last?.receiptHash ?? null,
      digestOnly: this.#digestOnly(),
      pauses: this.#pauses.map((pause) => ({ ...pause })),
      disconnects: this.#disconnects.map((gap) => ({ ...gap })),
      participants: [...this.#participants.values()].map((presence) => ({ ...presence })),
      issuedAt: options.issuedAt,
      keyId: this.#options.signer.keyId,
    };
    return signCertificate(body, this.#options.signer.seed);
  }
}
