// Reports and report bundles: building a report from a log, and checking a bundle someone sent.
import {
  assessTrust,
  canonicalJson,
  PINNED_WITNESS_KEYS,
  ReportBundleInput,
  reportTrust,
  SELF_RECORDED_REASON,
  scoreSession,
  type CandidateNote,
  type ScoredSession,
  type FledgeEvent,
  type InspectBundleResponse,
  type Report,
  type ReportTrust,
  type SessionDetail,
  type UnpinnedService,
  type WitnessPublicKey,
} from "@fledge/core";
import { findChainBreak, hashEvent } from "@fledge/core/node";

import { ApiError } from "./errors.ts";
import { toSummary } from "./store.ts";

export const brokenChainReason = (seq: number) =>
  `Event ${seq} was changed, removed or reordered after it was recorded, so the log cannot be trusted and this report gives no score.`;

/** The keys a report's trust is checked with: pinned ones, and services the user joined through. */
export interface TrustKeys {
  readonly pinned: ReadonlyArray<WitnessPublicKey>;
  readonly unpinned: ReadonlyArray<UnpinnedService>;
}

export const PINNED_ONLY: TrustKeys = { pinned: PINNED_WITNESS_KEYS, unpinned: [] };

/** Scores computed from a log that failed verification are not given out anywhere. */
function withholdScores(scored: ScoredSession): ScoredSession {
  return {
    ...scored,
    overallScore: null,
    band: null,
    skills: scored.skills.map((skill) => ({ ...skill, score: null })),
  };
}

/** The trust level for a log and its witness section (undefined when it has none). */
export async function trustFor(
  events: ReadonlyArray<FledgeEvent>,
  witness: unknown,
  keys: TrustKeys,
  chainBreak: number | null,
): Promise<ReportTrust> {
  if (chainBreak !== null) {
    return {
      level: "self-recorded",
      reasons: [`The log fails its tamper check at event ${chainBreak}, so nothing about it can be vouched for.`],
      caveats: [],
      failure: null,
      signedBy: null,
      // The log itself failed; its witness, if any, was not worth checking.
      check: "none",
    };
  }
  if (witness === undefined || witness === null) {
    // What assessTrust says for a log without a witness; the chain was already checked above.
    return { level: "self-recorded", reasons: [SELF_RECORDED_REASON], caveats: [], failure: null, signedBy: null, check: "none" };
  }
  return reportTrust(await assessTrust({ events, witness, trustedKeys: keys.pinned, unpinnedServices: keys.unpinned }));
}

export interface ReportOptions {
  /** The session's witness section; undefined for a session recorded outside a room. */
  readonly witness?: unknown;
  readonly keys?: TrustKeys;
  readonly chainBreak?: number | null;
  readonly scored?: ScoredSession;
}

export async function buildReport(
  session: SessionDetail,
  events: ReadonlyArray<FledgeEvent>,
  notes: ReadonlyArray<CandidateNote>,
  options: ReportOptions = {},
): Promise<Report> {
  const chainBreak = options.chainBreak === undefined ? findChainBreak(events) : options.chainBreak;
  const scored = options.scored ?? scoreSession(toSummary(session), events);
  const trust = await trustFor(events, options.witness, options.keys ?? PINNED_ONLY, chainBreak);
  return {
    ...(chainBreak === null ? scored : withholdScores(scored)),
    selfRecorded: trust.level === "self-recorded",
    trust,
    chain: {
      checked: events.length,
      firstBrokenSeq: chainBreak,
      reason: chainBreak === null ? null : brokenChainReason(chainBreak),
    },
    notes,
    generatedAt: new Date().toISOString(),
  };
}

/** The parts of a report that come from the scoring code, compared to tell whether two agree. */
function scoredParts(report: Record<string, unknown>): string {
  const { scoringVersion, overallScore, band, evidence, skills, metrics, keyMoments, toolUse } = report;
  return canonicalJson(
    JSON.parse(JSON.stringify({ scoringVersion, overallScore, band, evidence, skills, metrics, keyMoments, toolUse })),
  );
}

/**
 * Checks a bundle without storing anything: re-hashes its events (all of the bundled session,
 * seqs from 0, each linked to the previous hash), checks the head hash, recomputes the report
 * with this copy's scoring code, and checks a witness section with the keys this copy trusts.
 */
export async function inspectBundle(body: unknown, keys: TrustKeys = PINNED_ONLY): Promise<InspectBundleResponse> {
  const parsed = ReportBundleInput.safeParse(body);
  if (!parsed.success) {
    throw new ApiError(400, "invalid_bundle", "This file is not a Fledge report bundle.", parsed.error.issues);
  }
  const bundle = parsed.data;
  const session = bundle.session as unknown as SessionDetail;
  const events: FledgeEvent[] = [...bundle.events].sort((a, b) => a.seq - b.seq);

  let firstBrokenSeq: number | null = null;
  let prev: string | null = null;
  for (const [index, event] of events.entries()) {
    if (
      event.session !== session.id ||
      event.seq !== index ||
      event.prev !== prev ||
      event.hash !== hashEvent(event)
    ) {
      firstBrokenSeq = event.seq;
      break;
    }
    prev = event.hash;
  }
  const head = events.at(-1)?.hash ?? null;
  if (firstBrokenSeq === null && bundle.headHash !== head) {
    firstBrokenSeq = events.at(-1)?.seq ?? 0;
  }

  const notes: CandidateNote[] = bundle.notes;
  const scored = scoreSession(toSummary(session), events);
  const report = await buildReport(session, events, notes, { chainBreak: firstBrokenSeq, scored, witness: bundle.witness, keys });
  // "Do the bundled numbers follow from the bundled events?" A bundled report made from a log that
  // was already broken has its scores withheld, so compare it with the withheld version; any other
  // is compared with the scores the events produce, so a broken chain alone does not decide it.
  const bundledChain = (bundle.report as { chain?: { firstBrokenSeq?: unknown } }).chain;
  const bundledWithheld = bundledChain?.firstBrokenSeq !== null && bundledChain?.firstBrokenSeq !== undefined;
  const expected = bundledWithheld ? withholdScores(scored) : scored;
  return {
    verified: {
      chainOk: firstBrokenSeq === null,
      firstBrokenSeq,
      checked: events.length,
      reportMatches: scoredParts(expected as unknown as Record<string, unknown>) === scoredParts(bundle.report),
    },
    session,
    report,
    events,
    notes,
    bundledScoringVersion: bundle.report.scoringVersion,
  };
}
