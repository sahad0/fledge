// How far a report's log can be trusted, in three honest levels, with the reasons in plain words.
import type { FledgeEvent } from "../events.ts";
import type { ReportTrust } from "../report.ts";
import { eventHash } from "./crypto.ts";
import { CLOCK_WARN_MS, LATE_AFTER_MS, verifyWitness, type WitnessPublicKey, type WitnessVerification } from "./witness.ts";

/**
 * - `self-recorded`: recorded on the candidate's own machine; nobody else saw it happen.
 * - `witnessed-unknown-service`: a rooms service signed for every event, but not one whose keys
 *   are pinned in this copy of Fledge. Its keys came from the service itself, so the signatures
 *   show only that whoever runs it received the events; anyone can run one, the candidate too.
 * - `witnessed`: a rooms service whose keys are pinned in this copy of Fledge received every event
 *   as it was recorded and signed for it. It proves when each event existed and that none changed
 *   since; not that the work happened as shown.
 * - `hosted`: reserved for work done on machines the service runs. Nothing issues it in v1.
 */
export type TrustLevel = "self-recorded" | "witnessed-unknown-service" | "witnessed" | "hosted";
export const TRUST_LEVELS: ReadonlyArray<TrustLevel> = ["self-recorded", "witnessed-unknown-service", "witnessed", "hosted"];

/** A rooms service whose keys are not pinned: the user pointed Fledge at it, and its keys were fetched from it. */
export interface UnpinnedService {
  /** Where its keys came from, such as `https://rooms.example.com`. */
  readonly origin: string;
  /** Its published key set, as fetched. */
  readonly keys: ReadonlyArray<WitnessPublicKey>;
}

export interface TrustAssessment {
  readonly level: TrustLevel;
  /** Why the log has this level and not a higher one. */
  readonly reasons: ReadonlyArray<string>;
  /** What weakens the level without removing it. Empty when nothing does. */
  readonly caveats: ReadonlyArray<string>;
  /** The witness check behind the level; null when there was no witness section. */
  readonly witness: WitnessVerification | null;
  /** Whether the witness section verified, could not be checked here, or failed its check. */
  readonly check: WitnessCheck;
  /**
   * Whose keys the witness verified with: `pinned` (built into this copy of Fledge) or an
   * unpinned service and its origin. Null when nothing verified.
   */
  readonly signedBy: { readonly pinned: true; readonly origin: null } | { readonly pinned: false; readonly origin: string } | null;
}

export interface TrustInput {
  /** The log in seq order. */
  readonly events: ReadonlyArray<FledgeEvent>;
  /** A bundle's `witness` section as found (unknown JSON); null or undefined when there is none. */
  readonly witness?: unknown;
  /** The witness keys this copy of Fledge trusts (pinned in the app, never taken from the bundle). */
  readonly trustedKeys: ReadonlyArray<WitnessPublicKey>;
  /**
   * Services the user pointed this copy at, with keys fetched from them. Tried only when the
   * pinned keys do not know the signing key; a log they verify is never plain `witnessed`.
   */
  readonly unpinnedServices?: ReadonlyArray<UnpinnedService>;
}

export const SELF_RECORDED_REASON = "Recorded on the candidate's own machine. No third party witnessed it.";

/**
 * What became of the witness section:
 * - `none`: there was none (or the log's own tamper check failed first).
 * - `verified`: it verified.
 * - `unchecked`: this copy of Fledge has no key for the service that signed it, so it could not
 *   check it at all. Nothing is known to be wrong; nothing is vouched for either.
 * - `failed`: it was checked and something does not hold (an altered event, a bad signature, a
 *   broken receipt chain, a revoked key...).
 */
export type WitnessCheck = "none" | "verified" | "unchecked" | "failed";

/** The certificate is signed with a key this copy does not know: it cannot be checked, which is not a failed check. */
export const isUncheckable = (failure: { readonly code: string; readonly seq: number | null } | null | undefined): boolean =>
  failure?.code === "unknown_key" && failure.seq === null;

/** A report's `check`, also for reports saved before the field existed. */
export function witnessCheckOf(trust: Pick<ReportTrust, "level" | "failure"> & { readonly check?: WitnessCheck }): WitnessCheck {
  if (trust.check !== undefined) return trust.check;
  if (trust.failure !== null) return isUncheckable(trust.failure) ? "unchecked" : "failed";
  return trust.level === "self-recorded" ? "none" : "verified";
}

export const UNCHECKED_REASON =
  "This copy of Fledge cannot check the witness: it does not know the rooms service that signed this log, so it has no key to check the signatures with. The log itself is intact: its own tamper check passed. Without a witness it can check, Fledge counts the log as self-recorded.";

/** The part of an assessment a report carries. */
export function reportTrust(assessment: TrustAssessment): ReportTrust {
  const certificate = assessment.witness?.certificate ?? null;
  return {
    level: assessment.level,
    reasons: assessment.reasons,
    caveats: assessment.caveats,
    failure: assessment.witness?.failure ?? null,
    check: assessment.check,
    signedBy:
      assessment.signedBy === null || certificate === null
        ? null
        : { service: certificate.service, pinned: assessment.signedBy.pinned, origin: assessment.signedBy.origin },
  };
}

