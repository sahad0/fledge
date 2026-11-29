// Builds the language-neutral test vectors in packages/core/test-vectors. The committed files must
// equal what this produces (vectors.test.ts checks). After a deliberate change, regenerate with:
//   node packages/core/src/room/vectors.ts --write
// Everything is deterministic: fixed times, fixed test keys, and Ed25519 signatures are
// deterministic by definition.
import { canonicalJson } from "../canonicalJson.ts";
import type { EventData, EventSource, EventType, FledgeEvent, Json } from "../events.ts";
import { ConsentDescriptor, hashConsent } from "./consent.ts";
import { ed25519PublicKey, eventHash, eventHashInput, sha256HexAsync, toBase64Url, toHex, utf8, witnessKeyId } from "./crypto.ts";
import { generateJoinCode, normalizeJoinCode } from "./joinCode.ts";
import { WitnessLedger } from "./ledger.ts";
import { redactSecrets, sanitizeData, truncateText } from "../hygiene.ts";
import { checkDescriptorSanitizing } from "./sanitizing.ts";
import { assessTrust, type TrustLevel } from "./trust.ts";
import {
  receiptHash,
  signCertificate,
  signingBytes,
  verifyWitness,
  type BundleWitness,
  type WitnessCertificate,
  type WitnessPublicKey,
  type WitnessSigner,
} from "./witness.ts";

const TEST_ONLY =
  "TEST ONLY. These keys are published in the Fledge repository. Never trust them outside tests, never pin them in a release.";

/** A JSON `\uXXXX` escape, built so no source file holds a raw one. */
const esc = (hex: string) => `\\${"u"}${hex}`;
const ch = (code: number) => String.fromCodePoint(code);

// Times ------------------------------------------------------------------------------------------

const T0 = Date.parse("2026-11-02T09:00:00.000Z");
const at = (seconds: number) => new Date(T0 + Math.round(seconds * 1000)).toISOString();

// Keys -------------------------------------------------------------------------------------------

export interface TestKey {
  readonly name: string;
  readonly seedHex: string;
  readonly seed: Uint8Array;
  readonly publicKey: string;
  readonly keyId: string;
  readonly record: WitnessPublicKey;
}

async function testKey(name: string): Promise<TestKey> {
  const seed = new Uint8Array(await crypto.subtle.digest("SHA-256", utf8(`fledge room protocol ${name} - TEST ONLY`)));
  const raw = await ed25519PublicKey(seed);
  const keyId = await witnessKeyId(raw);
  return {
    name,
    seedHex: toHex(seed),
    seed,
    publicKey: toBase64Url(raw),
    keyId,
    record: {
      keyId,
      alg: "Ed25519",
      publicKey: toBase64Url(raw),
      notBefore: "2026-01-01T00:00:00.000Z",
      notAfter: null,
      status: "active",
    },
  };
}

export const testKeys = async () => ({ witness: await testKey("witness key 1"), other: await testKey("other key 2") });
const signer = (key: TestKey): WitnessSigner => ({ keyId: key.keyId, seed: key.seed });

// Consent ----------------------------------------------------------------------------------------

export const INTERVIEW_ID = "iv_7Hq2KxP9";
export const SESSION_ID = "0f8e5a52-6a3c-4c1e-9d7e-2b7c1d9e4a10";
export const SERVICE_NAME = "Fledge Rooms (test)";

const people = {
  candidate: { id: "p_cand", role: "candidate", displayName: "Sam Rivera" },
  interviewer: { id: "p_int1", role: "interviewer", displayName: "Dana Okafor" },
  observer: { id: "p_obs1", role: "observer", displayName: "Lee Chen" },
} as const;

export function consentDescriptor(keyId: string, overrides: Partial<ConsentDescriptor> = {}): ConsentDescriptor {
  return {
    v: 1,
    kind: "fledge.consent",
    interviewId: INTERVIEW_ID,
    service: { name: SERVICE_NAME, origin: "https://rooms.example.test", witnessKeyIds: [keyId] },
    company: { name: "Acme Robotics Ltd", verification: { status: "verified", method: "dns", domain: "acme-robotics.example", verifiedAt: "2026-10-15T12:00:00.000Z" } },
    participants: [people.candidate, people.interviewer, people.observer],
    shared: { events: true, workspaceFiles: true },
    retentionDays: 30,
    task: {
      title: "Fix the refund rounding bug",
      summary: `Refunds over ${ch(0xa3)}100 are off by a penny. Find out why and fix it, with a test.`,
      timeLimitMinutes: 45,
    },
    agentPolicy: { summary: "Any coding agent you would use at work.", allowed: null },
    issuedAt: at(-30),
    ...overrides,
  };
}

// Events -----------------------------------------------------------------------------------------

