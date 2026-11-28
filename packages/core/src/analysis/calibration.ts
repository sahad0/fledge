import { SKILL_WEIGHTS } from "../report.ts";

/**
 * Every tunable number in session scoring. These are starting guesses, not calibrated values:
 * revisit them against human-reviewed sessions and bump `version` whenever one changes.
 */
export const SCORING = {
  // 0.2.0: planning time runs from the first prompt to the first agent edit, and duration from the
  // first activity, instead of both from when the session record was created.
  // 0.3.0: a session below the minimum evidence gets no overall score or band.
  version: "0.3.0",
  weights: SKILL_WEIGHTS,
  /** Below any of these the session is too thin to score: overall score and band stay null. */
  minimumEvidence: {
    prompts: 2,
    /** Between the first and the last activity (events other than session.start and session.end). */
    activeSeconds: 5 * 60,
    /** File edits by an agent or by hand. */
    edits: 1,
  },
  /** An approval answered slower than this counts as a considered review, not a rubber stamp. */
  consideredApprovalMs: 3_000,
  /** The same file edited in this many consecutive prompt turns is a rework loop. */
  reworkTurns: 3,
  /** Fewer measurable skills than this leaves the overall score null. */
  minimumMeasuredSkills: 2,
  verification: { testAfterChangeShare: 0.5, verifiedChangeSetShare: 0.5 },
  problemSolving: {
    planToolScore: 100,
    unknownPlanningScore: 50,
    /** Planning time scores from `floor` at zero seconds up to 100 at `fullSeconds`. */
    planningFloor: 40,
    planningFullSeconds: 120,
    reworkPenalty: 15,
  },
  aiSteering: {
    /** Average prompt length scores from `floor` at `shortChars` up to 100 at `fullChars`. */
    promptFloor: 30,
    shortChars: 30,
    fullChars: 200,
    /** Share of the score taken by considered approvals when the session had approvals. */
    approvalShare: 0.3,
  },
  outcome: { passing: 70, failing: 15, untested: 35, committed: 30 },
  keyMoments: { minimum: 3, maximum: 8, perKind: 3 },
} as const;
