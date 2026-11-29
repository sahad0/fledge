// The witnessed log: signed receipts the rooms service issues as each event arrives, and the
// certificate it issues at the end. Signing takes a private key (only the service signs);
// verification needs only public keys and works offline, in Node and in a browser.
// docs/room-protocol.md specifies every byte; keep the two in step.
import { z } from "zod";

import { canonicalJson } from "../canonicalJson.ts";
import type { FledgeEvent as FledgeEventType } from "../events.ts";
import { hashConsent, IsoTime, ParticipantRole, RecordedConsentDescriptor, RoomId } from "./consent.ts";
import {
  ed25519PublicKey,
  ed25519Sign,
  ed25519Verify,
  eventHash,
  fromBase64Url,
  sha256HexAsync,
  toBase64Url,
  utf8,
  witnessKeyId,
} from "./crypto.ts";

export const Hex64 = z.string().regex(/^[0-9a-f]{64}$/);
export const KeyId = z.string().regex(/^[0-9a-f]{16}$/);
/** 64-byte Ed25519 signature, base64url without padding (86 characters). */
export const Signature = z.string().regex(/^[A-Za-z0-9_-]{86}$/);
/** 32-byte Ed25519 public key, base64url without padding (43 characters). */
export const PublicKeyText = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const Seq = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const SafeInt = z.number().int().min(Number.MIN_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER);
const SessionId = z.string().min(1).max(128);

/** An event arriving more than this long after its own timestamp (clock offset applied) is late. */
export const LATE_AFTER_MS = 30_000;
/** A candidate clock further than this from the service's is worth a caveat. */
export const CLOCK_WARN_MS = 120_000;

// Keys -------------------------------------------------------------------------------------------

export const WitnessPublicKey = z.strictObject({
  keyId: KeyId,
  alg: z.literal("Ed25519"),
  publicKey: PublicKeyText,
  /** The key signs nothing dated before this. */
  notBefore: IsoTime,
  /** The key signs nothing dated after this; null while it is current. */
  notAfter: IsoTime.nullable(),
  /** `revoked`: never trust anything it signed. `retired`: still verifies what it signed in its window. */
  status: z.enum(["active", "retired", "revoked"]),
});
export type WitnessPublicKey = z.infer<typeof WitnessPublicKey>;

/** What a service publishes at `/.well-known/fledge-witness-keys.json`. */
export const WitnessKeySet = z.strictObject({
  format: z.literal("fledge.witness-keys"),
  v: z.literal(1),
  service: z.string().min(1).max(100),
  keys: z.array(WitnessPublicKey).min(1).max(32),
});
export type WitnessKeySet = z.infer<typeof WitnessKeySet>;

/** The service's signing key. `seed` is the 32-byte Ed25519 private key. Never leaves the service. */
export interface WitnessSigner {
  readonly keyId: string;
  readonly seed: Uint8Array;
}

export async function signerFromSeed(seed: Uint8Array): Promise<WitnessSigner & { publicKey: string }> {
  const raw = await ed25519PublicKey(seed);
  return { keyId: await witnessKeyId(raw), seed, publicKey: toBase64Url(raw) };
}

// Receipts ---------------------------------------------------------------------------------------

export const RECEIPT_KIND = "fledge.witness.receipt";
export const CERTIFICATE_KIND = "fledge.witness.certificate";

export const ReceiptBody = z.strictObject({
  v: z.literal(1),
  kind: z.literal(RECEIPT_KIND),
  interviewId: RoomId,
  /** The Fledge session id the events carry. */
  session: SessionId,
  seq: Seq,
  eventHash: Hex64,
  /** The event's `prev` as received: the previous event's hash, null for seq 0. */
  prev: Hex64.nullable(),
  /** `full`: the service had the event and recomputed its hash. `digest`: only the hash (paused). */
  mode: z.enum(["full", "digest"]),
  /** When the service first received this seq, in the service's clock. */
  receivedAt: IsoTime,
  /** The service's estimate of candidate clock minus service clock, in ms, when it received it. */
  clockOffsetMs: SafeInt,
  /** Receipt hash of the receipt for seq - 1; null for seq 0. */
  prevReceipt: Hex64.nullable(),
  keyId: KeyId,
});
export type ReceiptBody = z.infer<typeof ReceiptBody>;

export const WitnessReceipt = ReceiptBody.extend({ sig: Signature });
export type WitnessReceipt = z.infer<typeof WitnessReceipt>;

// Certificate ------------------------------------------------------------------------------------

export const END_REASONS = ["interviewer_ended", "candidate_left", "expired", "service_ended"] as const;
export const EndReason = z.enum(END_REASONS);
export type EndReason = z.infer<typeof EndReason>;

