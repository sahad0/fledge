import type { CandidateNote } from "@fledge/core";
import { describe, expect, it } from "vitest";

import { cleanNoteText, placeNotes } from "./notes.ts";
import { evidenceOf, firstUnverifiedTurn, verificationLines } from "./report.ts";
import { cleanFolder, formatLimit, looksAbsolute, summaryOf, taskFacts, taskSummary } from "./workspace.ts";

const note = (id: string, seq: number | null, createdAt = "2026-11-28T12:00:00Z"): CandidateNote => ({ id, sessionId: "s", seq, text: id, createdAt, updatedAt: createdAt });

describe("placeNotes", () => {
  it("puts each note beside the turn holding its event, and the rest in general", () => {
    const placed = placeNotes([note("a", 12), note("b", null), note("c", 3), note("d", 40), note("e", 1)], [3, 10, 30]);
    expect(placed.byTurn.get(3)?.map((n) => n.id)).toEqual(["c"]);
    expect(placed.byTurn.get(10)?.map((n) => n.id)).toEqual(["a"]);
    expect(placed.byTurn.get(30)?.map((n) => n.id)).toEqual(["d"]);
    expect(placed.general.map((n) => n.id)).toEqual(["b", "e"]);
  });
  it("keeps notes on one turn in the order they were written", () => {
    const placed = placeNotes([note("late", 5, "2026-11-28T12:05:00Z"), note("early", 4, "2026-11-28T12:01:00Z")], [3]);
    expect(placed.byTurn.get(3)?.map((n) => n.id)).toEqual(["early", "late"]);
  });
  it("trims note text and refuses empty notes", () => {
    expect(cleanNoteText("  The flaky test was the clock.  ")).toBe("The flaky test was the clock.");
    expect(cleanNoteText(" \n ")).toBeNull();
  });
});

describe("shared report helpers", () => {
  it("says the log is intact with the count when nothing is wrong", () => {
    expect(verificationLines({ chainOk: true, firstBrokenSeq: null, checked: 214, reportMatches: true })).toEqual([
      { tone: "ok", text: "Log intact, 214 events checked." },
    ]);
  });
  it("names the first altered event and a report mismatch as separate warnings", () => {
    const lines = verificationLines({ chainOk: false, firstBrokenSeq: 57, checked: 214, reportMatches: false });
    expect(lines.map((line) => line.tone)).toEqual(["warning", "warning"]);
    expect(lines[0]!.text).toContain("event 57");
    expect(lines[1]!.text).toContain("does not match");
    const versions = verificationLines({ chainOk: true, firstBrokenSeq: null, checked: 9, reportMatches: false }, { bundled: "0.2.0", current: "0.3.0" });
    expect(versions[0]!.text).toContain("version 0.2.0");
  });
  it("marks turns unverified from the one holding the altered event", () => {
    expect(firstUnverifiedTurn([3, 10, 30], 12)).toBe(10);
    expect(firstUnverifiedTurn([3, 10, 30], 30)).toBe(30);
    expect(firstUnverifiedTurn([3, 10, 30], 0)).toBe(3);
    expect(firstUnverifiedTurn([], 5)).toBeNull();
  });
  it("treats a report without an evidence field as sufficient", () => {
    expect(evidenceOf({})).toEqual({ sufficient: true, reasons: [] });
  });
});

describe("workspace helpers", () => {
  it("cleans pasted paths and only treats full paths as worth inspecting", () => {
    expect(cleanFolder('  "C:\\code\\payments api"  ')).toBe("C:\\code\\payments api");
    expect(looksAbsolute("C:\\code")).toBe(true);
    expect(looksAbsolute("/home/dev/code")).toBe(true);
    expect(looksAbsolute("code")).toBe(false);
    expect(looksAbsolute("C:")).toBe(false);
  });
  it("summarises the first paragraph of the instructions", () => {
    expect(taskSummary("# Refunds\nAdd a refund   endpoint.\n\nDetails follow.")).toBe("Refunds Add a refund endpoint.");
    expect(taskSummary("x".repeat(300), 20)).toHaveLength(20);
  });
  it("lists a task's facts and falls back to the instructions for a summary", () => {
    expect(taskFacts({ kind: "bugfix", difficulty: "easy", stack: "Node.js", timeLimitMinutes: 30 })).toEqual(["Bug fix", "easy", "Node.js", "30 min"]);
    expect(taskFacts({ kind: null, difficulty: null, stack: null, timeLimitMinutes: null })).toEqual([]);
    expect(summaryOf({ summary: null, instructions: "Fix the total.\n\nMore." })).toBe("Fix the total.");
    expect(summaryOf({ summary: "Short.", instructions: "Long." })).toBe("Short.");
  });
  it("formats time limits", () => {
    expect(formatLimit(45)).toBe("45 min");
    expect(formatLimit(90)).toBe("1 h 30 min");
    expect(formatLimit(null)).toBeNull();
  });
});
