import type { FileChange, FileTreeNode, Metric, SkillScore } from "@fledge/core";
import { describe, expect, it } from "vitest";

import { stripAnsi } from "../api/contract.ts";
import { tokenFromHash } from "./auth.ts";
import { backoffDelay } from "./backoff.ts";
import { bundleFileName, formatMetricValue, headline, TOO_LITTLE_EVIDENCE } from "./report.ts";
import { changeMarks, dirsWithChanges, languageOf, visibleRows } from "./tree.ts";

describe("tokenFromHash", () => {
  it("reads token= from the fragment", () => {
    expect(tokenFromHash("#token=abc123")).toBe("abc123");
    expect(tokenFromHash("#token=")).toBeNull();
  });
  it("accepts a bare token but not short or odd fragments", () => {
    expect(tokenFromHash("#Zx9_Q-12abcdefghijk")).toBe("Zx9_Q-12abcdefghijk");
    expect(tokenFromHash("#top")).toBeNull();
    expect(tokenFromHash("")).toBeNull();
  });
});

describe("stripAnsi", () => {
  it("removes colour and title codes", () => {
    expect(stripAnsi("\x1b[32m5 passed\x1b[0m in 0.4s\x1b]0;title\x07")).toBe("5 passed in 0.4s");
  });
});

describe("backoffDelay", () => {
  it("doubles from half a second up to ten seconds", () => {
    const none = () => 0;
    expect([0, 1, 2, 3, 4, 5, 9].map((attempt) => backoffDelay(attempt, none))).toEqual([500, 1000, 2000, 4000, 8000, 10000, 10000]);
  });
  it("adds at most 20% jitter", () => {
    expect(backoffDelay(0, () => 1)).toBe(600);
  });
});

describe("report helpers", () => {
  const metric = (unit: Metric["unit"], value: number | null): Metric => ({ key: "k", label: "L", unit, value, detail: "" });
  it("formats metric values by unit", () => {
    expect(formatMetricValue(metric("percent", 66.6))).toBe("67%");
    expect(formatMetricValue(metric("seconds", 3120))).toBe("52 min");
    expect(formatMetricValue(metric("boolean", 1))).toBe("Yes");
    expect(formatMetricValue(metric("count", null))).toBe("n/a");
  });
  const skill = (key: SkillScore["key"], label: string, score: number | null): SkillScore => ({ key, label, score, weight: 20, evidence: [] });
  it("writes a one-sentence headline from the strongest and weakest skills", () => {
    const skills = [
      skill("verification", "Verification", 88),
      skill("problem_solving", "Problem solving", 61),
      skill("ai_steering", "AI steering", 84),
      skill("code_quality", "Code quality", null),
      skill("debugging_recovery", "Debugging and recovery", 70),
    ];
    expect(headline({ overallScore: 77, skills })).toBe("Strong on verification and AI steering; weakest on problem solving.");
    expect(headline({ overallScore: 72, skills: [skill("outcome", "Outcome", 74), skill("verification", "Verification", 50)] })).toBe(
      "Solid on outcome; weakest on verification.",
    );
    expect(
      headline({ overallScore: 66, skills: [skill("debugging_recovery", "Debugging and recovery", 100), skill("outcome", "Outcome", 100), skill("ai_steering", "AI steering", 37)] }),
    ).toBe("Strong on outcome and on debugging and recovery; weakest on AI steering.");
    expect(headline({ overallScore: 40, skills: [skill("outcome", "Outcome", 52), skill("verification", "Verification", 30)] })).toBe(
      "No clear strength; best on outcome, weakest on verification.",
    );
  });
  it("says when there is too little to assess", () => {
    expect(headline({ overallScore: null, skills: [skill("outcome", "Outcome", 80)] })).toBe("Too little activity to assess.");
    expect(headline({ overallScore: 60, skills: [skill("outcome", "Outcome", 80), skill("verification", "Verification", null)] })).toBe(
      "Too little activity to assess.",
    );
  });
  it("says so when the server judged the evidence insufficient, whatever the scores", () => {
    const skills = [skill("outcome", "Outcome", 90), skill("verification", "Verification", 80)];
    expect(headline({ overallScore: 85, skills, evidence: { sufficient: false, reasons: ["One prompt."] } })).toBe(TOO_LITTLE_EVIDENCE);
    expect(headline({ overallScore: 85, skills, evidence: { sufficient: true, reasons: [] } })).toMatch(/^Strong on/);
  });
  it("builds a tidy file name from the task and the local start date", () => {
    expect(bundleFileName("Add a refund endpoint!", "2026-11-28T12:00:00")).toBe("fledge-add-a-refund-endpoint-2026-11-28.fledge.json");
    expect(bundleFileName("???", "not a date")).toBe("fledge-session-undated.fledge.json");
  });
});

describe("tree helpers", () => {
  const change = (path: string, status: FileChange["status"]): FileChange => ({
    path,
    status,
    additions: 1,
    deletions: 0,
    diff: "",
    binary: false,
    changedBy: ["agent"],
    lastChangedBy: "agent",
    lastChangedAt: null,
  });
  const tree: FileTreeNode = {
    name: "",
    path: "",
    type: "dir",
    children: [
      { name: "api", path: "api", type: "dir", children: [{ name: "refunds.py", path: "api/refunds.py", type: "file" }] },
      { name: "README.md", path: "README.md", type: "file" },
    ],
  };

  it("marks changes with who made them, and their folders", () => {
    const both = { ...change("api/refunds.py", "added"), changedBy: ["human", "agent"] as const };
    const marks = changeMarks([both, change("README.md", "modified")]);
    expect(marks.get("api/refunds.py")).toEqual({ status: "added", actors: ["agent", "human"] });
    expect(marks.get("README.md")?.actors).toEqual(["agent"]);
    expect([...dirsWithChanges(marks.keys())]).toEqual(["api"]);
  });
  it("hides children of closed folders", () => {
    expect(visibleRows(tree, () => true).map((row) => row.node.path)).toEqual(["api", "api/refunds.py", "README.md"]);
    expect(visibleRows(tree, () => false).map((row) => [row.node.path, row.depth])).toEqual([
      ["api", 0],
      ["README.md", 0],
    ]);
  });
  it("picks an editor language from the extension", () => {
    expect(languageOf("src/App.TSX")).toBe("tsx");
    expect(languageOf("api/refunds.py")).toBe("python");
    expect(languageOf("README.md")).toBeNull();
  });
});
