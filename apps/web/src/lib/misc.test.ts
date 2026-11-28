import type { FileChange, FileTreeNode, Metric } from "@fledge/core";
import { describe, expect, it } from "vitest";

import { stripAnsi } from "../api/contract.ts";
import { tokenFromHash } from "./auth.ts";
import { backoffDelay } from "./backoff.ts";
import { formatMetricValue, reportFileName, scoreTone } from "./report.ts";
import { changeTags, dirsWithChanges, languageOf, visibleRows } from "./tree.ts";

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
  it("colours scores by band cut-offs", () => {
    expect([85, 70, 58, 40].map(scoreTone)).toEqual(["accent", "accent", "warn", "fail"]);
  });
  it("builds a tidy file name", () => {
    const session = { title: "Add a refund endpoint!" } as Parameters<typeof reportFileName>[0]["session"];
    expect(reportFileName({ session, generatedAt: "2026-11-28T12:00:00Z" })).toBe("fledge-report-add-a-refund-endpoint-2026-11-28.json");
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

  it("tags changes and their folders", () => {
    const tags = changeTags([change("api/refunds.py", "added"), change("README.md", "modified"), change("old.py", "deleted")]);
    expect(Object.fromEntries(tags)).toEqual({ "api/refunds.py": "new", "README.md": "changed", "old.py": "deleted" });
    expect([...dirsWithChanges(tags)]).toEqual(["api"]);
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
