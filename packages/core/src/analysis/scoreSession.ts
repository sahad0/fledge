import { agentsInLog } from "../agents.ts";
import type { FledgeEvent } from "../events.ts";
import {
  bandFor,
  SKILL_KEYS,
  type EvidenceCheck,
  type KeyMoment,
  type Metric,
  type Report,
  type SkillKey,
  type SkillScore,
  type ToolUse,
} from "../report.ts";
import type { SessionSummary } from "../session.ts";
import { analyzeEvents, type SessionAnalysis } from "./analyzeEvents.ts";
import { SCORING } from "./calibration.ts";

/** A report without the parts the server adds when it serves one. */
export type ScoredSession = Omit<Report, "generatedAt" | "chain" | "notes" | "trust">;

const SKILL_LABELS: Record<SkillKey, string> = {
  verification: "Verification",
  problem_solving: "Problem solving",
  ai_steering: "AI steering",
  code_quality: "Code quality",
  debugging_recovery: "Debugging and recovery",
  outcome: "Outcome",
};

const clamp = (value: number, min = 0, max = 100) => Math.min(max, Math.max(min, value));
const clamp01 = (value: number) => clamp(value, 0, 1);
const plural = (count: number, one: string, other = `${one}s`) =>
  `${count} ${count === 1 ? one : other}`;

export function formatSeconds(seconds: number): string {
  const total = Math.round(seconds);
  if (total < 60) return `${total}s`;
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const rest = total % 60;
  if (hours > 0) return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
  return rest > 0 ? `${minutes}m ${rest}s` : `${minutes}m`;
}

