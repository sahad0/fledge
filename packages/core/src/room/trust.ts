// How far a report's log can be trusted, in three honest levels, with the reasons in plain words.
import type { FledgeEvent } from "../events.ts";
import { eventHash } from "./crypto.ts";
import { CLOCK_WARN_MS, LATE_AFTER_MS, verifyWitness, type WitnessPublicKey, type WitnessVerification } from "./witness.ts";

/**
 * - `self-recorded`: recorded on the candidate's own machine; nobody else saw it happen.
 * - `witnessed`: a rooms service received every event as it was recorded and signed for it. It
 *   proves when each event existed and that none changed since; not that the work happened as shown.
 * - `hosted`: reserved for work done on machines the service runs. Nothing issues it in v1.
 */
export type TrustLevel = "self-recorded" | "witnessed" | "hosted";

export interface TrustAssessment {
  readonly level: TrustLevel;
  /** Why the log has this level and not a higher one. */
  readonly reasons: ReadonlyArray<string>;
  /** What weakens the level without removing it. Empty when nothing does. */
  readonly caveats: ReadonlyArray<string>;
  /** The witness check behind the level; null when there was no witness section. */
  readonly witness: WitnessVerification | null;
}

export interface TrustInput {
  /** The log in seq order. */
  readonly events: ReadonlyArray<FledgeEvent>;
  /** A bundle's `witness` section as found (unknown JSON); null or undefined when there is none. */
  readonly witness?: unknown;
  /** The witness keys this copy of Fledge trusts (pinned in the app, never taken from the bundle). */
  readonly trustedKeys: ReadonlyArray<WitnessPublicKey>;
}

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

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
  const selfRecorded = (reason: string, witness: WitnessVerification | null = null): TrustAssessment => ({
    level: "self-recorded",
    reasons: [reason],
    caveats: [],
    witness,
  });

  const broken = await findChainBreakAsync(input.events);
  if (broken !== null) {
    return selfRecorded(`The log fails its tamper check at event ${broken}, so nothing about it can be vouched for.`);
  }
  if (input.witness === undefined || input.witness === null) {
    return selfRecorded("Recorded on the candidate's own machine. No third party witnessed it.");
  }

  const witness = await verifyWitness(input.events, input.witness, input.trustedKeys);
  if (!witness.ok || witness.certificate === null) {
    return selfRecorded(
      `A witness section is attached but does not verify, so the log counts as self-recorded: ${witness.failure?.message ?? "unknown failure"}`,
      witness,
    );
  }
  const certificate = witness.certificate;
  const tail = input.events.filter((event) => witness.unwitnessedSeqs.includes(event.seq));
  const unwitnessedWork = tail.filter((event) => event.type !== "session.end" && !event.type.startsWith("room."));
  if (unwitnessedWork.length > 0) {
    return selfRecorded(
      `${plural(unwitnessedWork.length, "event")} from event ${unwitnessedWork[0]!.seq} on did not reach the witness, so the log as a whole counts as self-recorded.`,
      witness,
    );
  }

  const level: TrustLevel = certificate.environment === "hosted" ? "hosted" : "witnessed";
  const reasons = [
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
  return { level, reasons, caveats, witness };
}
