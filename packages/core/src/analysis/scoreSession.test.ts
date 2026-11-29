import { describe, expect, it } from "vitest";

import type { EventType, FledgeEvent } from "../events.ts";
import type { SessionSummary } from "../session.ts";
import { scoreSession } from "./scoreSession.ts";

const sessionId = "ses-test";
const START_MS = Date.parse("2026-11-20T10:00:00.000Z");
const at = (seconds: number) => new Date(START_MS + seconds * 1000).toISOString();

function summary(overrides: Partial<SessionSummary> = {}): SessionSummary {
  return {
    id: sessionId,
    title: "Fix the cart total",
    workspaceRoot: "/work/cart",
    workspaceName: "cart",
    provider: "claude",
    agents: [],
    model: null,
    createdAt: at(0),
    firstActivityAt: null,
    endedAt: null,
    status: "ended",
    eventCount: 0,
    lastSeq: null,
    hasGap: false,
    startHeadSha: null,
    taskId: null,
    taskTitle: null,
    ...overrides,
  };
}

type Step = readonly [atSeconds: number, type: EventType, data?: Record<string, unknown> | null];

function log(steps: ReadonlyArray<Step>): FledgeEvent[] {
  return steps.map(([atSeconds, type, data], seq) => ({
    v: 1,
    session: sessionId,
    seq,
    ts: at(atSeconds),
    source: type === "prompt.submitted" ? "user" : "agent",
    type,
    provider: "claude",
    // Event data is loose JSON; the cast lets fixtures carry malformed payloads.
    data: (data === undefined ? {} : data) as FledgeEvent["data"],
    prev: null,
    hash: `h${seq}`,
  }));
}

const prompt = (text: string) => ({ itemId: "p", text, chars: text.length, intent: "prompt" });
const edit = (path: string, actor = "agent") => ({
  itemId: "e",
  path,
  additions: 3,
  deletions: 1,
  diff: "",
  actor,
});
const test = (passed: number, failed: number) => ({
  itemId: "t",
  command: "pnpm test",
  passed,
  failed,
  ok: failed === 0,
  runner: "vitest",
  origin: "agent",
});

const scores = (report: ReturnType<typeof scoreSession>) =>
  Object.fromEntries(report.skills.map((skill) => [skill.key, skill.score]));
const metric = (report: ReturnType<typeof scoreSession>, key: string) =>
  report.metrics.find((entry) => entry.key === key)?.value;

