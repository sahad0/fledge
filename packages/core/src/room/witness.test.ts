import { describe, expect, it } from "vitest";

import { scoreSession } from "../analysis/scoreSession.ts";
import type { FledgeEvent } from "../events.ts";
import { isRoomEvent } from "../events.ts";
import type { SessionSummary } from "../session.ts";
import { hashConsent } from "./consent.ts";
import { eventHash, fromBase64Url, toBase64Url } from "./crypto.ts";
import { estimateClockOffsetMs, WitnessLedger } from "./ledger.ts";
import { assessTrust } from "./trust.ts";
import { chain, consentDescriptor, INTERVIEW_ID, rehash, SERVICE_NAME, SESSION_ID, testKeys } from "./vectors.ts";
import { checkSignature, signReceipt, verifyWitness, type BundleWitness, type WitnessReceipt } from "./witness.ts";

const T0 = Date.parse("2026-11-02T09:00:00.000Z");
const at = (seconds: number) => new Date(T0 + seconds * 1000).toISOString();

async function setup() {
  const keys = await testKeys();
  const consent = consentDescriptor(keys.witness.keyId);
  const consentHash = await hashConsent(consent);
  const events = await chain([
    [0, "session.start", "system", null, { title: "t", workspaceRoot: "<workspace>", provider: null, model: null, task: null, headSha: null }],
    [5, "room.joined", "room", null, { interviewId: INTERVIEW_ID, service: SERVICE_NAME, participantId: "p_cand", consentHash, consent }],
    [10, "prompt.submitted", "user", "claude", { itemId: null, text: "Fix the bug", chars: 11, intent: "prompt" }],
    [20, "file.edit", "agent", "claude", { itemId: null, path: "a.js", additions: 1, deletions: 0, diff: "+x", actor: "agent" }],
    [30, "test.run", "agent", "claude", { itemId: null, command: "npm test", passed: 1, failed: 0, ok: true, runner: "npm", origin: "agent" }],
    [40, "session.end", "system", null, { reason: "room_ended" }],
  ]);
  const ledger = new WitnessLedger({
    interviewId: INTERVIEW_ID,
    session: SESSION_ID,
    service: SERVICE_NAME,
    signer: { keyId: keys.witness.keyId, seed: keys.witness.seed },
  });
  ledger.recordConsent(consentHash, at(4));
  return { keys, consent, consentHash, events, ledger, trusted: [keys.witness.record] };
}

async function witnessAll(ledger: WitnessLedger, events: ReadonlyArray<FledgeEvent>, lag = 0.3): Promise<BundleWitness> {
  for (const event of events) await ledger.acceptEvent(event, new Date(Date.parse(event.ts) + lag * 1000).toISOString(), 0);
  return { format: "fledge.witness", v: 1, receipts: ledger.receipts(), certificate: await ledger.certify({ endedAt: at(41), endReason: "interviewer_ended", issuedAt: at(42) }) };
}