type Draft = readonly [seconds: number, type: EventType, source: EventSource, provider: string | null, data: EventData];

export async function chain(drafts: ReadonlyArray<Draft>, session = SESSION_ID): Promise<FledgeEvent[]> {
  const events: FledgeEvent[] = [];
  for (const [seq, [seconds, type, source, provider, data]] of drafts.entries()) {
    const unhashed = { v: 1 as const, session, seq, ts: at(seconds), source, type, provider, data, prev: events.at(-1)?.hash ?? null };
    events.push({ ...unhashed, hash: await eventHash(unhashed) });
  }
  return events;
}

/** Recomputes every `prev` and `hash`, as someone rewriting history would. */
export async function rehash(events: ReadonlyArray<FledgeEvent>): Promise<FledgeEvent[]> {
  const out: FledgeEvent[] = [];
  for (const event of events) {
    const unhashed = { ...event, prev: out.at(-1)?.hash ?? null };
    out.push({ ...unhashed, hash: await eventHash(unhashed) });
  }
  return out;
}

async function interviewDrafts(consent: ConsentDescriptor): Promise<Draft[]> {
  const from = { ...people.interviewer };
  return [
    [0, "session.start", "system", null, {
      title: "Acme interview",
      workspaceRoot: "<workspace>",
      provider: "claude",
      model: null,
      task: { id: "refund-rounding", title: "Fix the refund rounding bug" },
      headSha: "4b825dc642cb6eb9a060e54bf8d69288fbee4904",
    }],
    [20, "room.joined", "room", null, {
      interviewId: INTERVIEW_ID,
      service: SERVICE_NAME,
      participantId: people.candidate.id,
      consentHash: await hashConsent(consent),
      consent: consent as unknown as Json,
    }],
    [45, "prompt.submitted", "user", "claude", {
      itemId: "u1",
      text: `Find why refunds over ${ch(0xa3)}100 lose a penny. Don't change the API. ${ch(0x1f9d0)}`,
      chars: 66,
      intent: "prompt",
    }],
    [50, "tool.call", "agent", "claude", {
      itemId: "t1",
      tool: "Grep",
      kind: "search",
      input: { pattern: "Math.round", path: "src" },
      terminalId: "term-1",
    }],
    [75, "file.edit", "agent", "claude", {
      itemId: "t2",
      path: "src/refunds.js",
      additions: 2,
      deletions: 1,
      diff: "@@ -10,3 +10,4 @@\n-  return Math.round(amount * 100) / 100;\n+  // Work in pence: 1.005 * 100 is 100.49999999999999.\n+  return Math.round(Number(`${amount}e2`)) / 100;\n",
      actor: "agent",
    }],
    [130, "room.question", "room", null, {
      messageId: "m_q1",
      from,
      text: `Why not use a decimal library? Caf${ch(0xe9)} au lait, ${ch(0x4e2d)}${ch(0x6587)}.`,
    }],
    [160, "command.run", "agent", "claude", {
      itemId: "t3",
      command: "node --test",
      exitCode: 1,
      failed: true,
      durationMs: 812,
      output: "not ok 1 - refunds 100.05\n  expected: 100.05\n  actual: 100.04\n",
    }],
    [200, "room.paused", "room", null, {}],
    [230, "test.run", "agent", "claude", {
      itemId: "t4",
      command: "node --test",
      passed: 12,
      failed: 0,
      ok: true,
      runner: "node",
      origin: "agent",
    }],
    [300, "room.resumed", "room", null, { pausedMs: 99_000, eventsWhilePaused: 1 }],
    [330, "git.commit", "user", null, {
      sha: "9f2c1e7d8a6b5c4d3e2f1a0b9c8d7e6f5a4b3c2d",
      message: "Fix refund rounding for amounts over 100",
      filesChanged: 2,
      origin: "user",
    }],
    [2400, "room.ended", "room", null, { reason: "interviewer_ended", by: from }],
    [2401, "session.end", "system", null, { reason: "room_ended" }],
  ];
}

// Witnessing scenarios ---------------------------------------------------------------------------

type Step =
  | { readonly kind: "event"; readonly seq: number; readonly atS: number; readonly offsetMs?: number }
  | { readonly kind: "digest"; readonly seq: number; readonly atS: number; readonly offsetMs?: number }
  | { readonly kind: "other"; readonly event: FledgeEvent; readonly atS: number }
  | { readonly kind: "pause" | "resume" | "disconnect" | "reconnect"; readonly atS: number };

interface Scenario {
  readonly events: ReadonlyArray<FledgeEvent>;
  readonly steps: ReadonlyArray<Step>;
  readonly consentHash: string;
  readonly signer: WitnessSigner;
  readonly endS?: number;
}

