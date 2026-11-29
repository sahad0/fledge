import type { AgentUse } from "./agents.ts";
import type { CandidateNote } from "./notes.ts";
import type { TrustLevel, WitnessCheck } from "./room/trust.ts";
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

/**
 * The trust level and why, in plain words. A session recorded outside a live room is always
 * `self-recorded`. Read `level` with `signedBy`: `witnessed-unknown-service` means a service whose
 * keys are not built into this copy of Fledge signed it, which anyone could have run.
 */
export interface ReportTrust {
  readonly level: TrustLevel;
  readonly reasons: ReadonlyArray<string>;
  readonly caveats: ReadonlyArray<string>;
  /** The first witness check that failed; null without a witness section or when it verified. */
  readonly failure: { readonly code: string; readonly seq: number | null; readonly message: string } | null;
  /** Who signed, when the witness verified: the service's name and, if not pinned, where its keys came from. */
  readonly signedBy: { readonly service: string; readonly pinned: boolean; readonly origin: string | null } | null;
  /**
   * What became of the witness section: `none`, `verified`, `unchecked` (this copy of Fledge
   * does not know the service that signed it, so it could not check; nothing is known to be wrong)
   * or `failed` (checked, and something does not hold). Reports saved before this field existed
   * lack it; `witnessCheckOf` works it out from `failure`.
   */
  readonly check?: WitnessCheck;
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
   * The agents the log shows, from `agentsInLog`: what to name in the report's header, rather than
   * the agent picked when the session was created. Recomputed from the events, never taken on trust.
   */
  readonly agents: ReadonlyArray<AgentUse>;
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
  /**
   * True unless a witness this copy of Fledge can check vouches for the log, that is unless
   * `trust.level` is `witnessed`, `witnessed-unknown-service` or `hosted`.
   */
  readonly selfRecorded: boolean;
  /** How far the log can be trusted, from `assessTrust` (docs/room-protocol.md, "Trust levels"). */
  readonly trust: ReportTrust;
  /** The candidate's own notes, oldest first. Not part of the hash chain. */
  readonly notes: ReadonlyArray<CandidateNote>;
  readonly generatedAt: string;
}
