// Unified diff parsing for display. The server sends diffs as text (see FileChange.diff and
// file.edit events); this turns them into rows with line numbers.

export type DiffLineKind = "add" | "del" | "context" | "hunk" | "note";

export interface DiffLine {
  readonly kind: DiffLineKind;
  readonly text: string;
  readonly oldNo: number | null;
  readonly newNo: number | null;
}

const HUNK = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/;

export function parseUnifiedDiff(diff: string): DiffLine[] {
  const lines: DiffLine[] = [];
  let oldNo = 0;
  let newNo = 0;
  let inHunk = false;
  const raw = diff.endsWith("\n") ? diff.slice(0, -1) : diff;
  if (raw === "") return lines;
  for (const line of raw.split("\n")) {
    const hunk = HUNK.exec(line);
    if (hunk !== null) {
      oldNo = Number(hunk[1]);
      newNo = Number(hunk[2]);
      inHunk = true;
      lines.push({ kind: "hunk", text: line, oldNo: null, newNo: null });
      continue;
    }
    if (!inHunk) continue; // file headers (---, +++, diff --git, index)
    if (line.startsWith("\\")) {
      lines.push({ kind: "note", text: line.slice(1).trim(), oldNo: null, newNo: null });
    } else if (line.startsWith("+")) {
      lines.push({ kind: "add", text: line.slice(1), oldNo: null, newNo: newNo++ });
    } else if (line.startsWith("-")) {
      lines.push({ kind: "del", text: line.slice(1), oldNo: oldNo++, newNo: null });
    } else {
      lines.push({ kind: "context", text: line.slice(1), oldNo: oldNo++, newNo: newNo++ });
    }
  }
  return lines;
}

export function diffStats(diff: string): { additions: number; deletions: number } {
  let additions = 0;
  let deletions = 0;
  for (const line of parseUnifiedDiff(diff)) {
    if (line.kind === "add") additions += 1;
    else if (line.kind === "del") deletions += 1;
  }
  return { additions, deletions };
}

/** First and last line in the new file that a diff added or changed; null for pure deletions. */
export function changedLineRange(diff: string): { from: number; to: number } | null {
  let from: number | null = null;
  let to: number | null = null;
  for (const line of parseUnifiedDiff(diff)) {
    if (line.kind !== "add" || line.newNo === null) continue;
    from = from === null ? line.newNo : Math.min(from, line.newNo);
    to = to === null ? line.newNo : Math.max(to, line.newNo);
  }
  return from === null || to === null ? null : { from, to };
}

export function formatStats(additions: number | null, deletions: number | null): string {
  if (additions === null && deletions === null) return "";
  return `+${additions ?? 0} −${deletions ?? 0}`;
}
