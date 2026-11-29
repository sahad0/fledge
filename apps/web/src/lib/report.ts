import type { Band, BundleVerification, EvidenceCheck, Metric, Report, ReportTrust, SkillScore } from "@fledge/core";

import { formatDuration, plural } from "./format.ts";

export const TOO_LITTLE_EVIDENCE = "Too little evidence to assess this session.";

/** The report's evidence verdict; a report saved before the field existed counts as sufficient. */
export function evidenceOf(report: { readonly evidence?: EvidenceCheck | undefined }): EvidenceCheck {
  return report.evidence ?? { sufficient: true, reasons: [] };
}

export const BAND_LABELS: Record<Band, string> = {
  strong: "Strong",
  good: "Good",
  borderline: "Borderline",
  weak: "Weak",
};

export function measuredSkills(skills: ReadonlyArray<SkillScore>): number {
  return skills.filter((skill) => skill.score !== null).length;
}

/** A skill label inside a sentence: "verification", but "AI steering" keeps its capitals. */
function inSentence(label: string): string {
  return /^[A-Z]{2}/.test(label) ? label : label.charAt(0).toLowerCase() + label.slice(1);
}

/**
 * The report's one-sentence finding: the one or two strongest measured skills and the weakest.
 * "Strong on verification and AI steering; weakest on problem solving."
 */
export function headline(report: Pick<Report, "overallScore" | "skills"> & { readonly evidence?: EvidenceCheck }): string {
  if (!evidenceOf(report).sufficient) return TOO_LITTLE_EVIDENCE;
  const measured = report.skills
    .filter((skill): skill is SkillScore & { score: number } => skill.score !== null)
    .map((skill, index) => ({ ...skill, index }))
    // Highest first; ties keep display order so the sentence is stable.
    .sort((a, b) => b.score - a.score || a.index - b.index);
  if (report.overallScore === null || measured.length < 2) return "Too little activity to assess.";

  const weakest = measured.at(-1)!;
  const [top, second] = measured;
  const strongest = [top!];
  if (second !== undefined && second !== weakest && second.score >= 70 && top!.score - second.score <= 10) strongest.push(second);
  // "debugging and recovery and outcome" reads as one skill; repeat "on" and put the compound last.
  const labels = strongest.map((skill) => inSentence(skill.label)).sort((a, b) => Number(a.includes(" and ")) - Number(b.includes(" and ")));
  const names = labels.join(labels.some((label) => label.includes(" and ")) ? " and on " : " and ");
  const weak = inSentence(weakest.label);

  if (top!.score === weakest.score) return `Even across the board at ${top!.score}; no skill stands out.`;
  if (top!.score >= 85) return `Strong on ${names}; weakest on ${weak}.`;
  if (top!.score >= 70) return `Solid on ${names}; weakest on ${weak}.`;
  return `No clear strength; best on ${names}, weakest on ${weak}.`;
}

export function formatMetricValue(metric: Metric): string {
  // "Last test run: Yes" would read as "a test was run"; say how it ended.
  if (metric.key === "last_test") return metric.value === null ? "None" : metric.value ? "Passed" : "Failed";
  if (metric.value === null) return "n/a";
  switch (metric.unit) {
    case "count":
      return metric.value.toLocaleString();
    case "percent":
      return `${Math.round(metric.value)}%`;
    case "seconds":
      return formatDuration(metric.value * 1000);
    case "boolean":
      return metric.value ? "Yes" : "No";
  }
}

const pad = (value: number) => String(value).padStart(2, "0");

/** "fledge-add-a-refund-endpoint-2026-11-28.fledge.json", as the server names it in content-disposition. */
export function bundleFileName(title: string, startedAt: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  const date = new Date(startedAt);
  const day = Number.isFinite(date.getTime()) ? `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` : "undated";
  return `fledge-${slug || "session"}-${day}.fledge.json`;
}

/**
 * The first seq of the first turn that can no longer be trusted: the turn holding the altered
 * event (or the first turn, when the break comes before any). Every turn from it on is unverified.
 */
