import type { Band, Metric, Report, SkillScore } from "@fledge/core";

import { formatDuration } from "./format.ts";

export const BAND_LABELS: Record<Band, string> = {
  strong: "Strong",
  good: "Good",
  borderline: "Borderline",
  weak: "Weak",
};

export type ScoreTone = "accent" | "warn" | "fail";

/** Colour for a 0..100 score, using the same cut-offs as the bands. */
export function scoreTone(score: number): ScoreTone {
  if (score >= 70) return "accent";
  if (score >= 55) return "warn";
  return "fail";
}

export function bandTone(band: Band): ScoreTone {
  return band === "strong" || band === "good" ? "accent" : band === "borderline" ? "warn" : "fail";
}

export function measuredSkills(skills: ReadonlyArray<SkillScore>): number {
  return skills.filter((skill) => skill.score !== null).length;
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