/** Runs the steps through the reference ledger and returns the bundle's witness section. */
export async function witness(scenario: Scenario): Promise<BundleWitness> {
  const ledger = new WitnessLedger({ interviewId: INTERVIEW_ID, session: SESSION_ID, service: SERVICE_NAME, signer: scenario.signer });
  for (const person of Object.values(people)) ledger.participantJoined(person, at(-10));
  ledger.recordConsent(scenario.consentHash, at(19.5));
  for (const step of scenario.steps) {
    const when = at(step.atS);
    if (step.kind === "event") await ledger.acceptEvent(scenario.events[step.seq]!, when, step.offsetMs ?? 0);
    else if (step.kind === "digest") {
      const event = scenario.events[step.seq]!;
      await ledger.acceptDigest({ seq: event.seq, prev: event.prev, hash: event.hash }, when, step.offsetMs ?? 0);
    } else if (step.kind === "other") await ledger.acceptEvent(step.event, when, 0);
    else if (step.kind === "pause") ledger.pause(when);
    else if (step.kind === "resume") ledger.resume(when);
    else if (step.kind === "disconnect") ledger.disconnected(when);
    else ledger.reconnected(when);
  }
  const end = at(scenario.endS ?? 2400);
  const certificate = await ledger.certify({ endedAt: end, endReason: "interviewer_ended", issuedAt: at((scenario.endS ?? 2400) + 2) });
  return { format: "fledge.witness", v: 1, receipts: ledger.receipts(), certificate };
}

const SECONDS = [0, 20, 45, 50, 75, 130, 160, 200, 230, 300, 330, 2400, 2401];

/** The normal interview: every event on time; sharing paused around seq 8. */
const normalSteps = (count = SECONDS.length): Step[] => {
  const steps: Step[] = [];
  for (let seq = 0; seq < count; seq += 1) {
    if (seq === 8) {
      steps.push({ kind: "digest", seq, atS: SECONDS[seq]! + 0.4 });
      continue;
    }
    if (seq === 9) {
      steps.push({ kind: "resume", atS: 299.5 }, { kind: "event", seq: 8, atS: 299.7 });
    }
    steps.push({ kind: "event", seq, atS: SECONDS[seq]! + 0.4 });
    if (seq === 7) steps.push({ kind: "pause", atS: 200.5 });
  }
  return steps;
};

// Building ---------------------------------------------------------------------------------------

export interface TamperCase {
  readonly name: string;
  readonly description: string;
  /** "base" stands for the file's `baseEvents`. */
  readonly events: ReadonlyArray<FledgeEvent> | "base";
  /** "base" stands for the file's `baseWitness`. */
  readonly witness: unknown;
  /** Replaces the default trusted keys when present. */
  readonly trustedKeys?: ReadonlyArray<WitnessPublicKey>;
  readonly expected: {
    readonly ok: boolean;
    readonly code: string | null;
    readonly seq: number | null;
    readonly level: TrustLevel;
    readonly lateSeqs?: ReadonlyArray<number>;
    readonly unwitnessedSeqs?: ReadonlyArray<number>;
  };
}

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