describe("WitnessLedger", () => {
  it("witnesses in order and acknowledges a resend with the identical receipt", async () => {
    const { events, ledger } = await setup();
    const first = await ledger.acceptEvent(events[0]!, at(0.2), 0);
    expect(first.kind).toBe("witnessed");
    const again = await ledger.acceptEvent(events[0]!, at(9), 0);
    expect(again).toEqual({ kind: "duplicate", receipt: (first as { receipt: WitnessReceipt }).receipt });
    expect(ledger.nextSeq).toBe(1);
  });

  it("refuses a gap without recording anything", async () => {
    const { events, ledger } = await setup();
    await ledger.acceptEvent(events[0]!, at(0.2), 0);
    expect(await ledger.acceptEvent(events[2]!, at(10.2), 0)).toEqual({ kind: "gap", expectedSeq: 1 });
    expect(ledger.nextSeq).toBe(1);
    expect(ledger.isBroken).toBe(false);
  });

  it("treats the same seq with a different hash as a fork and stops for good", async () => {
    const { events, ledger } = await setup();
    await ledger.acceptEvent(events[0]!, at(0.2), 0);
    await ledger.acceptEvent(events[1]!, at(5.2), 0);
    const other = { ...events[1]!, ts: at(6) };
    const forked = { ...other, hash: await eventHash(other) };
    expect(await ledger.acceptEvent(forked, at(6.2), 0)).toEqual({ kind: "fork", seq: 1 });
    expect(await ledger.acceptEvent(events[2]!, at(10.2), 0)).toEqual({ kind: "broken" });
    const certificate = await ledger.certify({ endedAt: at(41), endReason: "interviewer_ended", issuedAt: at(42) });
    expect(certificate.status).toBe("broken");
    expect(certificate.broken).toMatchObject({ reason: "fork", seq: 1 });
  });

  it("breaks on content that does not match its hash, and ignores another session's events", async () => {
    const { events, ledger } = await setup();
    expect(await ledger.acceptEvent({ ...events[0]!, session: "other" }, at(0.2), 0)).toEqual({ kind: "wrong_session" });
    const lying = { ...events[0]!, data: { ...events[0]!.data, title: "changed" } };
    expect((await ledger.acceptEvent(lying, at(0.2), 0)).kind).toBe("chain_broken");
  });

  it("witnesses a digest while paused, then checks the content when it arrives", async () => {
    const { events, ledger } = await setup();
    for (const event of events.slice(0, 3)) await ledger.acceptEvent(event, at(Date.parse(event.ts) / 1000 - T0 / 1000 + 0.2), 0);
    ledger.pause(at(15));
    const digest = { seq: 3, prev: events[3]!.prev, hash: events[3]!.hash };
    const outcome = await ledger.acceptDigest(digest, at(20.2), 0);
    expect(outcome.kind).toBe("witnessed");
    expect((outcome as { receipt: WitnessReceipt }).receipt.mode).toBe("digest");
    ledger.resume(at(25));
    expect((await ledger.acceptEvent(events[3]!, at(25.1), 0)).kind).toBe("content_verified");
    // Content that differs from the digest is a fork.
    const second = new WitnessLedger({ interviewId: INTERVIEW_ID, session: SESSION_ID, service: SERVICE_NAME, signer: { keyId: "0".repeat(16), seed: new Uint8Array(32) } });
    await second.acceptDigest({ seq: 0, prev: null, hash: "a".repeat(64) }, at(1), 0);
    expect((await second.acceptEvent(events[0]!, at(2), 0)).kind).toBe("fork");
  });

  it("records content never revealed, pauses and disconnects in the certificate", async () => {
    const { events, ledger } = await setup();
    for (const event of events.slice(0, 3)) await ledger.acceptEvent(event, at(1), 0);
    ledger.pause(at(15));
    for (const event of events.slice(3)) await ledger.acceptDigest({ seq: event.seq, prev: event.prev, hash: event.hash }, at(31), 0);
    ledger.disconnected(at(32));
    const certificate = await ledger.certify({ endedAt: at(41), endReason: "candidate_left", issuedAt: at(42) });
    expect(certificate.digestOnly).toEqual([[3, 5]]);
    expect(certificate.pauses).toEqual([{ startedAt: at(15), endedAt: null, eventsWhilePaused: 3 }]);
    expect(certificate.disconnects).toEqual([{ startedAt: at(32), endedAt: null }]);
  });
});