const SeqRange = z.tuple([Seq, Seq]);

export const CertificateBody = z.strictObject({
  v: z.literal(1),
  kind: z.literal(CERTIFICATE_KIND),
  interviewId: RoomId,
  session: SessionId,
  /** The service's name, as in the consent descriptor. */
  service: z.string().min(1).max(100),
  /** Where the work ran. v1 rooms are always `candidate-machine`; `hosted` is reserved. */
  environment: z.enum(["candidate-machine", "hosted"]),
  status: z.enum(["complete", "broken"]),
  /** Why witnessing stopped; null when complete. */
  broken: z
    .strictObject({
      reason: z.enum(["fork", "chain_broken"]),
      seq: Seq,
      detail: z.string().max(500),
    })
    .nullable(),
  consentHash: Hex64,
  consentedAt: IsoTime,
  liveAt: IsoTime,
  endedAt: IsoTime,
  endReason: EndReason,
  /** Events witnessed: seqs 0 to eventCount - 1, one receipt each. */
  eventCount: Seq,
  headSeq: Seq.nullable(),
  headHash: Hex64.nullable(),
  /** Receipt hash of the last receipt; null when there are none. */
  receiptHead: Hex64.nullable(),
  /** Inclusive seq ranges the service saw only as hashes and never received the content of. */
  digestOnly: z.array(SeqRange).max(10_000),
  pauses: z
    .array(
      z.strictObject({
        startedAt: IsoTime,
        endedAt: IsoTime.nullable(),
        eventsWhilePaused: Seq,
      }),
    )
    .max(10_000),
  /** Times the candidate's connection was gone, in the service's clock. */
  disconnects: z.array(z.strictObject({ startedAt: IsoTime, endedAt: IsoTime.nullable() })).max(10_000),
  /** Everyone who was ever admitted to the room. */
  participants: z
    .array(
      z.strictObject({
        id: RoomId,
        role: ParticipantRole,
        displayName: z.string().min(1).max(64),
        joinedAt: IsoTime,
        leftAt: IsoTime.nullable(),
      }),
    )
    .max(200),
  issuedAt: IsoTime,
  keyId: KeyId,
});
export type CertificateBody = z.infer<typeof CertificateBody>;

export const WitnessCertificate = CertificateBody.extend({ sig: Signature });
export type WitnessCertificate = z.infer<typeof WitnessCertificate>;

/** The optional `witness` section of a report bundle. The consent descriptor is in the log itself. */
export const BundleWitness = z.strictObject({
  format: z.literal("fledge.witness"),
  v: z.literal(1),
  receipts: z.array(WitnessReceipt),
  certificate: WitnessCertificate.nullable(),
});
export type BundleWitness = z.infer<typeof BundleWitness>;

// Signing ----------------------------------------------------------------------------------------

/** The exact bytes signed: UTF-8 of the canonical JSON of the object without `sig`. */
export function signingBytes(signed: ReceiptBody | CertificateBody | WitnessReceipt | WitnessCertificate): Uint8Array {
  const { sig: _sig, ...body } = signed as Record<string, unknown>;
  return utf8(canonicalJson(body));
}

/** sha256 hex of a receipt's signing bytes; the next receipt's `prevReceipt`. */
export const receiptHash = (receipt: ReceiptBody | WitnessReceipt): Promise<string> =>
  sha256HexAsync(signingBytes(receipt));

export async function signReceipt(body: ReceiptBody, privateKeySeed: Uint8Array): Promise<WitnessReceipt> {
  const checked = ReceiptBody.parse(body);
  return { ...checked, sig: toBase64Url(await ed25519Sign(privateKeySeed, signingBytes(checked))) };
}

export async function signCertificate(body: CertificateBody, privateKeySeed: Uint8Array): Promise<WitnessCertificate> {
  const checked = CertificateBody.parse(body);
  return { ...checked, sig: toBase64Url(await ed25519Sign(privateKeySeed, signingBytes(checked))) };
}

export type KeyCheck = "ok" | "unknown_key" | "key_not_valid" | "bad_signature";

/** Whether `key` may vouch for something dated `at`: not revoked, and `at` inside its window. */
export const keyValidAt = (key: WitnessPublicKey, at: string): boolean =>
  key.status !== "revoked" && key.notBefore <= at && (key.notAfter === null || at <= key.notAfter);

/**
 * Checks one signed object against the trusted keys. A trusted key whose `keyId` is not the id of
 * its public key is ignored. `at` is the time the object is dated: `receivedAt` or `issuedAt`.
 */
