import type { Band, Metric, Report, SkillScore } from "@fledge/core";

import { formatDuration } from "./format.ts";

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
export function headline(report: Pick<Report, "overallScore" | "skills">): string {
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

/** "fledge-report-add-a-refund-endpoint-2026-11-28.json" */
export function reportFileName(report: Pick<Report, "session" | "generatedAt">): string {
  const slug = report.session.title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  const day = report.generatedAt.slice(0, 10);
  return `fledge-report-${slug || "session"}-${day}.json`;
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
