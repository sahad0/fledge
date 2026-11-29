// Room views for tests: a believable room in each phase, built from one base so each test changes
// only what it is about.
import type { ConsentDescriptor, Participant, RoomView } from "@fledge/core";

export const SAM: Participant = { id: "p_sam", role: "candidate", displayName: "Sam Rivera" };
export const DANA: Participant = { id: "p_dana", role: "interviewer", displayName: "Dana Okafor" };
export const LEE: Participant = { id: "p_lee", role: "observer", displayName: "Lee Park" };

export const LONG_NAME = "Maximilian Alexander Featherstonehaugh-Montgomery von Wittelsbach";
export const LONG_QUESTION = `${"Could you explain, step by step, how you would confirm the cause before changing anything? ".repeat(12)}Thanks.`;

export const HASH_1 = "a".repeat(64);

export const DNS_VERIFIED = { status: "verified", method: "dns", domain: "acme-robotics.com", verifiedAt: "2026-10-15T12:00:00.000Z" } as const;
export const MANUAL_VERIFIED = { status: "verified", method: "manual", domain: null, verifiedAt: "2026-10-20T09:15:00.000Z" } as const;
export const UNVERIFIED = { status: "unverified" } as const;
export const HASH_2 = "b".repeat(64);

export function descriptor(overrides: Partial<ConsentDescriptor> = {}): ConsentDescriptor {
  return {
    v: 1,
    kind: "fledge.consent",
    interviewId: "iv_1",
    service: { name: "Fledge Rooms (test)", origin: "https://rooms.example.com", witnessKeyIds: ["0123456789abcdef"] },
    company: { name: "Acme Robotics Ltd", verification: DNS_VERIFIED },
    participants: [SAM, DANA],
    shared: { events: true, workspaceFiles: true },
    retentionDays: 30,
    task: { title: "Fix the refund rounding bug", summary: "Refunds over 100 are off by a penny.", timeLimitMinutes: 45 },
    agentPolicy: { summary: "Any coding agent you would use at work.", allowed: null },
    issuedAt: "2026-11-29T10:00:00.000Z",
    ...overrides,
  };
}

const T = "2026-11-29T10:00:00.000Z";

export function roomView(overrides: Partial<RoomView> = {}): RoomView {
  return {
    phase: "idle",
    defaultService: null,
    service: { origin: "https://rooms.example.com", name: "Fledge Rooms (test)", keysPinned: false, keysProblem: null },
    interviewId: "iv_1",
    participantId: SAM.id,
    displayName: SAM.displayName,
    company: { name: "Acme Robotics Ltd" },
    serviceState: "waiting",
    consent: null,
    roster: null,
    rosterChanges: [],
    timer: null,
    questions: [],
    snippets: [],
    fileViews: [],
    pause: null,
    connection: { status: "open", attempt: 0, nextAttemptAt: null, lastCloseCode: null },
    witness: null,
    session: null,
    ended: null,
    lastError: null,
    updatedAt: T,
    ...overrides,
  };
}

export function consentView(desc: ConsentDescriptor | null = descriptor(), overrides: Partial<RoomView> = {}): RoomView {
  return roomView({
    phase: "consent",
    consent:
      desc === null
        ? null
        : {
            descriptor: desc,
            descriptorHash: HASH_1,
            receivedAt: T,
            refused: null,
            warnings: ["This copy of Fledge does not know Fledge Rooms (test)'s witness keys."],
          },
    roster: { version: 1, participants: (desc?.participants ?? [SAM, DANA]).map((p) => ({ ...p, connected: true })), acknowledgedVersion: null },
    ...overrides,
  });
}

export function liveView(overrides: Partial<RoomView> = {}): RoomView {
  return roomView({
    phase: "live",
    serviceState: "live",
    consent: { descriptor: descriptor(), descriptorHash: HASH_1, receivedAt: T, refused: null, warnings: [] },
    roster: {
      version: 3,
      participants: [
        { ...SAM, connected: true },
        { ...DANA, connected: true },
        { ...LEE, connected: false },
      ],
      acknowledgedVersion: 3,
    },
    rosterChanges: [{ change: "joined", participant: LEE, rosterVersion: 3, at: "2026-11-29T10:05:00.000Z" }],
    timer: { endsAt: "2026-11-29T10:45:00.000Z", from: DANA, sentAt: T },
    questions: [{ messageId: "q1", from: DANA, text: "Why not a decimal library?", sentAt: "2026-11-29T10:06:00.000Z", seq: 7 }],
    snippets: [{ messageId: "s1", from: DANA, text: "assert.equal(refund(100.05), 100.05);", language: "js", sentAt: "2026-11-29T10:07:00.000Z", seq: 8 }],
    fileViews: [
      { view: "tree", path: null, by: DANA, status: "ok", at: "2026-11-29T10:08:00.000Z", seq: 9 },
      { view: "file", path: "src/refunds.js", by: DANA, status: "ok", at: "2026-11-29T10:08:30.000Z", seq: 10 },
      { view: "file", path: ".env", by: DANA, status: "secret", at: "2026-11-29T10:09:00.000Z", seq: 11 },
    ],
    witness: { sessionId: "sess_1", lastSeq: 12, sentThroughSeq: 12, receiptsThroughSeq: 11, contentPending: 0, certificate: null },
    session: { id: "sess_1", workspaceRoot: "C:\\Users\\sam\\Fledge\\practice\\interview-acme" },
    ...overrides,
  });
}