const plural =(count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

/** The first seq whose seq, `prev` or `hash` does not hold; null when the chain holds. */
export async function findChainBreakAsync(events: ReadonlyArray<FledgeEvent>): Promise<number | null> {
  let prev: string | null = null;
  for (const [index, event] of events.entries()) {
    if (event.seq !== index || event.prev !== prev || event.hash !== (await eventHash(event))) return event.seq;
    prev = event.hash;
  }
  return null;
}

const minutes = (ms: number) => {
  const total = Math.round(ms / 1000);
  return total < 60 ? `${total} s` : `${Math.floor(total / 60)} min ${total % 60} s`;
};

export async function assessTrust(input: TrustInput): Promise<TrustAssessment> {
  const selfRecorded = (reason: string, witness: WitnessVerification | null = null, check: WitnessCheck = "none"): TrustAssessment => ({
    level: "self-recorded",
    reasons: [reason],
    caveats: [],
    witness,
    signedBy: null,
    check,
  });

  const broken = await findChainBreakAsync(input.events);
  if (broken !== null) {
    return selfRecorded(`The log fails its tamper check at event ${broken}, so nothing about it can be vouched for.`);
  }
  if (input.witness === undefined || input.witness === null) {
    return selfRecorded(SELF_RECORDED_REASON);
  }

  let witness = await verifyWitness(input.events, input.witness, input.trustedKeys);
  let unpinned: UnpinnedService | null = null;
  if (!witness.ok && witness.failure?.code === "unknown_key") {
    // Not a pinned key. A service the user chose may know it; if it does, say so plainly.
    for (const service of input.unpinnedServices ?? []) {
      const attempt = await verifyWitness(input.events, input.witness, service.keys);
      if (attempt.failure?.code === "unknown_key") continue;
      witness = attempt;
      unpinned = service;
      break;
    }
  }
  if (!witness.ok || witness.certificate === null) {
    if (isUncheckable(witness.failure)) return selfRecorded(UNCHECKED_REASON, witness, "unchecked");
    return selfRecorded(
      `The witness check failed: ${witness.failure?.message ?? "unknown failure"} The log may have been changed after it was witnessed, or the witness section does not belong to it, so it counts as self-recorded.`,
      witness,
      "failed",
    );
  }
  const certificate = witness.certificate;
  const tail = input.events.filter((event) => witness.unwitnessedSeqs.includes(event.seq));
  const unwitnessedWork = tail.filter((event) => event.type !== "session.end" && !event.type.startsWith("room."));
  if (unwitnessedWork.length > 0) {
    return selfRecorded(
      `${plural(unwitnessedWork.length, "event")} from event ${unwitnessedWork[0]!.seq} on did not reach the witness, so the log as a whole counts as self-recorded.`,
      witness,
      "verified",
    );
  }

  const level: TrustLevel =
    unpinned !== null ? "witnessed-unknown-service" : certificate.environment === "hosted" ? "hosted" : "witnessed";
  const reasons =
    unpinned !== null
      ? [
          `Signed by a rooms service this copy of Fledge does not know: ${unpinned.origin}, calling itself "${certificate.service}". Its keys are not built into Fledge; they were fetched from that service.`,
          `The signatures show only that whoever runs that service received events 0 to ${witness.witnessedThroughSeq ?? 0} when the receipts say and that none changed since. Anyone can run such a service, the candidate included, so this is no stronger than a self-recorded log unless you know and trust who runs it.`,
        ]
      : [
          level === "hosted"
            ? `Run on machines operated by ${certificate.service}, which witnessed every event.`
            : `${certificate.service} received events 0 to ${witness.witnessedThroughSeq ?? 0} as they were recorded and signed for each (key ${certificate.keyId}). This shows when each event existed and that none changed since; it does not show the work was done as it appears.`,
        ];

  const caveats: string[] = [];
  if (witness.late.length > 0) {
    const worst = Math.max(0, ...witness.late.map((late) => late.lateMs ?? 0));
    caveats.push(
      `${plural(witness.late.length, "event")} reached the witness more than ${LATE_AFTER_MS / 1000} s after it was recorded (up to ${minutes(worst)}), for example after the candidate was offline. Their content could have been prepared before the witness saw it.`,
    );
  }
  if (certificate.pauses.length > 0) {
    const pausedEvents = certificate.pauses.reduce((sum, pause) => sum + pause.eventsWhilePaused, 0);
    const pausedMs = certificate.pauses.reduce((sum, pause) => {
      const end = pause.endedAt ?? certificate.endedAt;
      return sum + Math.max(0, Date.parse(end) - Date.parse(pause.startedAt));
    }, 0);
    caveats.push(
      `Live sharing was paused ${plural(certificate.pauses.length, "time")} for ${minutes(pausedMs)} in all. The witness still received the hash of each of the ${plural(pausedEvents, "event")} recorded meanwhile, but interviewers did not see them live.`,
    );
  }
  const digestOnly = certificate.digestOnly.reduce((sum, [from, to]) => sum + (to - from + 1), 0);
  if (digestOnly > 0) {
    caveats.push(
      `The witness never received the content of ${plural(digestOnly, "event")}, only their hashes; this log's copies match those hashes.`,
    );
  }
  if (certificate.disconnects.length > 0) {
    caveats.push(`The candidate's connection to the room dropped ${plural(certificate.disconnects.length, "time")}.`);
  }
  if (witness.maxClockOffsetMs > CLOCK_WARN_MS || witness.aheadSeqs.length > 0) {
    caveats.push(
      `The candidate's clock differed from the witness's by up to ${minutes(witness.maxClockOffsetMs)}${witness.aheadSeqs.length > 0 ? `, and ${plural(witness.aheadSeqs.length, "event")} carry times after the witness received them` : ""}. Times in the report are the candidate's.`,
    );
  }
  if (tail.length > 0) {
    caveats.push(`${plural(tail.length, "closing event")} after the room ended (such as the session end) were not witnessed.`);
  }
  return {
    level,
    reasons,
    caveats,
    witness,
    signedBy: unpinned === null ? { pinned: true, origin: null } : { pinned: false, origin: unpinned.origin },
    check: "verified",
  };
}