describe("scoreSession", () => {
  it("leaves an empty session unmeasured", () => {
    const report = scoreSession(summary({ status: "recording" }), []);
    expect(report.overallScore).toBeNull();
    expect(report.band).toBeNull();
    expect(report.skills.every((skill) => skill.score === null)).toBe(true);
    expect(report.skills.every((skill) => skill.evidence.length > 0)).toBe(true);
    expect(report.keyMoments).toEqual([]);
    expect(report.toolUse).toEqual([]);
    expect(report.scoringVersion).toBe("0.3.0");
  });

  it("scores a disciplined session as strong", () => {
    const longPrompt =
      "The cart total ignores the discount code. Read src/cart.ts and its tests, write a failing test for a 10% code first, then fix the calculation without changing the public API.";
    const report = scoreSession(
      summary(),
      log([
        [0, "session.start", { title: "Fix the cart total", provider: "claude", model: "m" }],
        [
          5,
          "prompt.submitted",
          prompt(
            "Explain how the cart total is computed and where discounts apply, with file references.",
          ),
        ],
        [10, "tool.call", { itemId: "s", tool: "Grep", kind: "search", input: "discount" }],
        [20, "tool.call", { itemId: "pl", tool: "TodoWrite", kind: "plan", input: {} }],
        [150, "prompt.submitted", prompt(longPrompt)],
        [160, "file.edit", edit("src/cart.test.ts")],
        [170, "test.run", test(4, 1)],
        [180, "file.edit", edit("src/cart.ts")],
        [190, "test.run", test(5, 0)],
        [
          400,
          "git.commit",
          { sha: "abc1234def", message: "fix: apply discount codes", filesChanged: 2, origin: "agent" },
        ],
        [410, "session.end", { reason: "user" }],
      ]),
    );
    expect(report.evidence).toEqual({ sufficient: true, reasons: [] });
    expect(scores(report)).toEqual({
      verification: 100,
      problem_solving: 100,
      ai_steering: 71,
      code_quality: null,
      debugging_recovery: 100,
      outcome: 100,
    });
    expect(report.overallScore).toBe(93);
    expect(report.band).toBe("strong");
    expect(report.keyMoments.map((moment) => [moment.seq, moment.kind, moment.title])).toEqual([
      [3, "strength", "Planned the work"],
      [8, "strength", "Caught an agent error"],
      [8, "strength", "First passing test run"],
      [9, "neutral", "Committed the work"],
    ]);
  });

  it("finds blind accepts, rework, caught errors and an unresolved failure in a messy session", () => {
    const report = scoreSession(
      summary(),
      log([
        [0, "session.start", {}],
        [2, "prompt.submitted", prompt("fix it")],
        [3, "file.edit", edit("src\\cart.ts")],
        [
          4,
          "tool.result",
          { itemId: "a", tool: "Edit", status: "ok", approval: { decision: "allow", latencyMs: 400 } },
        ],
        [5, "prompt.submitted", prompt("still broken")],
        [6, "file.edit", edit("src/cart.ts")],
        [
          7,
          "command.run",
          { itemId: "c", command: "pnpm build", exitCode: 1, failed: true, durationMs: 900, output: "error" },
        ],
        [8, "test.run", test(3, 2)],
        [9, "prompt.submitted", prompt("try again")],
        [10, "file.edit", edit("src/cart.ts")],
        [11, "test.run", test(5, 0)],
        [12, "prompt.submitted", prompt("now add logging")],
        [13, "file.edit", { path: null, additions: "x" }],
        [14, "command.run", { command: "pnpm lint", exitCode: 2 }],
        [15, "tool.call", null],
        [16, "test.run", { ok: false }],
        // An unknown payload shape must not throw.
        [400, "agent.response", { text: 42 }],
      ]),
    );
    expect(scores(report)).toEqual({
      verification: 75,
      problem_solving: 26,
      ai_steering: 21,
      code_quality: null,
      debugging_recovery: 50,
      outcome: 15,
    });
    expect(report.overallScore).toBe(41);
    expect(report.band).toBe("weak");
    expect(report.keyMoments.map((moment) => [moment.seq, moment.kind, moment.title])).toEqual([
      [4, "concern", "Accepted changes without checking"],
      [9, "concern", "Rework loop"],
      [10, "strength", "Caught an agent error"],
      [10, "strength", "First passing test run"],
      [13, "concern", "Failure left unresolved"],
    ]);
    expect(report.skills.find((skill) => skill.key === "problem_solving")?.evidence).toContain(
      "1 rework loop: src/cart.ts edited in 3 consecutive turns",
    );
    expect(metric(report, "blind_accepts")).toBe(1);
    expect(metric(report, "rework_loops")).toBe(1);
    expect(metric(report, "errors_caught")).toBe(1);
    expect(metric(report, "test_after_change")).toBe(75);
    expect(metric(report, "last_test")).toBe(0);
    expect(metric(report, "committed")).toBe(0);
    expect(report.toolUse.reduce((sum, entry) => sum + entry.share, 0)).toBeCloseTo(1);
  });

  it("closes the last change set of an ended session without a session.end entry", () => {
    const events = log([
      [0, "prompt.submitted", prompt("Add input validation to the signup form handler.")],
      [30, "file.edit", edit("src/signup.ts")],
    ]);
    const ended = scoreSession(summary({ status: "ended" }), events);
    const recording = scoreSession(summary({ status: "recording" }), events);
    expect(metric(ended, "blind_accepts")).toBe(1);
    expect(metric(recording, "blind_accepts")).toBe(0);
    expect(recording.skills.find((skill) => skill.key === "verification")?.score).toBeNull();
  });

  it("times planning from the first prompt and duration from the first activity, not session creation", () => {
    // The session record exists for an hour before the candidate does anything.
    const events = log([
      [0, "session.start", {}],
      [3600, "tool.call", { itemId: null, tool: "launch:claude", kind: "other", input: {} }],
      [3630, "prompt.submitted", prompt("Read the cart module and explain the discount flow.")],
      [3690, "file.edit", edit("src/cart.js")],
      [3700, "test.run", test(3, 0)],
      [3900, "session.end", { reason: "user" }],
    ]);
    const report = scoreSession(summary({ endedAt: at(3900) }), events);
    expect(metric(report, "planning_time")).toBe(60);
    expect(metric(report, "duration")).toBe(300);
    expect(report.skills.find((skill) => skill.key === "problem_solving")?.evidence[0]).toBe(
      "Spent 1m between the first prompt and the first agent edit, with no plan tool",
    );
  });

  it("withholds the overall score from a session below the minimum evidence, with reasons", () => {
    const empty = scoreSession(summary({ status: "recording" }), []);
    expect(empty.evidence.sufficient).toBe(false);
    expect(empty.evidence.reasons).toEqual([
      "Only 0 prompts recorded; a score needs at least 2.",
      "Only 0s between the first and the last activity; a score needs at least 5m.",
      "No file was edited, by an agent or by hand.",
    ]);

    // Measurable skills, but one prompt over four minutes: skills stay, the score does not.
    const thin = scoreSession(
      summary(),
      log([
        [0, "session.start", {}],
        [5, "prompt.submitted", prompt("Fix the rounding bug in src/cart.js and run the tests.")],
        [60, "file.edit", edit("src/cart.js")],
        [245, "test.run", test(4, 0)],
        [900, "session.end", { reason: "user" }],
      ]),
    );
    expect(thin.evidence).toEqual({
      sufficient: false,
      reasons: [
        "Only 1 prompt recorded; a score needs at least 2.",
        "Only 4m between the first and the last activity; a score needs at least 5m.",
      ],
    });
    expect(thin.overallScore).toBeNull();
    expect(thin.band).toBeNull();
    expect(scores(thin).verification).toBe(100);
    expect(thin.keyMoments.length).toBeGreaterThan(0);
    expect(metric(thin, "prompts")).toBe(1);

    // Hand edits alone count as edits; enough prompts and time make it sufficient.
    const byHand = scoreSession(
      summary(),
      log([
        [0, "session.start", {}],
        [5, "prompt.submitted", prompt("Where is the rounding done in src/cart.js?")],
        [100, "prompt.submitted", prompt("And which tests cover it?")],
        [200, "file.edit", edit("src/cart.js", "human")],
        [305, "test.run", test(4, 0)],
      ]),
    );
    expect(byHand.evidence).toEqual({ sufficient: true, reasons: [] });
    expect(byHand.overallScore).not.toBeNull();
  });

  it("counts a test the candidate ran by hand in a shell tab as verification, like the app's test button", () => {
    const run = (origin: string) =>
      scoreSession(
        summary(),
        log([
          [0, "session.start", {}],
          [5, "prompt.submitted", prompt("Fix the rounding bug in src/cart.js and run the tests.")],
          [9, "file.edit", edit("src/cart.js")],
          [20, "command.run", { itemId: "c", command: "npm test", exitCode: 0, failed: false, durationMs: 900, output: "" }],
          [20, "test.run", { ...test(4, 0), origin }],
          [30, "prompt.submitted", prompt("Thanks, now commit.")],
        ]),
      );
    for (const origin of ["user", "app"]) {
      const report = run(origin);
      expect(scores(report).verification, origin).toBe(100);
      expect(metric(report, "blind_accepts"), origin).toBe(0);
      expect(metric(report, "tests"), origin).toBe(1);
    }
  });

  it("keeps human edits out of agent verification and counts them separately", () => {
    const events = log([
      [0, "session.start", {}],
      [5, "prompt.submitted", prompt("Fix the rounding bug in src/cart.js and run the tests.")],
      [9, "file.edit", edit("src/cart.js")],
      [10, "test.run", test(4, 0)],
      [20, "file.edit", edit("README.md", "human")],
      [30, "session.end", { reason: "user" }],
    ]);
    const report = scoreSession(summary(), events);
    expect(metric(report, "edits")).toBe(1);
    expect(metric(report, "human_edits")).toBe(1);
    expect(metric(report, "blind_accepts")).toBe(0);
    expect(scores(report).verification).toBe(100);
  });
});
