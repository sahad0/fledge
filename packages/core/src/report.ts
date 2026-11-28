import type { CandidateNote } from "./notes.ts";
import type { SessionSummary } from "./session.ts";

export const SKILL_KEYS = [
  "verification",
  "problem_solving",
  "ai_steering",
  "code_quality",
  "debugging_recovery",
  "outcome",
] as const;
export type SkillKey = (typeof SKILL_KEYS)[number];

/** Starting weights in percent, in display order. */
export const SKILL_WEIGHTS = {
  verification: 25,
  problem_solving: 20,
  ai_steering: 20,
  code_quality: 15,
  debugging_recovery: 10,
  outcome: 10,
} as const satisfies Record<SkillKey, number>;

export type Band = "strong" | "good" | "borderline" | "weak";

/** Lowest score in each band; anything below `borderline` is weak. A starting guess to calibrate. */
const BAND_MINIMUMS = { strong: 85, good: 70, borderline: 55 } as const;

export function bandFor(score: number): Band {
  if (score >= BAND_MINIMUMS.strong) return "strong";
  if (score >= BAND_MINIMUMS.good) return "good";
  if (score >= BAND_MINIMUMS.borderline) return "borderline";
  return "weak";
}

export interface SkillScore {
  readonly key: SkillKey;
  readonly label: string;
  /** 0 to 100; null while the session gives nothing to measure it by. */
  readonly score: number | null;
  readonly weight: number;
  readonly evidence: ReadonlyArray<string>;
}

export type MetricUnit = "count" | "percent" | "seconds" | "boolean";

export interface Metric {
  readonly key: string;
  readonly label: string;
  readonly value: number | null;
  readonly unit: MetricUnit;
  readonly detail: string;
}

export type KeyMomentKind = "strength" | "concern" | "neutral";

export interface KeyMoment {
  /** The event this moment points at. */
  readonly seq: number;
  readonly ts: string;
  readonly kind: KeyMomentKind;
  readonly title: string;
  readonly detail: string;
}

export interface ToolUse {
  readonly label: string;
  /** Fraction of counted actions, 0 to 1. */
  readonly share: number;
}

/** Whether the session holds enough work to score; reasons are plain words, one per failed rule. */
export interface EvidenceCheck {
  readonly sufficient: boolean;
  readonly reasons: ReadonlyArray<string>;
}

export interface Report {
  readonly session: SessionSummary;
  readonly scoringVersion: string;
  /** Null when the evidence is insufficient or too few skills could be measured. */
  readonly overallScore: number | null;
  readonly band: Band | null;
  readonly evidence: EvidenceCheck;
  readonly skills: ReadonlyArray<SkillScore>;
  readonly metrics: ReadonlyArray<Metric>;
  readonly keyMoments: ReadonlyArray<KeyMoment>;
  readonly toolUse: ReadonlyArray<ToolUse>;
  /**
   * Result of re-hashing the whole log when the report was generated. When it fails
   * (`firstBrokenSeq` not null), the overall score, band and every skill score are null and
   * `reason` says why in plain words; it is null when the chain holds.
   */
  readonly chain: {
    readonly checked: number;
    readonly firstBrokenSeq: number | null;
    readonly reason: string | null;
  };
  /** The log was recorded on the candidate's own machine, not attested by a third party. */
  readonly selfRecorded: true;
  /** The candidate's own notes, oldest first. Not part of the hash chain. */
  readonly notes: ReadonlyArray<CandidateNote>;
  readonly generatedAt: string;
}
