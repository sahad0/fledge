import { describe, expect, it } from "vitest";

import { diffTexts, formatUnifiedDiff, hunkStats, unifiedDiffStats } from "./diff.ts";

describe("diffs", () => {
  it("turns Claude Code's structuredPatch hunks into a unified diff with stats", () => {
    const hunks = [
      {
        oldStart: 1,
        oldLines: 3,
        newStart: 1,
        newLines: 4,
        lines: [" a", "-b", "+B", "+B2", " c"],
      },
    ];
    expect(hunkStats(hunks)).toEqual({ additions: 2, deletions: 1 });
    const text = formatUnifiedDiff("src/x.js", hunks);
    expect(text).toBe("--- a/src/x.js\n+++ b/src/x.js\n@@ -1,3 +1,4 @@\n a\n-b\n+B\n+B2\n c\n");
    expect(unifiedDiffStats(text)).toEqual({ additions: 2, deletions: 1 });
  });

  it("diffs two texts, including created and deleted files", () => {
    expect(diffTexts("a.txt", "one\ntwo\n", "one\n2\n")).toMatchObject({ additions: 1, deletions: 1 });
    const created = diffTexts("new.txt", null, "x\ny\n");
    expect(created).toMatchObject({ additions: 2, deletions: 0 });
    expect(created.diff?.startsWith("--- /dev/null\n+++ b/new.txt")).toBe(true);
    expect(diffTexts("gone.txt", "x\n", null)).toMatchObject({ additions: 0, deletions: 1 });
    expect(diffTexts("same.txt", "x\n", "x\n")).toEqual({ diff: "", additions: 0, deletions: 0 });
  });
});
