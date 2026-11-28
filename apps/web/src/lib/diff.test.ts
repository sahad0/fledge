import { describe, expect, it } from "vitest";

import { changedLines, formatStats, parseUnifiedDiff } from "./diff.ts";

const DIFF = `--- a/api/refunds.py
+++ b/api/refunds.py
@@ -9,4 +9,5 @@
         raise HTTPException(404, "No captured payment")
-    if amount_minor > payment.amount:
+    remaining = payment.amount_minor - payment.refunded_minor
+    if amount_minor > remaining:
         raise HTTPException(422, "Refund exceeds remaining amount")
     return payment.refund(amount_minor)
`;

describe("parseUnifiedDiff", () => {
  it("skips file headers and numbers both sides", () => {
    const lines = parseUnifiedDiff(DIFF);
    expect(lines[0]).toMatchObject({ kind: "hunk" });
    expect(lines[1]).toMatchObject({ kind: "context", oldNo: 9, newNo: 9 });
    expect(lines[2]).toMatchObject({ kind: "del", oldNo: 10, newNo: null, text: "    if amount_minor > payment.amount:" });
    expect(lines[3]).toMatchObject({ kind: "add", oldNo: null, newNo: 10 });
    expect(lines[4]).toMatchObject({ kind: "add", newNo: 11 });
    expect(lines[5]).toMatchObject({ kind: "context", oldNo: 11, newNo: 12 });
  });
  it("keeps no-newline notes and returns nothing for an empty diff", () => {
    expect(parseUnifiedDiff("@@ -1 +1 @@\n-a\n+b\n\\ No newline at end of file\n").at(-1)).toMatchObject({ kind: "note" });
    expect(parseUnifiedDiff("")).toEqual([]);
  });
});

describe("diff helpers", () => {
  it("lists the changed lines in the new file", () => {
    expect(changedLines(DIFF)).toEqual([10, 11]);
    expect(changedLines("@@ -3,1 +2,0 @@\n-gone\n")).toEqual([]);
  });
  it("formats stats with a real minus sign", () => {
    expect(formatStats(41, 0)).toBe("+41 −0");
    expect(formatStats(null, null)).toBe("");
  });
});