export async function checkSignature(
  signed: WitnessReceipt | WitnessCertificate,
  at: string,
  trustedKeys: ReadonlyArray<WitnessPublicKey>,
): Promise<KeyCheck> {
  let key: WitnessPublicKey | undefined;
  let raw: Uint8Array | undefined;
  for (const candidate of trustedKeys) {
    if (candidate.keyId !== signed.keyId) continue;
    try {
      const bytes = fromBase64Url(candidate.publicKey);
      if ((await witnessKeyId(bytes)) !== candidate.keyId) continue;
      key = candidate;
      raw = bytes;
      break;
    } catch {
      continue;
    }
  }
  if (key === undefined || raw === undefined) return "unknown_key";
  if (!keyValidAt(key, at)) return "key_not_valid";
  let sig: Uint8Array;
  try {
    sig = fromBase64Url(signed.sig);
  } catch {
    return "bad_signature";
  }
  return (await ed25519Verify(raw, signingBytes(signed), sig)) ? "ok" : "bad_signature";
}

// Verification -----------------------------------------------------------------------------------

export const WITNESS_FAILURES = [
  "malformed",
  "no_certificate",
  "unknown_key",
  "key_not_valid",
  "bad_signature",
  "witness_broken",
  "wrong_session",
  "receipt_sequence",
  "receipt_chain_broken",
  "certificate_mismatch",
  "event_missing",
  "event_altered",
  "event_mismatch",
  "consent_mismatch",
] as const;
export type WitnessFailureCode = (typeof WITNESS_FAILURES)[number];

export interface WitnessFailure {
  readonly code: WitnessFailureCode;
  /** The event seq the failure is about; null when it is about the section or the certificate. */
  readonly seq: number | null;
  readonly message: string;
}

export interface LateEvent {
  readonly seq: number;
  /** How long after its own (offset-corrected) timestamp the service received it; null if `ts` is unreadable. */
  readonly lateMs: number | null;
}

export interface WitnessVerification {
  readonly ok: boolean;
  readonly failure: WitnessFailure | null;
  /** Set when the section parsed, even when verification then failed. */
  readonly certificate: WitnessCertificate | null;
  /** Seq of the last witnessed event; null when none. */
  readonly witnessedThroughSeq: number | null;
  /** Seqs of events in the log after the witnessed ones. */
  readonly unwitnessedSeqs: ReadonlyArray<number>;
  readonly late: ReadonlyArray<LateEvent>;
  /** Events stamped more than `LATE_AFTER_MS` after the service received them: a clock problem. */
  readonly aheadSeqs: ReadonlyArray<number>;
  /** Largest absolute clock offset in any receipt, in ms. */
  readonly maxClockOffsetMs: number;
}

const failed = (
  code: WitnessFailureCode,
  seq: number | null,
  message: string,
  certificate: WitnessCertificate | null = null,
): WitnessVerification => ({
  ok: false,
  failure: { code, seq, message },
  certificate,
  witnessedThroughSeq: null,
  unwitnessedSeqs: [],
  late: [],
  aheadSeqs: [],
  maxClockOffsetMs: 0,
});

const KEY_MESSAGES: Record<Exclude<KeyCheck, "ok">, string> = {
  unknown_key: "is signed with a key this copy of Fledge does not trust",
  key_not_valid: "is signed with a key that was revoked or not valid at that time",
  bad_signature: "has a signature that does not match its content",
};

const timeMs = (iso: string): number | null => {
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
};

/**
 * Checks a bundle's witness section against its events, in the order docs/room-protocol.md gives,
 * and reports the first failure. `events` must be the bundle's events in seq order.
 */