function truncate(text: string, max: number): string {
  const line = text.split("\n", 1)[0]!.trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

interface Judged {
  readonly score: number | null;
  readonly evidence: ReadonlyArray<string>;
}

const notMeasured = (reason: string): Judged => ({ score: null, evidence: [reason] });

/**
 * 100 x (half the share of editing turns that ran tests after the edit + half the share of agent
 * change sets closed by a test or a considered approval rather than by the next prompt, a commit
 * or the end). Unmeasured without agent edits.
 */
function verification(analysis: SessionAnalysis): Judged {
  const blind = analysis.blindAccepts.length;
  const changeSets = analysis.verifiedChangeSets + blind;
  if (changeSets === 0 || analysis.editingTurns === 0) {
    return notMeasured("No agent edits to verify.");
  }
  const testedShare = analysis.testedEditingTurns / analysis.editingTurns;
  const verifiedShare = analysis.verifiedChangeSets / changeSets;
  const { testAfterChangeShare, verifiedChangeSetShare } = SCORING.verification;
  return {
    score: 100 * (testAfterChangeShare * testedShare + verifiedChangeSetShare * verifiedShare),
    evidence: [
      `Ran tests after changes in ${analysis.testedEditingTurns} of ${plural(analysis.editingTurns, "editing turn")}`,
      blind === 0
        ? `Checked all ${plural(changeSets, "agent change set")} before moving on`
        : `Accepted ${blind} of ${plural(changeSets, "agent change set")} without a test or a considered approval`,
    ],
  };
}

/**
 * Planning credit, minus a fixed penalty per rework loop. Planning credit is full when a plan tool
 * ran, otherwise it rises linearly with the time from the first prompt to the first agent edit.
 * Unmeasured without agent edits.
 */
function problemSolving(analysis: SessionAnalysis): Judged {
  if (analysis.editCount === 0)
    return notMeasured("No agent edits, so there is no approach to judge.");
  const config = SCORING.problemSolving;
  const planning =
    analysis.firstPlan !== null
      ? config.planToolScore
      : analysis.planningSeconds === null
        ? config.unknownPlanningScore
        : config.planningFloor +
          (100 - config.planningFloor) *
            clamp01(analysis.planningSeconds / config.planningFullSeconds);
  const loops = analysis.reworkLoops;
  const evidence = [
    analysis.firstPlan !== null
      ? "Used a plan tool before or while making changes"
      : analysis.planningSeconds === null
        ? "The agent changed code before any prompt, so there is no planning time to measure"
        : `Spent ${formatSeconds(analysis.planningSeconds)} between the first prompt and the first agent edit, with no plan tool`,
    loops.length === 0
      ? `No rework loops across ${plural(analysis.filesEdited, "edited file")}`
      : `${plural(loops.length, "rework loop")}: ${loops
          .slice(0, 2)
          .map((loop) => `${loop.path} edited in ${loop.turns} consecutive turns`)
          .join("; ")}`,
  ];
  return { score: clamp(planning - config.reworkPenalty * loops.length), evidence };
}

/**
 * Prompt specificity from the average prompt length, rising linearly between the short and full
 * lengths. When the session had approvals, the share answered after real consideration takes a
 * fixed part of the score. Unmeasured without prompts.
 */
function aiSteering(analysis: SessionAnalysis): Judged {
  if (analysis.promptCount === 0 || analysis.averagePromptChars === null) {
    return notMeasured("No prompts were recorded.");
  }
  const config = SCORING.aiSteering;
  const specificity =
    config.promptFloor +
    (100 - config.promptFloor) *
      clamp01(
        (analysis.averagePromptChars - config.shortChars) / (config.fullChars - config.shortChars),
      );
  const evidence = [
    `Averaged ${Math.round(analysis.averagePromptChars)} characters across ${plural(analysis.promptCount, "prompt")}`,
  ];
  if (analysis.approvals === 0) return { score: specificity, evidence };
  const considered = analysis.consideredApprovals / analysis.approvals;
  evidence.push(
    `Took more than ${SCORING.consideredApprovalMs / 1000} seconds on ${analysis.consideredApprovals} of ${plural(analysis.approvals, "approval")}`,
  );
  return {
    score: (1 - config.approvalShare) * specificity + config.approvalShare * 100 * considered,
    evidence,
  };
}

/** 100 x errors caught / (errors caught + failures left unresolved). Unmeasured without failures. */
function debuggingRecovery(analysis: SessionAnalysis): Judged {
  const caught = analysis.errorsCaught.length;
  const unresolved = analysis.unresolvedFailures.length;
  if (caught + unresolved === 0) {
    return notMeasured(
      "No test or command failed after an agent change, so recovery was not observed.",
    );
  }
  const evidence: string[] = [];
  if (caught > 0)
    evidence.push(`Caught ${plural(caught, "agent error")} and got tests passing again`);
  if (unresolved > 0)
    evidence.push("A failure after an agent change was still unresolved at the end");
  return { score: (100 * caught) / (caught + unresolved), evidence };
}

/** Fixed credit for the last test run's result, plus a fixed credit for committing. */
function outcome(analysis: SessionAnalysis): Judged {
  const { lastTest, commits } = analysis;
  if (lastTest === null && commits.length === 0) {
    return notMeasured("No test run or commit to judge the result by.");
  }
  const config = SCORING.outcome;
  const base = lastTest === null ? config.untested : lastTest.ok ? config.passing : config.failing;
  const counts =
    lastTest !== null && (lastTest.passed !== null || lastTest.failed !== null)
      ? ` (${lastTest.passed ?? 0} passed, ${lastTest.failed ?? 0} failed)`
      : "";
  const lastCommit = commits.at(-1);
  return {
    score: clamp(base + (commits.length > 0 ? config.committed : 0)),
    evidence: [
      lastTest === null
        ? "No test run reported a result"
        : `Last test run ${lastTest.ok ? "passed" : "failed"}${counts}`,
      lastCommit === undefined
        ? "Nothing was committed"
        : `Committed ${plural(commits.length, "time")}${lastCommit.message === null ? "" : `, last: "${truncate(lastCommit.message, 60)}"`}`,
    ],
  };
}

function judgeSkill(key: SkillKey, analysis: SessionAnalysis): Judged {
  switch (key) {
    case "verification":
      return verification(analysis);
    case "problem_solving":
      return problemSolving(analysis);
    case "ai_steering":
      return aiSteering(analysis);
    case "code_quality":
      return notMeasured("Needs an AI-graded code review rubric, which Fledge does not run yet.");
    case "debugging_recovery":
      return debuggingRecovery(analysis);
    case "outcome":
      return outcome(analysis);
  }
}

function scoreSkills(analysis: SessionAnalysis): SkillScore[] {
  return SKILL_KEYS.map((key) => {
    const judged = judgeSkill(key, analysis);
    return {
      key,
      label: SKILL_LABELS[key],
      score: judged.score === null ? null : Math.round(clamp(judged.score)),
      weight: SCORING.weights[key],
      evidence: judged.evidence,
    };
  });
}

/** Weighted mean of the measured skills; null below the minimum number of measured skills. */
function overallScore(skills: ReadonlyArray<SkillScore>): number | null {
  const measured = skills.filter((skill) => skill.score !== null);
  if (measured.length < SCORING.minimumMeasuredSkills) return null;
  const weight = measured.reduce((sum, skill) => sum + skill.weight, 0);
  if (weight <= 0) return null;
  const total = measured.reduce((sum, skill) => sum + skill.weight * skill.score!, 0);
  return Math.round(total / weight);
}

function metrics(session: Pick<SessionSummary, "status">, analysis: SessionAnalysis): Metric[] {
  const changeSets = analysis.verifiedChangeSets + analysis.blindAccepts.length;
  const lastCommit = analysis.commits.at(-1);
  return [
    {
      key: "duration",
      label: "Duration",
      value: analysis.durationSeconds === null ? null : Math.round(analysis.durationSeconds),
      unit: "seconds",
      detail:
        analysis.durationSeconds === null
          ? "No activity yet"
          : session.status === "recording"
            ? "From the first activity, still recording"
            : "From the first activity to the end",
    },
    {
      key: "prompts",
      label: "Prompts",
      value: analysis.promptCount,
      unit: "count",
      detail:
        analysis.averagePromptChars === null
          ? "No prompts"
          : `Averaging ${Math.round(analysis.averagePromptChars)} characters`,
    },
    {
      key: "edits",
      label: "Agent edits",
      value: analysis.editCount,
      unit: "count",
      detail: `Across ${plural(analysis.filesEdited, "file")}`,
    },
    {
      key: "human_edits",
      label: "Edits by hand",
      value: analysis.humanEditCount,
      unit: "count",
      detail: "Changes the candidate made without an agent",
    },
    {
      key: "commands",
      label: "Commands",
      value: analysis.commandCount,
      unit: "count",
      detail: `${analysis.failedCommandCount} failed`,
    },
    {
      key: "tests",
      label: "Test runs",
      value: analysis.testRunCount,
      unit: "count",
      detail: `${analysis.passingTestRunCount} passing`,
    },
    {
      key: "test_after_change",
      label: "Tested after change",
      value:
        analysis.editingTurns === 0
          ? null
          : Math.round((100 * analysis.testedEditingTurns) / analysis.editingTurns),
      unit: "percent",
      detail: `${analysis.testedEditingTurns} of ${plural(analysis.editingTurns, "editing turn")}`,
    },
    {
      key: "blind_accepts",
      label: "Blind accepts",
      value: analysis.blindAccepts.length,
      unit: "count",
      detail: `Of ${plural(changeSets, "agent change set")}`,
    },
    {
      key: "errors_caught",
      label: "Agent errors caught",
      value: analysis.errorsCaught.length,
      unit: "count",
      detail: `${analysis.unresolvedFailures.length} unresolved`,
    },
    {
      key: "planning_time",
      label: "Planning time",
      value: analysis.planningSeconds === null ? null : Math.round(analysis.planningSeconds),
      unit: "seconds",
      detail:
        analysis.firstPlan === null
          ? "First prompt to first agent edit, no plan tool used"
          : "First prompt to first agent edit, plan tool used",
    },
    {
      key: "rework_loops",
      label: "Rework loops",
      value: analysis.reworkLoops.length,
      unit: "count",
      detail: `Same file in ${SCORING.reworkTurns}+ consecutive turns`,
    },
    {
      key: "last_test",
      label: "Last test run",
      value: analysis.lastTest === null ? null : analysis.lastTest.ok ? 1 : 0,
      unit: "boolean",
      detail:
        analysis.lastTest === null ? "No tests run" : analysis.lastTest.ok ? "Passed" : "Failed",
    },
    {
      key: "committed",
      label: "Committed",
      value: lastCommit === undefined ? 0 : 1,
      unit: "boolean",
      detail:
        lastCommit === undefined
          ? "No commit"
          : lastCommit.sha === null
            ? plural(analysis.commits.length, "commit")
            : lastCommit.sha.slice(0, 7),
    },
  ];
}

const CHANGE_SET_ENDS = {
  prompt: "the next prompt",
  commit: "a commit",
  end: "the end of the session",
} as const;

function keyMoments(analysis: SessionAnalysis): KeyMoment[] {
  const { perKind, minimum, maximum } = SCORING.keyMoments;
  // Signals first, in rough order of how much they say about the candidate.
  const signals: KeyMoment[] = [
    ...analysis.blindAccepts.slice(0, perKind).map((accept) => ({
      seq: accept.seq,
      ts: accept.ts,
      kind: "concern" as const,
      title: "Accepted changes without checking",
      detail: `${plural(accept.edits, "agent edit")} went untested before ${CHANGE_SET_ENDS[accept.endedBy]}.`,
    })),
    ...analysis.errorsCaught.slice(0, perKind).map((caught) => ({
      seq: caught.seq,
      ts: caught.ts,
      kind: "strength" as const,
      title: "Caught an agent error",
      detail: `A failure at event ${caught.failedSeq} was fixed and tests pass again.`,
    })),
    ...analysis.unresolvedFailures.map((failure) => ({
      seq: failure.seq,
      ts: failure.ts,
      kind: "concern" as const,
      title: "Failure left unresolved",
      detail: "A test or command failed after an agent change and never passed again.",
    })),
    ...analysis.reworkLoops.slice(0, perKind).map((loop) => ({
      seq: loop.seq,
      ts: loop.ts,
      kind: "concern" as const,
      title: "Rework loop",
      detail: `${loop.path} was edited in ${loop.turns} consecutive turns.`,
    })),
  ];
  if (analysis.firstPlan !== null) {
    signals.push({
      ...analysis.firstPlan,
      kind: "strength",
      title: "Planned the work",
      detail: "Used a plan tool to lay out the approach.",
    });
  }
  if (analysis.firstPassingTest !== null) {
    signals.push({
      ...analysis.firstPassingTest,
      kind: "strength",
      title: "First passing test run",
      detail: "Tests passed for the first time in the session.",
    });
  }
  const lastCommit = analysis.commits.at(-1);
  if (lastCommit !== undefined) {
    signals.push({
      seq: lastCommit.seq,
      ts: lastCommit.ts,
      kind: "neutral",
      title: "Committed the work",
      detail:
        lastCommit.message === null ? "Changes were committed." : truncate(lastCommit.message, 120),
    });
  }

  const fillers: KeyMoment[] = [];
  if (analysis.firstPrompt !== null) {
    fillers.push({
      ...analysis.firstPrompt,
      kind: "neutral",
      title: "First prompt",
      detail: "The candidate gave the agent its first instruction.",
    });
  }
  if (analysis.firstEdit !== null) {
    const { path, ...at } = analysis.firstEdit;
    fillers.push({
      ...at,
      kind: "neutral",
      title: "First agent edit",
      detail:
        path === null ? "The agent changed its first file." : `The agent first changed ${path}.`,
    });
  }
  if (analysis.sessionEnd !== null) {
    fillers.push({
      ...analysis.sessionEnd,
      kind: "neutral",
      title: "Session ended",
      detail: "Recording stopped.",
    });
  }

  const chosen = signals.slice(0, maximum);
  for (const filler of fillers) {
    if (chosen.length >= minimum) break;
    if (!chosen.some((moment) => moment.seq === filler.seq)) chosen.push(filler);
  }
  return chosen.sort((a, b) => a.seq - b.seq);
}

function toolUse(events: ReadonlyArray<FledgeEvent>): ToolUse[] {
  const counts = { edits: 0, humanEdits: 0, commands: 0, tests: 0, searches: 0, prompts: 0 };
  for (const event of events) {
    const data = (event.data ?? {}) as Record<string, unknown>;
    if (event.type === "file.edit") {
      if (data.actor === "human") counts.humanEdits += 1;
      else counts.edits += 1;
    } else if (event.type === "command.run") counts.commands += 1;
    else if (event.type === "test.run") counts.tests += 1;
    else if (event.type === "prompt.submitted") counts.prompts += 1;
    else if (event.type === "tool.call" && (data.kind === "search" || data.kind === "web")) {
      counts.searches += 1;
    }
  }
  const total = Object.values(counts).reduce((sum, count) => sum + count, 0);
  if (total === 0) return [];
  return [
    { label: "Agent edits", share: counts.edits / total },
    { label: "Edits by hand", share: counts.humanEdits / total },
    { label: "Commands", share: counts.commands / total },
    { label: "Tests", share: counts.tests / total },
    { label: "Searches", share: counts.searches / total },
    { label: "Prompts", share: counts.prompts / total },
  ];
}

/** The minimum evidence rule: one plain reason per threshold the session falls short of. */
export function checkEvidence(analysis: SessionAnalysis): EvidenceCheck {
  const minimum = SCORING.minimumEvidence;
  const reasons: string[] = [];
  if (analysis.promptCount < minimum.prompts) {
    reasons.push(
      `Only ${plural(analysis.promptCount, "prompt")} recorded; a score needs at least ${minimum.prompts}.`,
    );
  }
  if (analysis.activeSeconds < minimum.activeSeconds) {
    reasons.push(
      `Only ${formatSeconds(analysis.activeSeconds)} between the first and the last activity; a score needs at least ${formatSeconds(minimum.activeSeconds)}.`,
    );
  }
  const edits = analysis.editCount + analysis.humanEditCount;
  if (edits < minimum.edits) {
    reasons.push("No file was edited, by an agent or by hand.");
  }
  return { sufficient: reasons.length === 0, reasons };
}

export function scoreSession(
  session: SessionSummary,
  events: ReadonlyArray<FledgeEvent>,
): ScoredSession {
  const analysis = analyzeEvents(session, events);
  const skills = scoreSkills(analysis);
  const evidence = checkEvidence(analysis);
  const overall = evidence.sufficient ? overallScore(skills) : null;
  return {
    session,
    scoringVersion: SCORING.version,
    overallScore: overall,
    band: overall === null ? null : bandFor(overall),
    evidence,
    skills,
    metrics: metrics(session, analysis),
    keyMoments: keyMoments(analysis),
    toolUse: toolUse(events),
    agents: agentsInLog(events),
    selfRecorded: true,
  };
}
