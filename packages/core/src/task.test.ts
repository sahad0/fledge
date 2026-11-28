import { describe, expect, it } from "vitest";

import { normalizeTask, TaskFile, upgradeTask } from "./task.ts";

describe("tasks", () => {
  it("reads the optional library fields and rejects unknown kinds and difficulties", () => {
    const file = TaskFile.parse({
      id: "t",
      title: "T",
      instructions: "Do it.",
      summary: "  One line.  ",
      kind: "review",
      difficulty: "hard",
      stack: "Go",
    });
    expect(normalizeTask(file)).toMatchObject({ summary: "One line.", kind: "review", difficulty: "hard", stack: "Go" });
    expect(normalizeTask(TaskFile.parse({ id: "t", title: "T", instructions: "" }))).toMatchObject({
      summary: null,
      kind: null,
      difficulty: null,
      stack: null,
      checklist: [],
      testCommand: null,
    });
    const listed = TaskFile.parse({ id: "t", title: "T", instructions: "", stack: ["JavaScript", " Node.js ", ""] });
    expect(normalizeTask(listed).stack).toBe("JavaScript, Node.js");
    expect(TaskFile.safeParse({ id: "t", title: "T", instructions: "", kind: "chore" }).success).toBe(false);
    expect(TaskFile.safeParse({ id: "t", title: "T", instructions: "", difficulty: "extreme" }).success).toBe(false);
  });

  it("fills fields a task snapshotted by an older version lacks", () => {
    const old = { id: "cart", title: "Cart", instructions: "x", checklist: ["a"], testCommand: "npm test", timeLimitMinutes: 30 };
    expect(upgradeTask(old)).toEqual({ ...old, summary: null, kind: null, difficulty: null, stack: null });
    expect(upgradeTask(null)).toBeNull();
  });
});
