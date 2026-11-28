// Reports and report bundles: building a report from a log, and checking a bundle someone sent.
import {
  canonicalJson,
  ReportBundleInput,
  scoreSession,
  type CandidateNote,
  type FledgeEvent,
  type InspectBundleResponse,
  type Report,
  type SessionDetail,
} from "@fledge/core";
import { findChainBreak, hashEvent } from "@fledge/core/node";

import { ApiError } from "./errors.ts";
import { toSummary } from "./store.ts";

export function buildReport(
  session: SessionDetail,
  events: ReadonlyArray<FledgeEvent>,
  notes: ReadonlyArray<CandidateNote>,
  chainBreak: number | null = findChainBreak(events),
): Report {
  return {
    ...scoreSession(toSummary(session), events),
    chain: { checked: events.length, firstBrokenSeq: chainBreak },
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
 * seqs from 0, each linked to the previous hash), checks the head hash, and recomputes the report
 * with this copy's scoring code.
 */
export function inspectBundle(body: unknown): InspectBundleResponse {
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
  const report = buildReport(session, events, notes, firstBrokenSeq);
  return {
    verified: {
      chainOk: firstBrokenSeq === null,
      firstBrokenSeq,
      checked: events.length,
      reportMatches: scoredParts(report as unknown as Record<string, unknown>) === scoredParts(bundle.report),
    },
    session,
    report,
    events,
    notes,
    bundledScoringVersion: bundle.report.scoringVersion,
  };
}