export function firstUnverifiedTurn(turnStarts: ReadonlyArray<number>, brokenSeq: number): number | null {
  if (turnStarts.length === 0) return null;
  return turnStarts.findLast((start) => start <= brokenSeq) ?? turnStarts[0]!;
}

export interface VerificationLine {
  readonly tone: "ok" | "warning";
  readonly text: string;
}

/** What the shared report says at the top about the file it was opened from, most serious first. */
export function verificationLines(verified: BundleVerification, versions?: { bundled: string; current: string }): VerificationLine[] {
  const lines: VerificationLine[] = [];
  if (!verified.chainOk) {
    lines.push({
      tone: "warning",
      text:
        verified.firstBrokenSeq === null
          ? "The log in this file has been altered. Do not rely on it."
          : `The log in this file was altered at event ${verified.firstBrokenSeq}. Nothing from that event on can be trusted.`,
    });
  }
  if (!verified.reportMatches) {
    const otherVersion = versions !== undefined && versions.bundled !== versions.current;
    lines.push({
      tone: "warning",
      text: otherVersion
        ? `The report saved in this file was scored by version ${versions.bundled}; the one below is computed fresh from its log by version ${versions.current}.`
        : "The report saved in this file does not match one computed fresh from its log. The one below is the fresh one.",
    });
  }
  if (lines.length === 0) lines.push({ tone: "ok", text: `Log intact, ${plural(verified.checked, "event")} checked.` });
  return lines;
}

export function downloadJson(fileName: string, value: unknown): void {
  const blob = new Blob([JSON.stringify(value, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

/** A report saved before `trust` existed counts as self-recorded, as every such log was. */
export function trustOf(report: { readonly trust?: ReportTrust | undefined }): ReportTrust {
  return (
    report.trust ?? {
      level: "self-recorded",
      reasons: ["Recorded on the candidate's own machine. No third party witnessed it."],
      caveats: [],
      failure: null,
      signedBy: null,
      check: "none",
    }
  );
}

/**
 * What became of the witness section (the server's `check`; worked out from `failure` for a report
 * saved before it existed). `unchecked`: this copy of Fledge has no key for the service that signed
 * it, which says nothing bad about the log. `failed`: it was checked and something does not hold.
 */
export function witnessCheck(trust: ReportTrust): "none" | "verified" | "unchecked" | "failed" {
  if (trust.check !== undefined) return trust.check;
  if (trust.failure !== null) return trust.failure.code === "unknown_key" && trust.failure.seq === null ? "unchecked" : "failed";
  return trust.level === "self-recorded" ? "none" : "verified";
}

/** The trust level in a few words, for the report's meta line, and whether it needs attention. */
export function trustLabel(trust: ReportTrust): { readonly text: string; readonly tone: "plain" | "concern" } {
  const check = witnessCheck(trust);
  if (check === "failed") return { text: "self-recorded, witness check failed", tone: "concern" };
  if (check === "unchecked") return { text: "self-recorded, witness not checkable here", tone: "plain" };
  switch (trust.level) {
    case "self-recorded":
      return { text: "self-recorded", tone: "plain" };
    case "witnessed":
      return { text: `witnessed by ${trust.signedBy?.service ?? "a rooms service"}`, tone: "plain" };
    case "witnessed-unknown-service":
      return { text: "signed by a service Fledge does not know", tone: "concern" };
    case "hosted":
      return { text: `hosted by ${trust.signedBy?.service ?? "a rooms service"}`, tone: "plain" };
  }
}

/** The heading of the report's trust section. */
export function trustTitle(trust: ReportTrust): string {
  switch (trust.level) {
    case "self-recorded":
      return "Self-recorded";
    case "witnessed":
      return `Witnessed by ${trust.signedBy?.service ?? "a rooms service"}`;
    case "witnessed-unknown-service":
      return "Witnessed by a service Fledge does not know";
    case "hosted":
      return `Hosted by ${trust.signedBy?.service ?? "a rooms service"}`;
  }
}
