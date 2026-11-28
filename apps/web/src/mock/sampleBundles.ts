import type { InspectBundleResponse, ReportBundle } from "@fledge/core";

import type { FledgeClient } from "../api/client.ts";

export const SAMPLE_BUNDLES = ["verified", "altered", "rescored"] as const;
export type SampleBundle = (typeof SAMPLE_BUNDLES)[number];

/**
 * Mock mode's stand-ins for a file picked from disk, all from the ended sample: as exported; with
 * one test result rewritten in the log and the score raised (the log breaks); and with only the
 * saved score raised (the log holds, the report does not match).
 */
export async function inspectSampleBundle(client: FledgeClient, kind: SampleBundle): Promise<InspectBundleResponse> {
  const { sessions } = await client.listSessions();
  const ended = sessions.find((session) => session.title === "Fix cart total rounding") ?? sessions.find((session) => session.status === "ended");
  if (ended === undefined) throw new Error("The sample data has no ended session.");
  const bundle: ReportBundle = await client.getBundle(ended.id);
  if (kind === "verified") return client.inspectBundle(bundle);

  const raised = { ...bundle.report, overallScore: Math.min(100, (bundle.report.overallScore ?? 60) + 14), band: "strong" as const };
  if (kind === "rescored") return client.inspectBundle(JSON.parse(JSON.stringify({ ...bundle, report: raised })));

  const target = bundle.events.find((event) => event.type === "test.run" && event.data.ok === false) ?? bundle.events[Math.floor(bundle.events.length / 2)]!;
  const altered: ReportBundle = {
    ...bundle,
    events: bundle.events.map((event) => (event.seq === target.seq ? { ...event, data: { ...event.data, ok: true, failed: 0 } } : event)),
    report: raised,
  };
  return client.inspectBundle(JSON.parse(JSON.stringify(altered)));
}