export async function verifyWitness(
  events: ReadonlyArray<FledgeEventType>,
  section: unknown,
  trustedKeys: ReadonlyArray<WitnessPublicKey>,
): Promise<WitnessVerification> {
  // 1. Shape.
  const parsed = BundleWitness.safeParse(section);
  if (!parsed.success) return failed("malformed", null, "The witness section is not in the expected format.");
  const { receipts, certificate } = parsed.data;
  // 2. A certificate.
  if (certificate === null) {
    return failed("no_certificate", null, "The witness section has receipts but no closing certificate.");
  }
  // 3. Its signature.
  const certCheck = await checkSignature(certificate, certificate.issuedAt, trustedKeys);
  if (certCheck !== "ok") return failed(certCheck, null, `The witness certificate ${KEY_MESSAGES[certCheck]}.`, certificate);
  // 4. Its status.
  if (certificate.status === "broken") {
    const broken = certificate.broken;
    return failed(
      "witness_broken",
      broken?.seq ?? null,
      broken?.reason === "fork"
        ? `The witness saw two different versions of event ${broken.seq} and stopped witnessing.`
        : `The witness stopped at event ${broken?.seq ?? "?"}: ${broken?.detail ?? "the log broke"}.`,
      certificate,
    );
  }
  // 5. Each receipt: signature, session, position, chain.
  const hashes: string[] = [];
  let maxClockOffsetMs = 0;
  for (const [index, receipt] of receipts.entries()) {
    const check = await checkSignature(receipt, receipt.receivedAt, trustedKeys);
    if (check !== "ok") return failed(check, receipt.seq, `The receipt for event ${receipt.seq} ${KEY_MESSAGES[check]}.`, certificate);
    if (receipt.interviewId !== certificate.interviewId || receipt.session !== certificate.session) {
      return failed("wrong_session", receipt.seq, `The receipt for event ${receipt.seq} belongs to another interview or session.`, certificate);
    }
    if (receipt.seq !== index) {
      return failed("receipt_sequence", index, `The receipt for event ${index} is missing, duplicated or out of order.`, certificate);
    }
    const previous = receipts[index - 1];
    if (receipt.prevReceipt !== (index === 0 ? null : hashes[index - 1]) || receipt.prev !== (previous?.eventHash ?? null)) {
      return failed("receipt_chain_broken", index, `The receipt for event ${index} does not follow the one before it.`, certificate);
    }
    hashes.push(await receiptHash(receipt));
    maxClockOffsetMs = Math.max(maxClockOffsetMs, Math.abs(receipt.clockOffsetMs));
  }
  // 6. The certificate covers exactly these receipts.
  const last = receipts.at(-1);
  if (
    certificate.eventCount !== receipts.length ||
    certificate.headSeq !== (last?.seq ?? null) ||
    certificate.headHash !== (last?.eventHash ?? null) ||
    certificate.receiptHead !== (hashes.at(-1) ?? null)
  ) {
    return failed("certificate_mismatch", null, "The witness certificate does not match its receipts.", certificate);
  }
  // 7. The log's events are the witnessed ones.
  const late: LateEvent[] = [];
  const aheadSeqs: number[] = [];
  for (const [index, receipt] of receipts.entries()) {
    const event = events[index];
    if (event === undefined || event.seq !== index) {
      return failed("event_missing", index, `Event ${index} was witnessed but is not in the log.`, certificate);
    }
    if (event.session !== certificate.session) {
      return failed("wrong_session", index, `Event ${index} belongs to another session.`, certificate);
    }
    if ((await eventHash(event)) !== event.hash) {
      return failed("event_altered", index, `Event ${index} was changed after it was recorded.`, certificate);
    }
    if (event.hash !== receipt.eventHash || event.prev !== receipt.prev) {
      return failed("event_mismatch", index, `Event ${index} is not the event the witness received.`, certificate);
    }
    const tsMs = timeMs(event.ts);
    const receivedMs = timeMs(receipt.receivedAt)!;
    const lateMs = tsMs === null ? null : receivedMs - (tsMs - receipt.clockOffsetMs);
    if (lateMs === null || lateMs > LATE_AFTER_MS) late.push({ seq: index, lateMs });
    else if (lateMs < -LATE_AFTER_MS) aheadSeqs.push(index);
  }
  // 8. The consent the log records is the consent the certificate names.
  const joined = events.slice(0, receipts.length).find((event) => event.type === "room.joined");
  const consentFailure = await checkConsent(joined, certificate);
  if (consentFailure !== null) return failed("consent_mismatch", joined?.seq ?? null, consentFailure, certificate);

  return {
    ok: true,
    failure: null,
    certificate,
    witnessedThroughSeq: last?.seq ?? null,
    unwitnessedSeqs: events.slice(receipts.length).map((event) => event.seq),
    late,
    aheadSeqs,
    maxClockOffsetMs,
  };
}

async function checkConsent(joined: FledgeEventType | undefined, certificate: WitnessCertificate): Promise<string | null> {
  if (joined === undefined) return "The witnessed log has no room.joined event recording the candidate's consent.";
  const data = joined.data;
  if (data.consentHash !== certificate.consentHash || data.interviewId !== certificate.interviewId) {
    return "The consent recorded in the log is not the consent the witness certificate names.";
  }
  // The recorded form: a log from before company verification existed still verifies.
  const descriptor = RecordedConsentDescriptor.safeParse(data.consent);
  if (!descriptor.success || (await hashConsent(descriptor.data)) !== certificate.consentHash) {
    return "The consent descriptor in the log does not match its recorded hash.";
  }
  return null;
}