describe("verifyWitness and assessTrust", () => {
  it("verifies a clean log as witnessed", async () => {
    const { events, ledger, trusted } = await setup();
    const witness = await witnessAll(ledger, events);
    const trust = await assessTrust({ events, witness, trustedKeys: trusted });
    expect(trust.level).toBe("witnessed");
    expect(trust.caveats).toEqual([]);
    expect(trust.reasons[0]).toContain("does not show the work was done");
  });

  it("is self-recorded without a witness, and with a witness but no trusted keys", async () => {
    const { events, ledger } = await setup();
    expect((await assessTrust({ events, trustedKeys: [] })).level).toBe("self-recorded");
    const witness = await witnessAll(ledger, events);
    const trust = await assessTrust({ events, witness, trustedKeys: [] });
    expect(trust.level).toBe("self-recorded");
    expect(trust.witness?.failure?.code).toBe("unknown_key");
  });

  it("rejects receipts signed with the wrong key even when the certificate is right", async () => {
    const { keys, events, ledger, trusted } = await setup();
    const witness = await witnessAll(ledger, events);
    const { sig: _sig, ...body } = witness.receipts[2]!;
    const forged = await signReceipt(body, keys.other.seed);
    const result = await verifyWitness(events, { ...witness, receipts: witness.receipts.with(2, forged) }, trusted);
    expect(result.failure).toMatchObject({ code: "bad_signature", seq: 2 });
  });

  it("does not trust a key whose id is not its public key's", async () => {
    const { keys, events, ledger } = await setup();
    const witness = await witnessAll(ledger, events);
    const liar = { ...keys.other.record, keyId: keys.witness.keyId };
    expect(await checkSignature(witness.certificate!, witness.certificate!.issuedAt, [liar])).toBe("unknown_key");
  });

  it("rejects a flipped signature bit", async () => {
    const { events, ledger, trusted } = await setup();
    const witness = await witnessAll(ledger, events);
    const sig = fromBase64Url(witness.certificate!.sig);
    sig[0]! ^= 1;
    const result = await verifyWitness(events, { ...witness, certificate: { ...witness.certificate!, sig: toBase64Url(sig) } }, trusted);
    expect(result.failure?.code).toBe("bad_signature");
  });

  it("finds an edit even when the whole chain was re-hashed", async () => {
    const { events, ledger, trusted } = await setup();
    const witness = await witnessAll(ledger, events);
    const edited = await rehash(events.map((event) => (event.seq === 3 ? { ...event, data: { ...event.data, additions: 9 } } : event)));
    const trust = await assessTrust({ events: edited, witness, trustedKeys: trusted });
    expect(trust.level).toBe("self-recorded");
    expect(trust.witness?.failure).toMatchObject({ code: "event_mismatch", seq: 3 });
  });

  it("keeps the level but says so when events arrived late", async () => {
    const { events, ledger, trusted } = await setup();
    for (const event of events.slice(0, 2)) await ledger.acceptEvent(event, at(6), 0);
    for (const event of events.slice(2)) await ledger.acceptEvent(event, at(400), 0);
    const witness = { format: "fledge.witness" as const, v: 1 as const, receipts: ledger.receipts(), certificate: await ledger.certify({ endedAt: at(401), endReason: "interviewer_ended", issuedAt: at(402) }) };
    const trust = await assessTrust({ events, witness, trustedKeys: trusted });
    expect(trust.level).toBe("witnessed");
    expect(trust.witness?.late.map((late) => late.seq)).toEqual([2, 3, 4, 5]);
    expect(trust.caveats.join(" ")).toMatch(/4 events reached the witness more than 30 s after/);
  });

  it("corrects for a measured clock offset, and says the clock was off", async () => {
    const { events, ledger, trusted } = await setup();
    // Candidate clock 5 minutes fast: each event reaches the service 300 s "before" its timestamp.
    for (const event of events) await ledger.acceptEvent(event, new Date(Date.parse(event.ts) - 300_000 + 200).toISOString(), 300_000);
    const witness = { format: "fledge.witness" as const, v: 1 as const, receipts: ledger.receipts(), certificate: await ledger.certify({ endedAt: at(41), endReason: "interviewer_ended", issuedAt: at(42) }) };
    const trust = await assessTrust({ events, witness, trustedKeys: trusted });
    expect(trust.level).toBe("witnessed");
    expect(trust.witness?.late).toEqual([]);
    expect(trust.caveats.join(" ")).toMatch(/clock differed from the witness's by up to 5 min 0 s/);
  });

  it("reports a pause with its length", async () => {
    const { events, ledger, trusted } = await setup();
    for (const event of events.slice(0, 3)) await ledger.acceptEvent(event, new Date(Date.parse(event.ts) + 100).toISOString(), 0);
    ledger.pause(at(15));
    await ledger.acceptDigest({ seq: 3, prev: events[3]!.prev, hash: events[3]!.hash }, at(20.1), 0);
    ledger.resume(at(75));
    await ledger.acceptEvent(events[3]!, at(75.1), 0);
    for (const event of events.slice(4)) await ledger.acceptEvent(event, new Date(Date.parse(event.ts) + 100).toISOString(), 0);
    const witness = { format: "fledge.witness" as const, v: 1 as const, receipts: ledger.receipts(), certificate: await ledger.certify({ endedAt: at(41), endReason: "interviewer_ended", issuedAt: at(42) }) };
    const trust = await assessTrust({ events, witness, trustedKeys: trusted });
    expect(trust.level).toBe("witnessed");
    expect(trust.witness?.late).toEqual([]);
    expect(trust.caveats.join(" ")).toMatch(/paused 1 time for 1 min 0 s in all.*hash of each of the 1 event/);
  });
});

describe("room events and scoring", () => {
  it("scores a log the same with or without room events", async () => {
    const minute = (n: number) => n * 60;
    const work = await chain([
      [0, "session.start", "system", null, {}],
      [minute(1), "prompt.submitted", "user", "claude", { itemId: null, text: "Plan the fix for the rounding bug, then make it.", chars: 49, intent: "prompt" }],
      [minute(3), "file.edit", "agent", "claude", { itemId: null, path: "a.js", additions: 1, deletions: 0, diff: "+x", actor: "agent" }],
      [minute(4), "prompt.submitted", "user", "claude", { itemId: null, text: "Now run the tests and fix what fails.", chars: 37, intent: "prompt" }],
      [minute(5), "file.edit", "agent", "claude", { itemId: null, path: "a.js", additions: 1, deletions: 0, diff: "+y", actor: "agent" }],
      [minute(7), "test.run", "agent", "claude", { itemId: null, command: "npm test", passed: 3, failed: 0, ok: true, runner: "npm", origin: "agent" }],
      [minute(8), "git.commit", "user", null, { sha: "abc1234", message: "fix", filesChanged: 1, origin: "user" }],
      [minute(9), "session.end", "system", null, { reason: "user" }],
    ]);
    const from = { id: "p_int1", role: "interviewer", displayName: "Dana" };
    const room = [
      [0.5, "room.joined", "room", null, {}],
      [minute(2), "room.question", "room", null, { messageId: "q1", from, text: "Why?" }],
      [minute(3.5), "room.paused", "room", null, {}],
      [minute(6), "room.resumed", "room", null, { pausedMs: 150_000, eventsWhilePaused: 2 }],
      [minute(8.5), "room.ended", "room", null, { reason: "interviewer_ended", by: from }],
      [minute(20), "room.timer", "room", null, { messageId: "t1", from, endsAt: null }],
    ] as const;
    const mixedDrafts = [...work.map((event) => [(Date.parse(event.ts) - T0) / 1000, event.type, event.source, event.provider, event.data] as const), ...room]
      .sort((a, b) => a[0] - b[0]);
    const mixed = await chain(mixedDrafts.map((draft) => [...draft]) as never);
    expect(mixed.filter(isRoomEvent)).toHaveLength(6);
    const summary = (events: FledgeEvent[]): SessionSummary => ({
      id: SESSION_ID,
      title: "t",
      workspaceRoot: "<workspace>",
      workspaceName: "w",
      agents: [],
      provider: null,
      model: null,
      createdAt: events[0]!.ts,
      firstActivityAt: null,
      endedAt: events.at(-1)!.ts,
      status: "ended",
      eventCount: events.length,
      lastSeq: events.length - 1,
      hasGap: false,
      startHeadSha: null,
      taskId: null,
      taskTitle: null,
    });
    const plain = scoreSession(summary(work), work);
    const withRoom = scoreSession(summary(work), mixed);
    const strip = (scored: ReturnType<typeof scoreSession>) => ({
      ...scored,
      keyMoments: scored.keyMoments.map(({ seq: _seq, ...moment }) => moment),
    });
    expect(strip(withRoom)).toEqual(strip(plain));
    expect(plain.overallScore).not.toBeNull();
  });
});

describe("estimateClockOffsetMs", () => {
  it("uses the pong with the shortest round trip among the last eight, rounded half up", () => {
    expect(estimateClockOffsetMs([])).toBe(0);
    const samples = [
      // rtt 400: offset = 10_000 - (0 + 200) = 9800
      { serverTime: at(0), clientTime: at(10), receivedAt: at(0.4) },
      // rtt 101: offset = 70_000 - (60_000 + 50.5) = 9949.5, rounds to 9950
      { serverTime: at(60), clientTime: at(70), receivedAt: at(60.101) },
    ];
    expect(estimateClockOffsetMs(samples)).toBe(9950);
    const old = Array.from({ length: 8 }, (_, index) => ({ serverTime: at(100 + index), clientTime: at(100 + index), receivedAt: at(100.5 + index) }));
    expect(estimateClockOffsetMs([...samples, ...old])).toBe(-250);
  });
});