export async function buildTestVectors(): Promise<Record<string, unknown>> {
  const keys = await testKeys();
  const key = keys.witness;
  const consent = consentDescriptor(key.keyId);
  const consentHash = await hashConsent(consent);
  const events = await chain(await interviewDrafts(consent));
  const base = await witness({ events, steps: normalSteps(), consentHash, signer: signer(key) });
  const trusted = [key.record];

  // canonical-json.json
  const canonicalInputs: [string, string][] = [
    ["object keys are sorted", '{"b":1,"a":2,"c":{"z":true,"y":null}}'],
    ["keys sort by UTF-16 code unit, then by length", '{"b":0,"ab":0,"a":0,"aa":0,"B":0}'],
    [
      "keys sort by UTF-16 code unit, not by code point",
      `{"${esc("e000")}":1,"${esc("d83d")}${esc("de00")}":2,"a":3,"Z":4,"${esc("00e9")}":5}`,
    ],
    ["arrays keep their order; objects inside are sorted", '[3,1,[2,{"b":0,"a":0}],[]]'],
    ["empty containers and literals", '{"o":{},"a":[],"s":"","t":true,"f":false,"n":null}'],
    ["whitespace in the input is dropped", ' { "a" : [ 1 , 2 ] ,\n "b" : "x y" } '],
    ["a duplicate key keeps the last value", '{"a":1,"a":2}'],
    [
      "string escapes: quote, backslash and C0 controls only",
      `["\\"\\\\/", "\\b\\f\\n\\r\\t", "${esc("0000")}${esc("0001")}${esc("001f")}", "${esc("007f")}${esc("0080")}${esc("2028")}${esc("2029")}"]`,
    ],
    ["lone surrogates are escaped in lower-case hex", `["${esc("d800")}", "x${esc("DFFF")}y"]`],
    ["non-ASCII text is written as raw UTF-8", `"caf${esc("00e9")} ${esc("4e2d")}${esc("6587")} ${esc("d83d")}${esc("de00")}"`],
    [
      "numbers are formatted as ECMAScript Number::toString",
      "[0,-0,1.0,1.5,-2.25,100,1e21,1e20,123456789012345678901,1e-7,1.5e-6,0.000001,0.1,0.30000000000000004,5e-324,1.7976931348623157e308,9007199254740993,-1e-7,2.5E+3,4.35,0.5e-6,123e-20]",
    ],
    ["an event's hash input", eventHashInput(events[4]!)],
  ];
  const canonicalCases = [];
  for (const [name, inputJson] of canonicalInputs) {
    const canonical = canonicalJson(JSON.parse(inputJson));
    canonicalCases.push({ name, inputJson, canonical, utf8Hex: toHex(utf8(canonical)), sha256: await sha256HexAsync(canonical) });
  }

  // event-chain.json
  const chainVector = {
    description:
      "A short interview log. For each event, hashInput is the canonical JSON of every field but `hash`, and hash is the sha256 hex of its UTF-8 bytes. Each prev is the previous hash.",
    events,
    expected: events.map((event) => ({ seq: event.seq, hashInput: eventHashInput(event), hash: event.hash })),
  };

  // consent.json
  const consentCases = [];
  const variants: [string, ConsentDescriptor][] = [
    ["the interview in the other vectors", consent],
    [
      "no file sharing, an agent allow-list, non-ASCII names",
      consentDescriptor(key.keyId, {
        participants: [
          { id: "p_cand", role: "candidate", displayName: `Zo${ch(0xeb)} ${ch(0xc5)}ngstr${ch(0xf6)}m` },
          { id: "p_int1", role: "interviewer", displayName: `${ch(0x674e)}${ch(0x96f7)}` },
        ],
        shared: { events: true, workspaceFiles: false },
        agentPolicy: { summary: "Claude Code or Codex only.", allowed: ["claude", "codex"] },
        task: { title: "Add pagination", summary: null, timeLimitMinutes: null },
        retentionDays: 365,
        company: { name: `B${ch(0xfc)}cher & S${ch(0xf6)}hne GmbH`, verification: { status: "verified", method: "dns", domain: "xn--bcher-kva.example", verifiedAt: "2026-09-01T07:30:00.000Z" } },
      }),
    ],
    ["a company nobody has verified", consentDescriptor(key.keyId, { company: { name: "Acme Robotics Ltd", verification: { status: "unverified" } } })],
    [
      "verified by hand by the service's operator, with a domain",
      consentDescriptor(key.keyId, {
        company: { name: "Acme Robotics Ltd", verification: { status: "verified", method: "manual", domain: "acme-robotics.example", verifiedAt: "2026-10-20T09:15:00.000Z" } },
      }),
    ],
    [
      "verified by hand by the service's operator, no domain",
      consentDescriptor(key.keyId, { company: { name: "Acme Robotics Ltd", verification: { status: "verified", method: "manual", domain: null, verifiedAt: "2026-10-20T09:15:00.000Z" } } }),
    ],
  ];
  for (const [name, descriptor] of variants) {
    if (!ConsentDescriptor.safeParse(descriptor).success) throw new Error(`consent case ${name} does not parse`);
    consentCases.push({ name, descriptor, canonical: canonicalJson(descriptor), hash: await hashConsent(descriptor) });
  }
  // Descriptors a strict parser must refuse, all because of company.verification (or its absence).
  const verified = { status: "verified", method: "dns", domain: "acme-robotics.example", verifiedAt: "2026-10-15T12:00:00.000Z" };
  const refusedCompanies: [string, unknown][] = [
    ["no verification at all", { name: "Acme Robotics Ltd" }],
    ["verified without a method", { name: "Acme Robotics Ltd", verification: { status: "verified", domain: "acme-robotics.example", verifiedAt: verified.verifiedAt } }],
    ["dns with a null domain", { name: "Acme Robotics Ltd", verification: { ...verified, domain: null } }],
    ["an upper-case domain", { name: "Acme Robotics Ltd", verification: { ...verified, domain: "Acme-Robotics.example" } }],
    ["a domain over 253 characters", { name: "Acme Robotics Ltd", verification: { ...verified, domain: `${"a".repeat(63)}.${"b".repeat(63)}.${"c".repeat(63)}.${"d".repeat(61)}.example` } }],
    ["a domain label over 63 characters", { name: "Acme Robotics Ltd", verification: { ...verified, domain: `${"a".repeat(64)}.example` } }],
    ["a domain that is not ASCII (it must be punycode)", { name: "Acme Robotics Ltd", verification: { ...verified, domain: `b${ch(0xfc)}cher.example` } }],
    ["a domain with one label", { name: "Acme Robotics Ltd", verification: { ...verified, domain: "localhost" } }],
    ["an IP address as the domain", { name: "Acme Robotics Ltd", verification: { ...verified, domain: "192.0.2.10" } }],
    ["an unknown status", { name: "Acme Robotics Ltd", verification: { status: "pending" } }],
    ["an unknown method", { name: "Acme Robotics Ltd", verification: { ...verified, method: "email" } }],
    ["verifiedAt not in the protocol's time form", { name: "Acme Robotics Ltd", verification: { ...verified, verifiedAt: "2026-10-15T12:00:00Z" } }],
    ["an extra key in verification", { name: "Acme Robotics Ltd", verification: { status: "unverified", reason: "new" } }],
    ["an extra key in company", { name: "Acme Robotics Ltd", legalName: "Acme Robotics Limited", verification: { status: "unverified" } }],
  ];
  const consentRejected = refusedCompanies.map(([name, company]) => {
    const descriptor = { ...consentDescriptor(key.keyId), company };
    if (ConsentDescriptor.safeParse(descriptor).success) throw new Error(`rejected consent case ${name} parses`);
    return { name, descriptor };
  });

  // join-codes.json
  const valid = [
    "FLG-7K2-QXM",
    "flg-7k2-qxm",
    "FLG7K2QXM",
    "7K2QXM",
    "7k2 qxm",
    " flg 7k2 qxm ",
    "FLG_7K2.QXM",
    "FLG-7K2-QXM\n",
    `${ch(0xff26)}${ch(0xff2c)}${ch(0xff27)}-7K2-QXM`,
    `FLG${ch(0x2013)}7K2${ch(0x2014)}QXM`,
    "FLG-0O0-1IL",
    "FLG-UUU-000",
    "F1G-7K2-QXM",
    "FLG-FLG-123",
    "flgflg123",
    "FLG-ABC-DEF",
  ].map((input) => ({ input, code: (normalizeJoinCode(input) as { code: string }).code }));
  const rejected = [
    "",
    "FLG-7K2-QX",
    "FLG-7K2-QXMM",
    "FLG-7K2-QX!",
    "FLG-7K2-QX" + ch(0x416),
    "XYZ-7K2-QXM",
    "FLG/7K2/QXM",
    "7K2QX" + ch(0x1f600),
  ].map((input) => ({ input, ...(normalizeJoinCode(input) as { reason: string }) }));
  const generated = [
    "000102030405",
    "1f3f5f7f9fbf",
    "ffffffffffff",
    "20e0a1c2d3e4",
  ].map((randomBytesHex) => ({
    randomBytesHex,
    code: generateJoinCode((bytes) => bytes.set(Uint8Array.from(randomBytesHex.match(/../g)!, (pair) => Number.parseInt(pair, 16)))),
  }));

  // test-keys.json
  const keysVector = {
    warning: TEST_ONLY,
    keys: [keys.witness, keys.other].map(({ name, seedHex, publicKey, keyId, record }) => ({ name, seedHex, publicKey, keyId, record })),
  };

  // witness.json
  const witnessVector = {
    warning: TEST_ONLY,
    description:
      "The interview in event-chain.json witnessed with test key 1. Sharing was paused from 09:03:20.500 to 09:04:59.500, so seq 8 arrived first as a digest and its content later.",
    trustedKeys: trusted,
    events,
    receipts: await Promise.all(
      base.receipts.map(async (receipt) => {
        const bytes = signingBytes(receipt);
        return { receipt, signingInput: new TextDecoder().decode(bytes), receiptHash: await receiptHash(receipt) };
      }),
    ),
    certificate: { certificate: base.certificate, signingInput: new TextDecoder().decode(signingBytes(base.certificate!)) },
    bundleWitness: base,
  };

  // tamper.json
  const cases: TamperCase[] = [];
  const add = async (
    c: Omit<TamperCase, "expected" | "events"> & { events: ReadonlyArray<FledgeEvent>; expected?: Partial<TamperCase["expected"]> },
  ) => {
    const keysToUse = c.trustedKeys ?? trusted;
    const result = await verifyWitness(c.events, c.witness, keysToUse);
    const trust = await assessTrust({ events: c.events, witness: c.witness, trustedKeys: keysToUse });
    const expected: TamperCase["expected"] = {
      ok: result.ok,
      code: result.failure?.code ?? null,
      seq: result.failure?.seq ?? null,
      level: trust.level,
      ...(result.ok ? { lateSeqs: result.late.map((late) => late.seq), unwitnessedSeqs: [...result.unwitnessedSeqs] } : {}),
    };
    // The case states what it expects; building it fails if the code disagrees.
    for (const [field, value] of Object.entries(c.expected ?? {})) {
      if (JSON.stringify((expected as Record<string, unknown>)[field]) !== JSON.stringify(value)) {
        throw new Error(`tamper case ${c.name}: expected ${field} ${JSON.stringify(value)}, got ${JSON.stringify((expected as Record<string, unknown>)[field])}`);
      }
    }
    // Unchanged inputs are written as "base" to keep the file small.
    const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
    cases.push({
      name: c.name,
      description: c.description,
      events: same(c.events, events) ? "base" : c.events,
      witness: same(c.witness, base) ? "base" : c.witness,
      ...(c.trustedKeys ? { trustedKeys: c.trustedKeys } : {}),
      expected,
    });
  };

  await add({ name: "untouched", description: "The base interview, unchanged.", events, witness: base, expected: { ok: true, level: "witnessed", lateSeqs: [], unwitnessedSeqs: [] } });

  const edited = clone(events);
  (edited[4]!.data as Record<string, Json>).additions = 1;
  await add({ name: "event_changed", description: "Event 4's data changed; hashes left alone.", events: edited, witness: base, expected: { code: "event_altered", seq: 4, level: "self-recorded" } });

  await add({ name: "event_changed_and_rehashed", description: "Event 4's data changed and every hash from there on recomputed, so the log's own chain holds.", events: await rehash(edited), witness: base, expected: { code: "event_mismatch", seq: 4, level: "self-recorded" } });

  const reordered = clone(base);
  [reordered.receipts[5], reordered.receipts[6]] = [reordered.receipts[6]!, reordered.receipts[5]!];
  await add({ name: "receipts_reordered", description: "Receipts 5 and 6 swapped.", events, witness: reordered, expected: { code: "receipt_sequence", seq: 5 } });

  const dropped = clone(base);
  dropped.receipts.splice(6, 1);
  await add({ name: "receipt_dropped", description: "Receipt 6 removed.", events, witness: dropped, expected: { code: "receipt_sequence", seq: 6 } });

  const truncated = clone(base);
  truncated.receipts.pop();
  await add({ name: "last_receipt_dropped", description: "The last receipt removed; the certificate still counts it.", events, witness: truncated, expected: { code: "certificate_mismatch", seq: null } });

  const altered = clone(base);
  altered.receipts[3]!.receivedAt = at(51);
  await add({ name: "receipt_altered", description: "Receipt 3's receivedAt changed; its signature no longer matches.", events, witness: altered, expected: { code: "bad_signature", seq: 3 } });

  const wrongKey = clone(base);
  const { sig: _unused, ...certificateBody } = base.certificate!;
  wrongKey.certificate = await signCertificate({ ...certificateBody, keyId: keys.other.keyId }, keys.other.seed);
  await add({ name: "certificate_wrong_key", description: "The certificate re-signed with test key 2, which is not trusted.", events, witness: wrongKey, expected: { code: "unknown_key", seq: null } });

  await add({ name: "key_revoked", description: "Test key 1 is marked revoked in the trusted keys.", events, witness: base, trustedKeys: [{ ...key.record, status: "revoked" }], expected: { code: "key_not_valid", seq: null } });

  await add({ name: "key_window", description: "Test key 1 stopped signing before the interview ended.", events, witness: base, trustedKeys: [{ ...key.record, status: "retired", notAfter: at(1000) }], expected: { code: "key_not_valid", seq: null } });

  await add({ name: "event_dropped", description: "The final session.end event removed from the log.", events: events.slice(0, -1), witness: base, expected: { code: "event_missing", seq: 12 } });

  const noCert = { ...clone(base), certificate: null };
  await add({ name: "no_certificate", description: "Receipts but no certificate.", events, witness: noCert, expected: { code: "no_certificate", level: "self-recorded" } });

  const malformed = clone(base) as unknown as { receipts: Record<string, unknown>[] };
  delete malformed.receipts[2]!.sig;
  await add({ name: "malformed", description: "Receipt 2 has no signature field.", events, witness: malformed, expected: { code: "malformed" } });

  // A fork: the service receives a second, different event 6.
  const forkedSix = clone(events[6]!);
  (forkedSix.data as Record<string, Json>).output = "ok 1 - refunds 100.05\n";
  forkedSix.hash = await eventHash(forkedSix);
  const forkWitness = await witness({
    events,
    steps: [...normalSteps(7), { kind: "other", event: forkedSix, atS: 170 }],
    consentHash,
    signer: signer(key),
  });
  await add({ name: "fork", description: "The service got two different events with seq 6 and stopped witnessing.", events, witness: forkWitness, expected: { code: "witness_broken", seq: 6, level: "self-recorded" } });

  const otherConsent = consentDescriptor(key.keyId, { retentionDays: 90 });
  const consentWitness = await witness({ events, steps: normalSteps(), consentHash: await hashConsent(otherConsent), signer: signer(key) });
  await add({ name: "consent_mismatch", description: "The service recorded consent to a descriptor (90 days retention) other than the one in the log (30 days).", events, witness: consentWitness, expected: { code: "consent_mismatch", seq: 1 } });

  // Trust cases: these verify, and the level shows what they mean.
  const onTime = (seqs: ReadonlyArray<number>): Step[] => seqs.map((seq) => ({ kind: "event", seq, atS: SECONDS[seq]! + 0.4 }));
  const lateWitness = await witness({
    events,
    steps: [
      ...onTime([0, 1, 2, 3, 4]),
      { kind: "disconnect", atS: 125 },
      { kind: "reconnect", atS: 599 },
      ...[5, 6, 7, 8, 9, 10].map((seq): Step => ({ kind: "event", seq, atS: 600 + seq / 10 })),
      ...onTime([11, 12]),
    ],
    consentHash,
    signer: signer(key),
  });
  await add({
    name: "late_events",
    description: "The candidate was offline from 09:02:05 to 09:09:59; events 5 to 10 reached the witness at 09:10:00 or later. Still witnessed, with a caveat.",
    events,
    witness: lateWitness,
    expected: { ok: true, level: "witnessed", lateSeqs: [5, 6, 7, 8, 9, 10] },
  });

  // The candidate's clock runs 10 minutes fast. The service measured it, so nothing is late.
  const skewWitness = await witness({
    events,
    steps: normalSteps().map((step) =>
      step.kind === "event" || step.kind === "digest" ? { ...step, atS: step.atS - 600, offsetMs: 600_000 } : { ...step, atS: step.atS - 600 },
    ),
    consentHash,
    signer: signer(key),
  });
  await add({
    name: "clock_ahead",
    description: "The candidate's clock is 10 minutes ahead of the service's; receipts carry clockOffsetMs 600000, so no event is late.",
    events,
    witness: skewWitness,
    expected: { ok: true, level: "witnessed", lateSeqs: [] },
  });

  const tailWitness = await witness({ events, steps: normalSteps(10), consentHash, signer: signer(key), endS: 310 });
  await add({ name: "unwitnessed_work", description: "The certificate covers events 0 to 9; the commit (10) and the end never reached the witness.", events, witness: tailWitness, expected: { ok: true, level: "self-recorded", unwitnessedSeqs: [10, 11, 12] } });

  const endWitness = await witness({ events, steps: normalSteps(12), consentHash, signer: signer(key) });
  await add({ name: "unwitnessed_session_end", description: "Only session.end, written after the room closed, is unwitnessed.", events, witness: endWitness, expected: { ok: true, level: "witnessed", unwitnessedSeqs: [12] } });

  // hygiene.json: event sanitising (redaction and the 16 KB cut), and descriptors it would change.
  const fake = (prefix: string, length: number) => (prefix + "aB3dE5fG7hJ9kL1mN2pQ4rS6tU8vW0xY2zA4cD6eF8gH0jK2").slice(0, length);
  const textCases: [string, string][] = [
    ["ordinary text is left alone", "Fix the refund rounding; keep the API. Café, 中文."],
    ["a private key block", "before\n-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA\nabc\n-----END RSA PRIVATE KEY-----\nafter"],
    ["a private key block with no end runs to the end of the text, final newline included", "key: -----BEGIN PRIVATE KEY-----\nMIIEowIBAAKCAQEA\n"],
    ["a Bearer authorization value", "Authorization: Bearer abcdefghijklmnop123"],
    ["Basic, any letter case", "authorization: basic dXNlcjpwYXNzd29yZDEy"],
    ["sk- keys, including sk-ant- and sk-proj-", `${fake("sk-ant-", 31)} and ${fake("sk-proj-", 30)} and ${fake("sk-", 25)}`],
    ["GitHub tokens", `${fake("ghp_", 40)} ${fake("github_pat_", 45)}`],
    ["AWS access key ids", "AKIAABCDEFGHIJKLMNOP and ASIAABCDEFGHIJKLMNOP"],
    ["Slack tokens", "xoxb-1234567890-abcdef"],
    ["Google API keys", fake("AIza", 39)],
    ["Stripe-style keys", `${fake("sk_live_", 24)} ${fake("pk_test_", 24)}`],
    ["assignments with a long value containing a digit", `api_key = "abc123def456ghi" PASSWORD: hunter2hunter2x9 x.secret_token='zz9zz9zz9zz9'`],
    ["assignments too short, or without a digit, stay", "token=short1 secret=abcdefghijklmnop password: correcthorsebattery"],
    ["word boundaries are ASCII: a letter like é before a key is not a word character", "éAKIAABCDEFGHIJKLMNOP"],
    ["\\s is JavaScript's: no-break space counts as space", `Bearer${ch(0xa0)}abcdefghijklmnop123`],
    ["a line separator ends an assignment's value", `password=abc123def456${ch(0x2028)}tail`],
    ["case folding is ASCII only: long s is not s", `${ch(0x17f)}ecret=abc123def456ghi`],
    ["the 16 KB cut counts UTF-16 code units", "a".repeat(16 * 1024 + 1)],
    ["the cut may split a surrogate pair, leaving a lone surrogate", `${"a".repeat(16 * 1024 - 1)}${ch(0x1f600)}`],
    ["redaction happens before the cut", `${"a".repeat(16 * 1024 - 10)} token=abc123def456ghi`],
  ];
  const hygieneTexts = textCases.map(([name, text]) => {
    const sanitized = (sanitizeData({ text }) as { text: string }).text;
    if (sanitized !== truncateText(redactSecrets(text))) throw new Error(`hygiene case ${name}: sanitizeData disagrees with redact then cut`);
    return { name, text, sanitized, unchanged: sanitized === text };
  });
  const hygieneDescriptors = [
    ["the interview in the other vectors survives", consent],
    [
      "a token in the task summary would be redacted",
      consentDescriptor(key.keyId, { task: { title: "Rotate the API key", summary: "The old one was api_key=abc123def456ghi; replace it.", timeLimitMinutes: 30 } }),
    ],
    [
      "a key-shaped display name would be redacted",
      consentDescriptor(key.keyId, {
        participants: [
          { id: "p_cand", role: "candidate", displayName: "Sam Rivera" },
          { id: "p_int1", role: "interviewer", displayName: fake("sk-ant-", 31) },
        ],
      }),
    ],
    [
      "Bearer in the agent policy would be redacted",
      consentDescriptor(key.keyId, { agentPolicy: { summary: "Use the agent with Bearer abcdefghijklmnop123 as its token.", allowed: ["claude"] } }),
    ],
  ] as const;
  const hygieneVector = {
    description:
      "Event sanitising, which runs on every event before it is hashed. texts: sanitize(text) gives sanitized (secret redaction, then the 16 KB cut, which counts UTF-16 code units). descriptors: a consent descriptor survives when sanitising every string value in it changes nothing; changed lists the dotted paths that would change. Path scrubbing also applies in the app but depends on the candidate's machine, so it is not covered here.",
    patterns:
      "JavaScript regular expressions without the u flag: \\b, \\d and case folding are ASCII-only, while \\s is Unicode whitespace (including U+00A0, U+2028 and U+FEFF), and $ without the m flag matches only at the very end. Python: compile with re.ASCII and write \\s as an explicit class, and use \\Z for $. See packages/core/src/hygiene.ts.",
    texts: hygieneTexts,
    descriptors: hygieneDescriptors.map(([name, descriptor]) => {
      const check = checkDescriptorSanitizing(descriptor);
      return { name, descriptor, survives: check.ok, changed: check.changed };
    }),
  };

  return {
    "hygiene.json": hygieneVector,
    "canonical-json.json": { description: "Canonical JSON: parse inputJson, canonicalise, and compare with canonical, its UTF-8 bytes (hex) and their sha256.", cases: canonicalCases },
    "event-chain.json": chainVector,
    "consent.json": {
      description:
        "Consent descriptor hashes: sha256 hex of the UTF-8 canonical JSON of the descriptor. Every descriptor in cases parses strictly; every one in rejected must be refused by a strict parser (each differs from a valid one only in company).",
      cases: consentCases,
      rejected: consentRejected,
    },
    "join-codes.json": {
      description: "normalizeJoinCode(input) gives code, or rejects with reason. generateJoinCode with the given six random bytes gives code.",
      valid,
      rejected,
      generated,
    },
    "test-keys.json": keysVector,
    "witness.json": witnessVector,
    "tamper.json": {
      warning: TEST_ONLY,
      description:
        "For each case: events and witness are the case's own, or baseEvents and baseWitness when the case says \"base\". Run verifyWitness(events, witness, case.trustedKeys ?? trustedKeys). expected.code and expected.seq name the first failure (null when ok). expected.level is the trust level from assessTrust (the app computes it; the service does not need to).",
      trustedKeys: trusted,
      baseEvents: events,
      baseWitness: base,
      cases,
    },
  };
}

/** The files as they are written: two-space JSON with a final newline. */
export const vectorFileText = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

if (import.meta.main && process.argv.includes("--write")) {
  const { writeFileSync } = await import("node:fs");
  const { join } = await import("node:path");
  const dir = join(import.meta.dirname, "..", "..", "test-vectors");
  for (const [name, value] of Object.entries(await buildTestVectors())) {
    writeFileSync(join(dir, name), vectorFileText(value));
    console.log(`wrote ${name}`);
  }
}
